// Scaffold editable overmAInd graphs from the project's resolved recipes.
// Jam owns the evidence for each visit. Routes belong to the Markdown files.
//
// Files written under .overmaind/workflows/jam/:
//   step.md      one recipe step brought to a settled record: read the record,
//                do the operation or its review, recover a provider job
//   <first>.md   when a recipe's first step makes one image (the concept):
//                that image made from the brief or adopted from a file the
//                person already has, then reviewed. Any recipe whose first
//                step has that id calls it, and it can run on its own.
//   <recipe>.md  the recipe as a pipeline of stages, each a call to step.md,
//                after the first workflow when there is one
import { posix } from "node:path"
import { sha256 } from "../../kernel/hash.ts"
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
  work: "The output needs to be produced or revised.",
  review: "A recorded output is ready for its review.",
  jobs: "A paid provider job in this run has no known result or charge.",
  recheck: "A step this one builds on is no longer accepted.",
}

const RESOLVE = (toolkit: string) =>
  `A paid submission in this run has no known result or charge. Settle it before anything is submitted again, so nothing is paid for twice. The \`evidence\` input names the job. Look it up with the provider and record what happened: \`node ${toolkit}/jam.mjs job done <run> <job> --actual <charge> --evidence <reference>\` when it ran, or \`jam job cancelled\` or \`jam job lost\` as the provider's records show. A replacement may be submitted only after the existing job is resolved.\n\nIf the outcome cannot be found yet, put this visit on wait with a reason that names the job, the provider and what a person must confirm, including whether the job ran and what it charged.`

/** One recipe step, settled: shared by every recipe graph. */
export function stepWorkflowMarkdown(toolkit: string) {
  const perform = posix.relative(DIR, `${toolkit}/workflows/perform-and-publish.md`)
  return [
    "# Produce and review a recipe output",
    "Check the recipe stage’s recorded output. Produce or revise it when work is needed, request the configured review when a candidate is ready, and return the accepted record to the calling workflow.",
    [
      "```flow",
      described("inputs", {
        run: "The Jam attempt, as subject:attempt.",
        recipe: "The recipe that attempt follows.",
        step: "The recipe step to settle.",
        from: "The accepted record this step builds on, as the step before it returned it, or null.",
      }),
      "outputs:",
      "  outcome: $last.outcome",
      "  record: $last",
      "```",
    ].join("\n"),
    "## Check the stage status",
    [
      "```flow",
      "id: read",
      `check: ${yaml(check(toolkit))}`,
      described("outcomes", OBSERVED),
      `with: ${yaml({ run: "$input.run", recipe: "$input.recipe", step: "$input.step", separateReview: true })}`,
      "```",
    ].join("\n"),
    "Reads what Jam has stored for this step: its record, review and the run's provider jobs. It does not open the files; the operation and its review do that.",
    routes({ settled: "end", work: "do", review: "review", jobs: "resolve", recheck: "end" }),
    "## Produce or revise the output",
    flow({ id: "do", use: perform, with: { run: "$input.run", evidence: "$last", from: "$input.from", toolkit } }),
    routes({ done: "read" }),
    "## Review the candidate",
    flow({ id: "review", use: perform, with: { run: "$input.run", evidence: "$last", from: "$input.from", toolkit } }),
    routes({ done: "read" }),
    "## Recover an unresolved provider job",
    flow({ id: "resolve", with: { run: "$input.run", evidence: "$last", toolkit } }),
    RESOLVE(toolkit),
    routes({ done: "read" }),
  ].join("\n\n") + "\n"
}

// Released helper templates, fingerprinted with the default toolkit path. Project edits
// must survive scaffolding and refreshes, including changes within the instructions.
const shippedHelpers = new Set([
  "3872cdeec4c08e6252f7e1a82d34aa4cd1ee0a4bc8c4fbd6ed8d834c4de87095",
  "3c743ae4dd21662c59804ca171a9b62fa350abce8aeebbd4c9ce1d57740cde90",
  "a044001fb294b1ee9156fe7479dba4cf0de4afc5cf893126d439028464085ec7",
])

function relocateHelper(text: string, from: string, to: string) {
  return text.replaceAll(yaml(check(from)), yaml(check(to)))
    .replaceAll(`"toolkit":${yaml(from)}`, `"toolkit":${yaml(to)}`)
    .replaceAll(`node ${from}/jam.mjs job done`, `node ${to}/jam.mjs job done`)
    .replaceAll(`use: "${posix.relative(DIR, from)}/workflows/`, `use: "${posix.relative(DIR, to)}/workflows/`)
}

