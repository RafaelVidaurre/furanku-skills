// Read the evidence policy from the same expanded definitions overmAInd executes.
// Jam consumes record declarations only. Calls, outcomes and routing stay with overmAInd.
import type { Tokens } from "marked"
import * as Effect from "effect/Effect"
import { decode } from "../../kernel/decode.ts"
import { attempt, fail } from "../../kernel/errors.ts"
import { canonical, digest, isRecord } from "../../kernel/hash.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { Checks } from "../checks/Checks.ts"
import { resolveChain, recipeProblems } from "./resolve.ts"
import { Id } from "../common.ts"
import { Recipe } from "./schema.ts"

export interface OpeningRoute { readonly start: string; readonly outcome: string }

export const workflowContract = (id: string, toolkit: string, opening?: OpeningRoute) => Effect.gen(function*() {
  yield* decode(Id, {what: "workflow id"})(id)
  const files = yield* ProjectFiles
  const path = `.overmaind/workflows/jam/${id}.md`
  if (!(yield* files.exists(path))) return null
  const source = yield* files.readText(path)
  const [{Library}, {lexer}, {parse}] = yield* Effect.promise(() => Promise.all([
    import("overmaind/dist/markdown.js"), import("marked"), import("yaml")
  ]))
  function block(markdown: string, language: string) {
    const tokens = lexer(markdown).filter((token): token is Tokens.Code => token.type === "code" && token.lang === language)
    if (tokens.length === 0) return undefined
    if (tokens.length !== 1) throw Error(`Expected one ${language} block per section`)
    const value: unknown = parse(tokens[0]!.text, {maxAliasCount: 0})
    if (!isRecord(value)) throw Error(`Expected a mapping in ${language}`)
    return value
  }
  // Older generated Markdown drives a JSON recipe and has no Jam policy block.
  if (!lexer(source).some(token => token.type === "code" && token.lang === "jam-workflow")) return null
  const raw = yield* attempt(`read Jam workflow ${path}`, () => {
    const graph = new Library(files.root).graph(path)
    const flow = graph[path]!
    if (opening) {
      const first = flow.steps.find(visit => visit.id === flow.starts?.[opening.start]?.at)
      if (!first?.outcomes.includes(opening.outcome)) {
        throw Error(`Start ${opening.start} does not accept entry ${opening.outcome}. Available entries: ${first?.outcomes.join(", ") ?? "none"}`)
      }
    }
    const header = block(flow.description, "jam-workflow")
    if (!header) throw Error("The jam-workflow block belongs above the first visit")
    const { records = {}, ...policy } = header
    if (!isRecord(records)) throw Error("records must map visit IDs to evidence requirements")
    const overrides = new Set(Object.keys(records))
    const steps = new Map<string, Record<string, unknown>>()
    for (const visit of flow.steps) {
      const definition = block(visit.call ? graph[visit.call]!.description : visit.instructions, "jam-record")
      const override = records[visit.id]
      if (!definition && !override) continue
      if (override !== undefined && !isRecord(override)) throw Error(`Invalid record for ${visit.id}`)
      overrides.delete(visit.id)
      const step: Record<string, unknown> = {id: visit.id, ...definition, ...override}
      const record = step.id
      if (typeof record !== "string") throw Error(`Invalid record id on ${visit.id}`)
      const guide = visit.bindings?.guide
      if (typeof guide === "string" && !guide.startsWith("$")) {
        step.guide = guide.startsWith(toolkit + "/") ? "toolkit:" + guide.slice(toolkit.length + 1) : guide
      }
      if (steps.has(record)) {
        if (canonical(steps.get(record)) !== canonical(step)) throw Error(`Conflicting definitions for record ${record}`)
      } else steps.set(record, step)
    }
    if (overrides.size) throw Error(`Unknown record visits: ${[...overrides].join(", ")}`)
    if (steps.size === 0) throw Error("Declare at least one jam-record")
    const revision = digest(Object.fromEntries(Object.entries(graph).map(([name, definition]) => [name, definition.revision])))
    return {path, revision, policy: {...policy, version: 1, id, title: flow.title, steps: [...steps.values()]}}
  }, "invalid")
  const policy = yield* decode(Recipe, {what: path})(raw.policy)
  if (policy.extends || policy.steps.some(step => step.remove || step.after)) {
    return yield* fail("invalid", "Workflow records declare their own evidence requirements. JSON recipe inheritance belongs to legacy runs")
  }
  const snapshot = {path, revision: raw.revision, policy}
  const resolved = yield* attempt("resolve workflow records", () => resolveChain([{label: path, recipe: policy}]), "invalid")
  const known = new Set((yield* (yield* Checks).list).map(check => check.id))
  const problems = recipeProblems(resolved, {checks: known, guides: new Map()})
  if (problems.length) return yield* fail("invalid", problems.map(problem => problem.message).join("; "), {fix: `Correct the evidence declarations in ${path} or its shared steps`})
  return {snapshot, resolved}
})
