// Rebuild visit links from immutable workflow history and exact Jam record IDs.
import * as Effect from "effect/Effect"
import { attemptPromise, fail } from "../../kernel/errors.ts"
import { digest, isRecord } from "../../kernel/hash.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { Config } from "../config/Config.ts"
import { Recipes } from "../recipes/Recipes.ts"
import { jam } from "./handoff.ts"
import { stageRecord } from "./publication.ts"
import { Runs, type RunRef } from "./Runs.ts"
import { isAttemptKey, runKey } from "./schema.ts"

type Fields = Record<string, unknown>
interface HistoryVisit {
  id: string
  inputs: Fields
  result?: unknown
  ended?: string
  outcome?: string
  children: string[]
  publications?: {receipt: string; relation: string}[]
}
interface History {
  run: string
  inputs: Fields
  visits: HistoryVisit[]
}
interface Target {
  run: string
  visit: string
  attempt: string
  recipe: string
  step?: string
  record: string
  relation: "made" | "supplied"
  source: "work" | "settled" | "import"
  publications: NonNullable<HistoryVisit["publications"]>
}

/** A child call's result is a summary. Attribute the publication to the actual visit that used the record. */
export function targets(history: History, onlyVisit?: string): Target[] {
  const candidates: Target[] = []
  for (const visit of history.visits) {
    const {inputs: i, result: r} = visit
    const recipe = history.inputs.recipe ?? i.recipe
    if (!visit.ended || visit.children.length || !isRecord(r) || typeof r.record !== "string"
      || typeof recipe !== "string" || typeof i.run !== "string" || !isAttemptKey(i.run)
      || (history.inputs.run !== undefined && history.inputs.run !== i.run)) continue
    const common = {run: history.run, visit: visit.id, attempt: i.run, recipe, record: r.record, publications: visit.publications ?? []}
    if (visit.outcome === "settled" && r.outcome === "settled" && typeof i.step === "string" && r.step === i.step && i.recipe === recipe) {
      candidates.push({...common, step: i.step, relation: "supplied", source: "settled"})
    } else if (isRecord(i.evidence) && i.evidence.action === "work" && isRecord(i.evidence.step)
      && typeof i.evidence.step.id === "string" && i.evidence.step.id === history.inputs.step
      && i.evidence.id + ":" + i.evidence.n === i.run) {
      const relation = i.evidence.record === r.record ? "supplied" : "made"
      candidates.push({...common, step: i.evidence.step.id, relation, source: "work"})
    } else if (typeof i.image === "string" && typeof i.source === "string" && i.image === history.inputs.image && i.source === history.inputs.source) {
      candidates.push({...common, relation: "supplied", source: "import"})
    }
    // A review's publication is the catalog submission explicitly bound to it. Never add production diagnostics to that visit.
  }
  const selected = new Set<Target>()
  const producers = new Map<string, Target>()
  for (const candidate of candidates) {
    const identity = JSON.stringify([candidate.attempt, candidate.step, candidate.record])
    if (candidate.source === "work") producers.set(identity, candidate)
    if (!onlyVisit || candidate.visit === onlyVisit) {
      // A settled check can acknowledge work just reported by an earlier visit of this same run.
      selected.add(candidate.source === "settled" ? producers.get(identity) ?? candidate : candidate)
    }
  }
  return [...selected]
}

function exactRecords(refs: readonly RunRef[], target: Target) {
  const matches = []
  for (const ref of refs) {
    if (runKey(ref.run) !== target.attempt || ref.run.recipe !== target.recipe) continue
    for (const [step, state] of Object.entries(ref.run.steps)) {
      if (target.step && step !== target.step) continue
      for (const record of state.records) {
        if (record.id !== target.record) continue
        const imported = record.entry === "imported" || record.provenance?.kind === "imported"
        if (target.source !== "import" || imported) matches.push({ref, step, record, imported})
      }
    }
  }
  matches.sort((a, b) => Number(b.ref.delivered) - Number(a.ref.delivered))
  if (!matches.length) return fail("not_found", `No matching record ${target.record} for ${target.attempt}`)
  // Delivery moves files and can retain only the last accepted revision. Trust either copy only
  // when its role-labelled content hashes agree with every other copy of the exact record.
  const identities = new Set(matches.map(({step, record, imported}) => digest([step, imported,
    record.files.map(f => [f.role, f.key, f.sha256]), record.evidence.map(e => [e.label, e.sha256])])))
  if (identities.size !== 1) return fail("conflict", `Copies of record ${target.record} disagree about its files`)
  return Effect.succeed(matches)
}

export const syncResults = (rootRun: string, dryRun: boolean, onlyVisit?: string) => Effect.gen(function*() {
  const {root} = yield* ProjectFiles
  const cli = <A>(args: string[]) => attemptPromise("read or link workflow results", () => jam<A>(root, ["pipeline", ...args]))
  const pending = [rootRun]
  const seen = new Set<string>()
  const wanted: Target[] = []
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const history = yield* cli<History>(["history", id])
    if (history.run !== id) return yield* fail("conflict", "Workflow history returned a different run")
    if (onlyVisit && !history.visits.some(v => v.id === onlyVisit && v.ended)) return yield* fail("invalid", "Choose a completed visit of this run")
    wanted.push(...targets(history, onlyVisit))
    if (!onlyVisit) pending.push(...history.visits.flatMap(v => v.children).reverse())
  }
  const counts = {linked: 0, wouldLink: 0, alreadyLinked: 0, noVisuals: 0, unavailable: 0}
  const entries = []
  if (wanted.length) {
    const {runs} = yield* (yield* Runs).scan
    const config = yield* (yield* Config).load
    const recipes = yield* Recipes
    for (const target of wanted) {
      const row = {run: target.run, visit: target.visit, attempt: target.attempt, step: target.step, record: target.record, relation: target.relation}
      const item = yield* Effect.gen(function*() {
        const matches = yield* exactRecords(runs, target)
        const {step, imported} = matches[0]!
        const relation = imported ? "supplied" : target.relation
        const resolved = {...row, step, relation}
        const recipe = yield* recipes.forRun(matches[0]!.ref.run)
        const prepare = (preview: boolean) => Effect.firstSuccessOf(matches.map(({ref}) =>
          stageRecord({ref, recipe, config}, step, target.record, {dryRun: preview})))
        // Predict first when receipts exist: repeating a sync then performs no store writes at all.
        const preview = dryRun || target.publications.length > 0
        const staged = yield* prepare(preview)
        const media = {artifacts: staged.artifacts, ...(staged.omitted ? {omitted: staged.omitted} : {})}
        if (!staged.artifacts) return {...resolved, ...media, status: "noVisuals" as const}
        const receipt = staged.receipt
        if (!receipt) return yield* fail("unsupported", "The installed overmAInd did not return a publication receipt")
        const exists = target.publications.some(p => p.receipt === receipt && p.relation === relation)
        if (exists || dryRun) return {...resolved, ...media, receipt, status: exists ? "alreadyLinked" as const : "wouldLink" as const}
        if (preview && (yield* prepare(false)).receipt !== receipt) return yield* fail("conflict", "Publication changed during sync")
        const link = yield* cli<{linked: boolean}>(["artifacts", "link", target.run, target.visit, "--publication", receipt, "--relation", relation])
        return {...resolved, ...media, receipt, status: link.linked ? "linked" as const : "alreadyLinked" as const}
      }).pipe(Effect.catch(error => Effect.succeed({...row, status: "unavailable" as const, message: error.message})))
      counts[item.status]++
      entries.push(item)
    }
  }
  return {run: rootRun, dryRun, ...counts, entries}
})