export function isStockStepWorkflow(text: string, toolkit: string) {
  const clean = text.replaceAll("\r\n", "\n")
  const canonical = relocateHelper(clean, toolkit, "tools/jam")
  return shippedHelpers.has(sha256(canonical)) && relocateHelper(canonical, "tools/jam", toolkit) === clean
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
export function stageText(recipe: ResolvedRecipe, step: ResolvedStep) {
  const titles = step.needs.map((id) => recipe.steps.find((other) => other.id === id)?.title ?? id)
  const method = step.run !== undefined ? `The toolkit runs \`jam ${step.run.join(" ")}\`` : step.skill !== undefined ? `An agent uses \`${step.skill}\`` : null
  const outputs = list(step.produces.map(made))
  const work = method ? method + (outputs ? ` to make ${outputs}` : "") : outputs ? `An agent makes ${outputs}` : "An agent performs this stage"
  const from = titles.length ? ` from the accepted ${list(titles)}` : " from the run's brief"
  const sentences = [`${work}${from}.`]
  sentences.push(gateText(step))
  if (step.paid) sentences.push("It uses a paid provider: existing jobs are checked and spending is authorized before anything is submitted.")
  if (step.when !== undefined) sentences.push(`It is skipped automatically unless ${Object.entries(step.when).map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" and ")} holds.`)
  else if (step.optional) sentences.push("It is optional; a run that does not need it skips it with a reason.")
  return sentences.join(" ")
}

const heading = (step: ResolvedStep) => step.action ?? step.title
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

/** The first step can begin from an existing file when it makes exactly one image that later steps use. */
const suppliable = (recipe: ResolvedRecipe, first: ResolvedStep) =>
  recipe.steps.length > 1 && first.needs.length === 0 && first.produces.length === 1 && first.produces[0]!.kind === "image" && first.produces[0]!.keys === undefined

const ordered = (recipe: ResolvedRecipe) => {
  const steps: ResolvedStep[] = []
  const seen = new Set<string>()
  while (steps.length < recipe.steps.length) {
    const next = recipe.steps.find(step => !seen.has(step.id) && step.needs.every(id => seen.has(id)))
    if (!next) return raise("invalid", `Unresolved dependencies in ${recipe.id}`)
    steps.push(next)
    seen.add(next.id)
  }
  if (!steps[0]) return raise("invalid", "A pipeline needs at least one step")
  return steps
}

/** The reusable workflow for a recipe's first image, when it has one. */
export const firstWorkflow = (recipe: ResolvedRecipe) => {
  const first = ordered(recipe)[0]!
  return suppliable(recipe, first) ? { step: first, path: `${DIR}/${first.id}.md` } : undefined
}

const supplyInputs = (title: string) => ({
  image: `Project-relative path of a ${lower(title)} you already have.`,
  source: "Where that image came from and why it may be used, for example \"sketch by the art lead, 2026-11-30\".",
})

/** Make a run's first image from its brief, or adopt one the person has, and take it through review. */
export function firstWorkflowMarkdown(first: ResolvedStep, toolkit: string) {
  const title = first.title
  const role = first.produces[0]?.role ?? first.id
  const bind = { run: "$input.run", recipe: "$input.recipe", step: first.id, from: null }
  return [
    `# ${title}`,
    `Make the ${lower(title)} of a Jam run from its brief, or adopt one the person already has, and take it through the step's review. It returns the accepted record, so the steps after it build on that image. Any recipe whose first step is \`${first.id}\` can call it, and it can be started on its own for an existing Jam run.`,
    [
      "```flow",
      described("inputs", {
        run: "The Jam attempt, as subject:attempt.",
        recipe: `The recipe that attempt follows. Its \`${first.id}\` step makes the image.`,
        ...supplyInputs(title),
      }),
      "starts:",
      "  brief:",
      "    at: make",
      "    inputs: [run, recipe]",
      `    description: ${yaml(`Make the ${lower(title)} from the run's brief`)}`,
      "  image:",
      "    at: supplied",
      "    inputs: [run, recipe, image, source]",
      `    description: ${yaml(`Begin from a ${lower(title)} you already have`)}`,
      "outputs:",
      "  outcome: $last.outcome",
      "  record: $last.record",
      "```",
    ].join("\n"),
    `## ${heading(first)}`,
    flow({ id: "make", call: "./step.md", with: bind }),
    `An agent uses the skill the recipe names for \`${first.id}\` to make candidates from the run's brief until one passes the step's review gate. ${first.paid ? "It uses a paid provider: existing jobs are checked and spending is authorized before anything is submitted." : ""}`.trim(),
    routes({ done: "end" }),
    `## Record the supplied ${lower(title)}`,
    flow({ id: "supplied", with: { run: "$input.run", image: "$input.image", source: "$input.source", toolkit } }),
    [
      `Record \`image\` as this run's ${lower(title)}, so later steps build on it exactly as they would on a generated one. Nothing is generated.`,
      `Write a short origin note in the run folder first: what the image is, the \`source\` you were given, and who supplied it. Then run \`node ${toolkit}/jam.mjs run record <run> ${first.id} --file ${role}=<image> --source "<source>" --source-evidence <origin note> --note "Supplied at the start of the workflow"\`.`,
      "If Jam refuses the file, report why and put this visit on wait for a corrected image. Run jam run publish for this exact attempt, step and record ID. Include its receipt in pipeline done with --publication and --relation supplied, alongside the record result.",
    ].join("\n\n"),
    `## Review the supplied ${lower(title)}`,
    flow({ id: "review", call: "./step.md", with: bind }),
    `The supplied image goes through the step's review gate like a generated one. If the reviewer sends it back, an agent makes a new candidate with the skill the recipe names for \`${first.id}\`.`,
  ].join("\n\n") + "\n"
}

export function workflowMarkdown(recipe: ResolvedRecipe, toolkit: string) {
  const steps = ordered(recipe)
  const first = steps[0]!
  const shared = firstWorkflow(recipe)
  const inputs: Record<string, string> = {
    run: `The Jam attempt this workflow follows, as subject:attempt. Create it first with \`jam run start ${recipe.id} <subject> --brief-text "…"\`; its brief says what to make.`,
    ...(shared ? supplyInputs(first.title) : {}),
  }
  const header = ["```flow", described("inputs", inputs)]
  if (shared)
    header.push(
      "starts:",
      "  brief:",
      `    at: ${first.id}`,
      "    inputs: [run]",
      `    description: ${yaml(`Make the ${lower(first.title)} from the run's brief`)}`,
      "  image:",
      "    at: supplied",
      "    inputs: [run, image, source]",
      `    description: ${yaml(`Begin from a ${lower(first.title)} you already have`)}`,
    )
  header.push('outputs: {"receipt":"$last"}', "```")
  const parts = [`# ${recipe.title}`, recipe.when ?? recipe.description ?? recipe.title, header.join("\n")]
  const second = steps[1]?.id ?? "verify-delivery"
  for (const [index, step] of steps.entries()) {
    const after = steps[index + 1]?.id ?? "verify-delivery"
    if (index === 0 && shared) {
      const call = `./${posix.basename(shared.path)}`
      parts.push(
        `## ${heading(step)}`,
        flow({ id: step.id, call, start: "brief", with: { run: "$input.run", recipe: recipe.id } }),
        stageText(recipe, step),
        routes({ done: second }),
        `## Adopt a ${lower(step.title)} you already have`,
        flow({ id: "supplied", call, start: "image", with: { run: "$input.run", recipe: recipe.id, image: "$input.image", source: "$input.source" } }),
        `Records the image you supplied as this run's ${lower(step.title)}, with where it came from, and takes it through the same review. Nothing is generated; the steps after it build on the supplied image exactly as on a generated one.`,
      )
      continue
    }
    // Each stage names the accepted record it builds on: what the stage before it returned.
    const settings: Record<string, unknown> = { id: step.id, call: "./step.md", with: { run: "$input.run", recipe: recipe.id, step: step.id, from: index === 0 ? null : "$last.record" } }
    // The first step needs nothing, so it cannot be held up by another step.
    if (index > 0) settings.select = "outcome"
    parts.push(`## ${heading(step)}`, flow(settings), stageText(recipe, step))
    if (index > 0) parts.push(routes({ settled: after, recheck: first.id }))
  }
  const ids = steps.map((s) => s.id)
  const outcomes = {
    complete: "Every step is settled and the run is delivered, or it has nothing to deliver.",
    deliver: "Every step is settled and the files are not delivered yet.",
    recheck: "A step is no longer settled, for example because a file it recorded changed.",
    jobs: OBSERVED.jobs,
  }
  parts.push(
    "## Verify delivery",
    ["```flow", "id: verify-delivery", `check: ${yaml(check(toolkit))}`, described("outcomes", outcomes), `with: ${yaml({ run: "$input.run", recipe: recipe.id, steps: ids })}`, "```"].join("\n"),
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
