// Scaffold editable overmAInd graphs from the project's resolved recipes.
// Jam owns the evidence for each visit. Routes belong to the Markdown files.
//
// Two files are written under .overmaind/workflows/jam/:
//   step.md      one recipe step brought to a settled record: read the record,
//                do the operation or its review, recover a provider job
//   <recipe>.md  the recipe as a pipeline of steps, each a call to step.md,
//                with a start from the brief and, when the first step makes
//                a single image, a start from an image the person already has
import { posix } from "node:path"
import { raise } from "../../kernel/errors.ts"
import type { Produces, ResolvedRecipe, ResolvedStep } from "./schema.ts"

const DIR = ".overmaind/workflows/jam"
export const STEP_WORKFLOW = `${DIR}/step.md`

const yaml = (value: unknown) => JSON.stringify(value)
const flow = (settings: Record<string, unknown>) =>
  ["```flow", ...Object.entries(settings).map(([key, value]) => `${key}: ${yaml(value)}`), "```"].join("\n")
// Mappings with descriptions read better one entry per line.
const described = (key: string, entries: Record<string, string>) =>
  [`${key}:`, ...Object.entries(entries).map(([name, text]) => `  ${name}: ${yaml(text)}`)].join("\n")
const routes = (choices: Record<string, string>) =>
  ["| Outcome | Next step |", "| --- | --- |", ...Object.entries(choices).map(([outcome, target]) => `| ${outcome} | [${target}](#${target}) |`)].join("\n")
const check = (toolkit: string) => ["node", `${toolkit}/jam.mjs`, "run", "observe", "--json"]

const OBSERVED = {
  settled: "Jam has accepted or skipped this step, or it is not needed.",
  work: "The step needs its operation, a revision, or its review.",
  jobs: "A paid provider job in this run has no known result or charge.",
  recheck: "A step this one builds on is no longer accepted.",
}

const RESOLVE = (toolkit: string) =>
  `A paid submission in this run has no known result or charge. Settle it before anything is submitted again, so nothing is paid for twice. The \`evidence\` input names the job. Look it up with the provider and record what happened: \`node ${toolkit}/jam.mjs job done <run> <job> --actual <charge> --evidence <reference>\` when it ran, or \`jam job cancelled\` or \`jam job lost\` as the provider's records show. A replacement may be submitted only after the existing job is resolved.\n\nIf the outcome cannot be found yet, put this visit on wait with a reason that names the job, the provider and what a person must confirm, for example "job j3 on meshy: confirm in the provider dashboard whether it ran and what it charged".`

/** One recipe step, settled: shared by every recipe graph. */
export function stepWorkflowMarkdown(toolkit: string) {
  const perform = posix.relative(DIR, `${toolkit}/workflows/perform.md`)
  return [
    "# Jam step",
    "Bring one step of a Jam run to a settled record: do its operation, take it through its review gate, and recover a provider job left without a known result. It returns once Jam has accepted or skipped the step, or when a step it builds on is no longer accepted.",
    [
      "```flow",
      described("inputs", {
        run: "The Jam attempt, as subject:attempt.",
        recipe: "The recipe that attempt follows.",
        step: "The recipe step to settle.",
      }),
      "outputs:",
      "  outcome: $last.outcome",
      "  record: $last",
      "```",
    ].join("\n"),
    "## Read the Jam record",
    [
      "```flow",
      "id: read",
      `check: ${yaml(check(toolkit))}`,
      described("outcomes", OBSERVED),
      `with: ${yaml({ run: "$input.run", recipe: "$input.recipe", step: "$input.step" })}`,
      "```",
    ].join("\n"),
    "Reads what Jam has stored for this step: its record, review and the run's provider jobs. It does not open the files; the operation and its review do that.",
    routes({ settled: "end", work: "do", jobs: "resolve", recheck: "end" }),
    "## Do the operation or its review",
    flow({ id: "do", use: perform, with: { run: "$input.run", evidence: "$last", toolkit } }),
    routes({ done: "read" }),
    "## Resolve a provider job",
    flow({ id: "resolve", with: { run: "$input.run", evidence: "$last", toolkit } }),
    RESOLVE(toolkit),
    routes({ done: "read" }),
  ].join("\n\n") + "\n"
}

const list = (items: ReadonlyArray<string>) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`

const made = (output: Produces) => {
  if (output.keys !== undefined) return `one ${output.kind} each for ${list(output.keys)}`
  const many = output.max !== 1 && (output.min ?? 1) !== 1
  const noun = output.kind === "model" ? "3D model" : output.kind === "data" ? `${output.role} record` : `${output.role === output.kind ? "" : output.role + " "}${output.kind}`
  return many ? `${noun}s` : `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`
}

const gateText = (step: ResolvedStep) =>
  step.review === "human" ? `${step.reviewer === undefined ? "A person" : `The ${step.reviewer}`} accepts it.`
  : step.review === "agent" ? "An agent reviews it against its evidence."
  : "It has no review gate."

/** What a stage does, from what, and how it is gated: the first sentence is the card summary. */
export function stageText(recipe: ResolvedRecipe, step: ResolvedStep, supplied: boolean) {
  const titles = step.needs.map((id) => recipe.steps.find((other) => other.id === id)?.title ?? id)
  const who = step.run !== undefined ? `The toolkit runs \`jam ${step.run.join(" ")}\`` : step.skill !== undefined ? `An agent uses \`${step.skill}\`` : "An agent"
  const what = step.produces.length ? ` to make ${list(step.produces.map(made))}` : ""
  const from = titles.length ? ` from the accepted ${list(titles)}` : " from the run's brief"
  const sentences = [`${who}${what}${from}.`]
  if (supplied) sentences.push("When the run began from a supplied image, that image is reviewed here instead.")
  sentences.push(gateText(step))
  if (step.paid) sentences.push("It uses a paid provider: existing jobs are checked and spending is authorized before anything is submitted.")
  if (step.when !== undefined) sentences.push(`It is skipped automatically unless ${Object.entries(step.when).map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" and ")} holds.`)
  else if (step.optional) sentences.push("It is optional; a run that does not need it skips it with a reason.")
  return sentences.join(" ")
}

