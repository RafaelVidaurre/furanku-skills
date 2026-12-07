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

// What happens after a recheck: the run returns to the first stage, and every
// stage reads its Jam record again.
const RECHECK = "Every stage is checked again from the first; stages that are still accepted pass straight through. A supplied image is kept unless it needs your attention."
const STAGE_OUTCOMES = {
  settled: "Jam has accepted or skipped this stage, or it is not needed.",
  recheck: `A stage this one builds on is no longer accepted. ${RECHECK}`,
}

const RESOLVE = (toolkit: string) =>
  `A paid submission in this run has no known result or charge. Settle it before anything is submitted again, so nothing is paid for twice. The \`evidence\` input names the job. Look it up with the provider and record what happened: \`node ${toolkit}/jam.mjs job done <run> <job> --actual <charge> --evidence <reference>\` when it ran, or \`jam job cancelled\` or \`jam job lost\` as the provider's records show. A replacement may be submitted only after the existing job is resolved.\n\nIf the outcome cannot be found yet, put this visit on wait with a reason that names the job, the provider and what a person must confirm, including whether the job ran and what it charged.`

/** One recipe step, settled: shared by every recipe graph. */
export function stepWorkflowMarkdown(toolkit: string) {
  const perform = posix.relative(DIR, `${toolkit}/workflows/perform-and-publish.md`)
  return [
    "# Jam recipe stage",
    "Checks the recorded work for one Jam stage, requests production or review when needed, and returns the accepted output.",
    [
      "```flow",
      "internal: true",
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
  "29dc61c27a8ac9491fa53be845b1037d2850b5dd918a953464927d22a6a7c51d",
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

// Record the exact generated content so future releases can recognize any
// intact template, including graphs generated from project recipes.
const stamp = /(?<=^\x60\x60\x60flow\n)# jam-template: ([0-9a-f]{64})\n/m
const normalized = (text: string) => text.replaceAll("\r\n", "\n")

export function markWorkflowTemplate(text: string) {
  return text.replace("\x60\x60\x60flow\n", `\x60\x60\x60flow\n# jam-template: ${sha256(text)}\n`)
}

export function isWorkflowTemplate(text: string, legacy: readonly string[] = []) {
  const clean = normalized(text)
  const marker = stamp.exec(clean)
  return marker ? marker[1] === sha256(clean.replace(stamp, "")) : legacy.includes(clean)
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
function stageText(recipe: ResolvedRecipe, step: ResolvedStep, early: boolean) {
  const titles = step.needs.map((id) => recipe.steps.find((other) => other.id === id)?.title ?? id)
  const method = step.run !== undefined ? `The toolkit runs \`jam ${step.run.join(" ")}\`` : step.skill !== undefined ? `An agent uses \`${step.skill}\`` : null
  const outputs = list(step.produces.map(made))
  const task = outputs ? ` to make ${outputs}` : ""
  const work = method ? method + task : early ? "An agent" + task
    : outputs ? `An agent makes ${outputs}` : "An agent performs this stage"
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

// Each input's first sentence says what to supply; viewers show it alone.
// Formats, paths, permission and examples follow it.
const RUN_INPUT = "A Jam run with a brief. Write it as subject:attempt, for example lantern:1."

const supplyInputs = (title: string, legacy: boolean) => ({
  image: legacy ? `Project-relative path of a ${lower(title)} you already have.` : `An existing ${lower(title)} in the project. Give its project-relative path.`,
  source: legacy ? "Where that image came from and why it may be used, for example \"sketch by the art lead, 2026-11-30\"."
    : "Where the image came from. Say who made it and why it may be used, for example \"sketch by the art lead, 2026-11-30\".",
})

/** Make a run's first image from its brief, or adopt one the person has, and take it through review. */
export function firstWorkflowMarkdown(first: ResolvedStep, toolkit: string, legacy = false) {
  const title = first.title
  const role = first.produces[0]?.role ?? first.id
  const bind = { run: "$input.run", recipe: "$input.recipe", step: first.id, from: null }
  return [
    `# ${title}`,
    `Make the ${lower(title)} of a Jam run from its brief, or adopt one the person already has, and take it through the step's review. It returns the accepted record, so the steps after it build on that image. Any recipe whose first step is \`${first.id}\` can call it, and it can be started on its own for an existing Jam run.`,
    [
      "```flow",
      ...(legacy ? [] : ["icon: image", "iconColor: violet", "categories: [Art, Images]"]),
      described("inputs", {
        run: legacy ? "The Jam attempt, as subject:attempt." : RUN_INPUT,
        recipe: `The recipe ${legacy ? "that attempt" : "the run"} follows. Its \`${first.id}\` step makes the image.`,
        ...supplyInputs(title, legacy),
      }),
      "starts:",
      "  brief:",
      "    at: make",
      "    inputs: [run, recipe]",
      `    description: ${yaml(legacy ? `Make the ${lower(title)} from the run's brief` : `New ${lower(title)}`)}`,
      "  image:",
      "    at: supplied",
      "    inputs: [run, recipe, image, source]",
      `    description: ${yaml(legacy ? `Begin from a ${lower(title)} you already have` : `Existing ${lower(title)}`)}`,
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

// Unmarked templates changed their stage descriptions in toolkit 4.3.
export function workflowMarkdown(recipe: ResolvedRecipe, toolkit: string, previous?: "4.2" | "4.4") {
  const legacy = previous !== undefined
  const steps = ordered(recipe)
  const first = steps[0]!
  const shared = firstWorkflow(recipe)
  const inputs: Record<string, string> = {
    run: legacy ? `The Jam attempt this workflow follows, as subject:attempt. Create it first with \`jam run start ${recipe.id} <subject> --brief-text "…"\`; its brief says what to make.`
      : `${RUN_INPUT} Create it first with \`jam run start ${recipe.id} <subject> --brief-text "…"\`.`,
    ...(shared ? supplyInputs(first.title, legacy) : {}),
  }
  const header = ["```flow", described("inputs", inputs)]
  const finalKinds = new Set(steps.at(-1)?.produces.map((output) => output.kind))
  if (!legacy && finalKinds.has("model"))
    header.push("icon: cube", "iconColor: teal", "categories: [Art, 3D]")
  else if (!legacy && finalKinds.has("image"))
    header.push("icon: image", "iconColor: violet", "categories: [Art, Images]")
  else if (!legacy && finalKinds.has("audio"))
    header.push("icon: sound", "iconColor: amber", "categories: [Audio]")
  if (shared)
    header.push(
      ...(legacy ? [] : ["startBy: inputs"]),
      "starts:",
      "  brief:",
      `    at: ${legacy ? first.id : "choose-image"}`,
      "    inputs: [run]",
      `    description: ${yaml(legacy ? `Make the ${lower(first.title)} from the run's brief` : `Choose a ${lower(first.title)}`)}`,
      "  image:",
      "    at: supplied",
      "    inputs: [run, image, source]",
      `    description: ${yaml(legacy ? `Begin from a ${lower(first.title)} you already have` : `Use an existing ${lower(first.title)}`)}`,
    )
  header.push('outputs: {"receipt":"$last"}', "```")
  const parts = [`# ${recipe.title}`, recipe.when ?? recipe.description ?? recipe.title, header.join("\n")]
  const second = steps[1]?.id ?? "verify-delivery"
  const recheck = shared && !legacy ? "recheck-image" : first.id
  for (const [index, step] of steps.entries()) {
    const after = steps[index + 1]?.id ?? "verify-delivery"
    if (index === 0 && shared) {
      const call = `./${posix.basename(shared.path)}`
      const label = lower(step.title)
      const context = { run: "$input.run", recipe: recipe.id }
      if (!legacy) parts.push(
        `## Choose the ${label}`,
        flow({ id: "choose-image", with: context, outcomes: {
          create: `The person wants a new ${label}, or the run already has a recorded one to continue with.`,
          supply: `The person provided an existing ${label} to use.`,
        } }),
        "Read the Jam run brief to see what the person wants. Follow their stated choice. When the brief leaves it open, ask whether to make a new image or use one they provide. If a candidate is already recorded, continue through the recipe's existing review. Wait here if the person wants to provide an image and the file or its source is missing.",
        'Report `create` to make the image or continue a recorded candidate. Report `supply` with `{"image":"<path inside the project>","source":"<where it came from and why it may be used>"}` once an existing image is ready to use.',
        routes({ create: step.id, supply: "provided-image" }),
      )
      parts.push(
        `## ${heading(step)}`,
        flow({ id: step.id, call, start: "brief", with: context }),
        stageText(recipe, step, previous === "4.2"),
        routes({ done: second }),
        legacy ? `## Adopt a ${label} you already have` : `## Review the existing ${label}`,
        flow({ id: "supplied", call, start: "image", with: { ...context, image: "$input.image", source: "$input.source" } }),
        legacy ? `Records the image you supplied as this run's ${label}, with where it came from, and takes it through the same review. Nothing is generated; the steps after it build on the supplied image exactly as on a generated one.`
          : "Record the supplied image and put it through review.",
      )
      if (!legacy) parts.push(
        routes({ done: second }),
        `## Review the image provided after starting`,
        flow({ id: "provided-image", call, start: "image", with: { ...context, image: "$last.image", source: "$last.source" } }),
        "Record the image provided at the choice and put it through the same review.",
        routes({ done: second }),
        "## Recheck the first image",
        flow({ id: recheck, check: check(toolkit), with: { ...context, step: first.id, recoverImage: true }, outcomes: {
          continue: "The image can go through the normal stage check.",
          restore: "A previously supplied image needs attention.",
          jobs: OBSERVED.jobs,
        } }),
        routes({ continue: first.id, restore: "restore-image", jobs: "resolve-job" }),
        "## Resolve the supplied image",
        flow({ id: "restore-image", with: { ...context, evidence: "$last" }, outcomes: {
          restore: "The original image or its recorded evidence has been restored.",
          supply: "The person provided a replacement image.",
          create: "The person asked to generate a replacement image.",
        } }),
        `Explain what changed using the recorded reason. If the original file or evidence can be restored, restore it and report \`restore\`. If the person provides a replacement, report \`supply\` with its project-relative \`image\` and \`source\`. Report \`create\` only when the person asks for a generated replacement. Wait here if a decision or file is still needed.`,
        routes({ restore: recheck, supply: "provided-image", create: first.id }),
      )
      continue
    }
    // Each stage names the accepted record it builds on: what the stage before it returned.
    const settings: Record<string, unknown> = { id: step.id, call: "./step.md", with: { run: "$input.run", recipe: recipe.id, step: step.id, from: index === 0 ? null : "$last.record" } }
    // The first step needs nothing, so it cannot be held up by another step.
    // Later stages say what their outcomes mean: a recheck is a fallback
    // shared by every stage, so a reader needs to know what it does.
    if (index > 0) {
      settings.select = "outcome"
      if (!legacy) settings.outcomes = STAGE_OUTCOMES
    }
    parts.push(`## ${heading(step)}`, flow(settings), stageText(recipe, step, previous === "4.2"))
    if (index > 0) parts.push(routes({ settled: after, recheck }))
  }
  const ids = steps.map((s) => s.id)
  const outcomes = {
    complete: "Every step is settled and the run is delivered, or it has nothing to deliver.",
    deliver: "Every step is settled and the files are not delivered yet.",
    recheck: legacy ? "A step is no longer settled, for example because a file it recorded changed."
      : `A step is no longer settled, for example because a file it recorded changed. ${RECHECK}`,
    jobs: OBSERVED.jobs,
  }
  parts.push(
    "## Verify delivery",
    ["```flow", "id: verify-delivery", `check: ${yaml(check(toolkit))}`, described("outcomes", outcomes), `with: ${yaml({ run: "$input.run", recipe: recipe.id, steps: ids })}`, "```"].join("\n"),
    "Reads the Jam record of the whole run: whether every step is settled and whether its files were delivered.",
    routes({ complete: "end", deliver: "deliver-files", recheck, jobs: "resolve-job" }),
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
