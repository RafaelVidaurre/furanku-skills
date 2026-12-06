// Scaffold an editable overmAInd graph from the project's resolved recipe.
// Jam owns the evidence for each visit. Routes belong to this Markdown file.
import { posix } from "node:path"
import { raise } from "../../kernel/errors.ts"
import type { ResolvedRecipe, ResolvedStep } from "./schema.ts"

const flow = (settings: Record<string, unknown>) =>
  ["```flow", ...Object.entries(settings).map(([key, value]) => `${key}: ${JSON.stringify(value)}`), "```"].join("\n")
const routes = (choices: Record<string, string>) =>
  ["| Outcome | Next step |", "| --- | --- |", ...Object.entries(choices).map(([outcome, target]) => `| ${outcome} | [${target}](#${target}) |`)].join("\n")

export function workflowMarkdown(recipe: ResolvedRecipe, toolkit: string) {
  const ordered: ResolvedStep[] = []
  const seen = new Set<string>()
  while (ordered.length < recipe.steps.length) {
    const next = recipe.steps.find(step => !seen.has(step.id) && step.needs.every(id => seen.has(id)))
    if (!next) return raise("invalid", `Unresolved dependencies in ${recipe.id}`)
    ordered.push(next)
    seen.add(next.id)
  }
  const first = ordered[0]
  if (!first) return raise("invalid", "A pipeline needs at least one step")
  const restart = `check-${first.id}`
  const check = ["node", `${toolkit}/jam.mjs`, "run", "observe", "--json"]
  const shared = posix.relative(".overmaind/workflows/jam", `${toolkit}/workflows/perform.md`)
  const binding = { run: "$input.run", recipe: recipe.id }
  const instructions = (id: string, text: string, target: string) => [
    flow({ id, with: { run: "$input.run", evidence: "$last" } }), text, routes({ done: target }),
  ].join("\n\n")
  const parts = [`# ${recipe.title}\n\n${recipe.when ?? recipe.description ?? recipe.title}`,
    flow({ inputs: ["run"], outputs: { receipt: "$last" } })]
  for (const [index, step] of ordered.entries()) {
    const next = ordered[index + 1]
    const after = next ? `check-${next.id}` : "verify-delivery"
    const inspect = `check-${step.id}`
    const work = `work-${step.id}`
    const choices = { settled: after, work, recheck: restart, jobs: "reconcile-jobs" }
    parts.push(`## Check ${step.title}`, flow({ id: inspect, check, outcomes: Object.keys(choices), with: { ...binding, step: step.id } }), routes(choices))
    parts.push(`## ${step.title}`, flow({ id: work, use: shared, with: { run: "$input.run", evidence: "$last", toolkit } }), routes({ done: inspect }))
  }
  const finish = { complete: "end", deliver: "deliver-files", recheck: restart, jobs: "reconcile-jobs" }
  parts.push("## Verify delivery", flow({ id: "verify-delivery", check, outcomes: Object.keys(finish), with: { ...binding, steps: ordered.map(s => s.id) } }), routes(finish))
  parts.push("## Deliver files", instructions("deliver-files", `Use \`node ${toolkit}/jam.mjs run deliver <run>\` with the exact attempt in your inputs. Report the delivery path. After an interruption inspect the existing delivery before trying again.`, "verify-delivery"))
  parts.push("## Reconcile provider jobs", instructions("reconcile-jobs", "Inspect the listed Jam jobs and provider receipts. Record each known outcome in Jam. If the submission or charge is unknown, put this visit on wait until it can be reconciled. Submitting a replacement requires resolving the existing job first.", restart))
  return parts.join("\n\n") + "\n"
}