/** The first step can begin from an existing file when it makes exactly one image that later steps use. */
const suppliable = (recipe: ResolvedRecipe, first: ResolvedStep) =>
  recipe.steps.length > 1 && first.produces.length === 1 && first.produces[0]!.kind === "image" && first.produces[0]!.keys === undefined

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
  const supply = suppliable(recipe, first)
  const role = first.produces[0]?.role ?? first.id
  const inputs: Record<string, string> = {
    run: `The Jam attempt this workflow follows, as subject:attempt. Create it first with \`jam run start ${recipe.id} <subject> --brief-text "…"\`; its brief says what to make.`,
  }
  if (supply) {
    inputs.image = `Project-relative path of a ${first.title.toLowerCase()} you already have.`
    inputs.source = "Where that image came from and why it may be used, for example \"sketch by the art lead, 2026-11-30\"."
  }
  const header = ["```flow", described("inputs", inputs)]
  if (supply)
    header.push(
      "starts:",
      "  brief:",
      `    at: ${first.id}`,
      "    inputs: [run]",
      `    description: ${yaml(`Make the ${first.title.toLowerCase()} from the run's brief`)}`,
      "  image:",
      "    at: supplied",
      "    inputs: [run, image, source]",
      `    description: ${yaml(`Begin from a ${first.title.toLowerCase()} you already have`)}`,
    )
  header.push('outputs: {"receipt":"$last"}', "```")
  const parts = [`# ${recipe.title}`, recipe.when ?? recipe.description ?? recipe.title, header.join("\n")]
  if (supply) {
    parts.push(
      `## Record the supplied ${first.title.toLowerCase()}`,
      flow({ id: "supplied", with: { run: "$input.run", image: "$input.image", source: "$input.source", toolkit } }),
      [
        `Record \`image\` as this run's ${first.title.toLowerCase()}, so later steps build on it exactly as they would on a generated one.`,
        `Write a short origin note in the run folder first: what the image is, the \`source\` you were given, and who supplied it. Then run \`node ${toolkit}/jam.mjs run record <run> ${first.id} --file ${role}=<image> --source "<source>" --source-evidence <origin note> --note "Supplied at the start of the workflow"\`.`,
        "If Jam refuses the file, report why and put this visit on wait for a corrected image. Report the record as the result.",
      ].join("\n\n"),
    )
  }
  const binding = (step: ResolvedStep) => ({ run: "$input.run", recipe: recipe.id, step: step.id })
  for (const [index, step] of ordered.entries()) {
    const after = ordered[index + 1]?.id ?? "verify-delivery"
    const settings: Record<string, unknown> = { id: step.id, call: "./step.md", with: binding(step) }
    // The first step needs nothing, so it cannot be held up by another step.
    if (index > 0) settings.select = "outcome"
    parts.push(`## ${step.title}`, flow(settings), stageText(recipe, step, supply && index === 0))
    if (index > 0) parts.push(routes({ settled: after, recheck: first.id }))
  }
  const outcomes = {
    complete: "Every step is settled and the run is delivered, or it has nothing to deliver.",
    deliver: "Every step is settled and the files are not delivered yet.",
    recheck: "A step is no longer settled, for example because a file it recorded changed.",
    jobs: OBSERVED.jobs,
  }
  parts.push(
    "## Verify delivery",
    ["```flow", "id: verify-delivery", `check: ${yaml(check(toolkit))}`, described("outcomes", outcomes), `with: ${yaml({ run: "$input.run", recipe: recipe.id, steps: ordered.map((s) => s.id) })}`, "```"].join("\n"),
    "Reads the Jam record of the whole run: whether every step is settled and whether its files were delivered.",
    routes({ complete: "end", deliver: "deliver-files", recheck: first.id, jobs: "resolve-job" }),
    "## Deliver files",
    flow({ id: "deliver-files", with: { run: "$input.run", evidence: "$last", toolkit } }),
    `Deliver the accepted files with \`node ${toolkit}/jam.mjs run deliver <run>\` for the exact attempt in your inputs. Report the delivery path. After an interruption inspect the existing delivery before trying again.`,
    routes({ done: "verify-delivery" }),
    "## Resolve a provider job",
    flow({ id: "resolve-job", with: { run: "$input.run", evidence: "$last", toolkit } }),
    RESOLVE(toolkit),
    routes({ done: "verify-delivery" }),
  )
  return parts.join("\n\n") + "\n"
}
