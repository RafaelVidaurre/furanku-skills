import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { targets } from "../../src/jam/runs/syncResults.ts"
import { firstWorkflowMarkdown, workflowMarkdown } from "../../src/jam/recipes/workflow.ts"
import { test } from "node:test"
import { jamProject, png, readJson, TOOLKIT, write } from "./fixtures.ts"

function project() {
  const root = jamProject({ git: true })
  const executable = join(TOOLKIT, "jam.mjs")
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  write(root, "tools/jam/overmaind-extension.json", readFileSync(join(TOOLKIT, "overmaind-extension.json")))
  write(root, "tools/jam/workflows/perform-and-publish.md", readFileSync(join(TOOLKIT, "workflows/perform-and-publish.md")))
  function invoke(...args: string[]) {
    const reply = spawnSync(process.execPath, [executable, ...args, "--json"], { cwd: root, encoding: "utf8",
      env: { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", OVERMAIND_STATE_DIR: join(root, "state") } })
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  return { root, invoke }
}

test("the Markdown graph follows the Jam record across a revision, wait, resume and stale result", () => {
  const { root, invoke } = project()
  invoke("recipe", "workflow", "image")
  assert.equal(invoke("recipe", "workflow", "image").created, false)
  invoke("pipeline", "validate", "jam/image")
  invoke("run", "start", "image", "sample", "--brief-text", "A concept")
  const run = "sample:1"
  const first = invoke("pipeline", "start", "jam/image", "--name", "Ceramic lantern", "--input", JSON.stringify({ run }))
  assert.equal(first.name, "Ceramic lantern")
  assert.equal(first.step, "do")
  assert.equal(first.inputs.evidence.step.skill, "jam-concept")
  const done = (visit: typeof first) => invoke("pipeline", "done", first.run, visit.visit, "--claim", visit.claim)
  const file = "work/.scratch/candidate.png"
  write(root, file, png(16, 16))
  const record = () => invoke("run", "record", run, "concept", "--file", file, "--tool", "fixture", "--note", "Candidate image")
  invoke("pipeline", "release", first.run, first.visit, "--claim", first.claim, "--note", "Evidence not yet recorded")
  const resumed = invoke("pipeline", "resume", first.run, "--agent", "successor")
  assert.equal(resumed.visit, first.visit)
  record()
  const review = done(resumed)
  assert.equal(review.step, "review")
  assert.equal(review.inputs.evidence.action, "review")
  invoke("pipeline", "wait", first.run, review.visit, "--claim", review.claim, "--reason", "Awaiting review")
  invoke("run", "review", run, "concept", "--revise", "--reason", "Change the colour")
  const revise = done(review)
  assert.equal(revise.step, "do")
  assert.equal(revise.inputs.evidence.step.state, "revise")
  write(root, file, png(16, 16, [40, 100, 160]))
  record()
  invoke("run", "review", run, "concept", "--accept", "--relay", "fixture: approved")
  write(root, file, png(16, 16, [20, 200, 80]))
  const stale = done(revise)
  assert.equal(stale.inputs.evidence.step.state, "stale")
  record()
  invoke("run", "review", run, "concept", "--accept", "--relay", "fixture: final accepted")
  const finished = done(stale)
  assert.equal(finished.outputs.receipt.run, run)
  invoke("pipeline", "rename", first.run, "Finished ceramic lantern")
  assert.equal(invoke("pipeline", "history", first.run).name, "Finished ceramic lantern")
})

test("existing stage graphs keep their review route and only stock helpers refresh", () => {
  const { root, invoke } = project()
  const file = ".overmaind/workflows/jam/step.md"
  const legacy = readFileSync(new URL("./fixtures/stage-4.2.md", import.meta.url), "utf8")
  invoke("recipe", "workflow", "image")
  write(root, file, legacy)
  invoke("recipe", "workflow", "image")
  assert.equal(readFileSync(join(root, file), "utf8"), legacy)

  invoke("run", "start", "image", "lamp", "--brief-text", "A ceramic lamp")
  const make = invoke("pipeline", "start", "jam/image", "--input", '{"run":"lamp:1"}')
  write(root, "work/.scratch/lamp.png", png(8, 8))
  invoke("run", "record", "lamp:1", "concept", "--file", "work/.scratch/lamp.png", "--tool", "fixture", "--note", "Candidate")
  const review = invoke("pipeline", "done", make.run, make.visit, "--claim", make.claim)
  assert.equal(review.step, "do", "old graphs still receive their work outcome")
  assert.equal(review.inputs.evidence.action, "review")
  invoke("run", "review", "lamp:1", "concept", "--accept", "--relay", "fixture: accepted")
  invoke("pipeline", "done", review.run, review.visit, "--claim", review.claim)

  assert.equal(invoke("recipe", "workflow", "image", "--refresh-step").stepUpdated, true)
  assert.equal(invoke("recipe", "workflow", "image", "--refresh-step").stepUpdated, false)
  const fresh = invoke("recipe", "workflow", "image", "--print").stepMarkdown
  assert.equal(readFileSync(join(root, file), "utf8"), fresh)
  const edited = legacy + "\nA project instruction.\n"
  write(root, file, edited)
  assert.throws(() => invoke("recipe", "workflow", "image", "--refresh-step"), /contains project edits/)
  assert.equal(readFileSync(join(root, file), "utf8"), edited)
})

test("a lost paid submission keeps the workflow on reconciliation until Jam has a receipt", () => {
  const { root, invoke } = project()
  const run = "fixture:1"
  invoke("recipe", "workflow", "image")
  invoke("run", "start", "image", "fixture", "--brief-text", "A test image")
  write(root, "work/request.json", "{}")
  invoke("job", "open", run, "concept", "--provider", "meshy", "--operation", "test",
    "--estimate", "1", "--request", "work/request.json", "--authorized", "fixture authorization", "--price-source", "fixture quote")
  invoke("job", "lost", run, "j1")
  const hold = invoke("pipeline", "start", "jam/image", "--input", JSON.stringify({ run }))
  assert.deepEqual(hold.inputs.evidence.jobs, ["j1"])
  const stillHeld = invoke("pipeline", "done", hold.run, hold.visit, "--claim", hold.claim)
  assert.deepEqual(stillHeld.inputs.evidence.jobs, ["j1"])
  invoke("job", "cancelled", run, "j1", "--evidence", "Provider confirmed no job exists")
  const work = invoke("pipeline", "done", hold.run, stillHeld.visit, "--claim", stillHeld.claim)
  assert.equal(work.inputs.evidence.step.id, "concept")
})

test("refresh updates an intact earlier recipe and its helpers as a set", () => {
  const { root, invoke } = project()
  const made = invoke("recipe", "workflow", "prop")
  const recipe = invoke("recipe", "show", "prop")
  const oldMain = workflowMarkdown(recipe, "tools/jam", "4.4")
  const oldFirst = firstWorkflowMarkdown(recipe.steps[0]!, "tools/jam", true)
  const oldStep = readFileSync(new URL("./fixtures/stage-4.2.md", import.meta.url), "utf8")
  write(root, made.path, oldMain)
  write(root, made.first, oldFirst)
  write(root, made.step, oldStep)
  const preview = invoke("recipe", "workflow", "prop", "--refresh", "--print")
  assert.deepEqual(preview.changes.map((change: { action: string }) => change.action), ["update", "update", "update"])
  assert.match(preview.changes[2].diff, /\+startBy: inputs/)
  assert.equal(readFileSync(join(root, made.path), "utf8"), oldMain)

  const edited = oldMain.replace("# Static prop", "# Project prop")
  assert.notEqual(edited, oldMain)
  write(root, made.path, edited)
  assert.throws(() => invoke("recipe", "workflow", "prop", "--refresh"), /contains project edits/)
  assert.equal(readFileSync(join(root, made.path), "utf8"), edited)
  assert.equal(readFileSync(join(root, made.step), "utf8"), oldStep)
  write(root, made.path, oldMain)

  write(root, ".overmaind/workflows/hold.md", "# Hold\n\n## Wait here\n\nReport when ready.\n")
  const held = invoke("pipeline", "start", "hold")
  assert.throws(() => invoke("recipe", "workflow", "prop", "--refresh"), /Finish open overmAInd runs/)
  assert.equal(readFileSync(join(root, made.path), "utf8"), oldMain)
  invoke("pipeline", "done", held.run, held.visit, "--claim", held.claim)

  const upgraded = invoke("recipe", "workflow", "prop", "--refresh")
  assert.deepEqual(upgraded.changes.map((change: { action: string }) => change.action), ["update", "update", "update"])
  assert.deepEqual(invoke("recipe", "workflow", "prop", "--refresh").changes.map((change: { action: string }) => change.action), ["keep", "keep", "keep"])
  invoke("pipeline", "validate", "jam/prop")
})

test("a static prop can enter at delivery and skip the engine stages when no adapter is configured", () => {
  const { invoke } = project()
  invoke("recipe", "workflow", "prop")
  invoke("run", "start", "prop", "imported", "--from", "delivery", "--brief-text", "Existing prop")
  const choice = invoke("pipeline", "start", "jam/prop", "--input", '{"run":"imported:1"}')
  let visit = invoke("pipeline", "done", choice.run, choice.visit, "--claim", choice.claim, "--outcome", "create")
  // Automatic advance may yield at its work limit on a slow machine; next resumes it.
  while (visit.state === "continue" || (visit.status === "waiting" && visit.command?.[0] === "next")) visit = invoke("pipeline", "next", visit.run)
  assert.equal(visit.inputs.evidence.step.id, "delivery")
  const history = invoke("pipeline", "history", visit.run)
  for (const step of ["collision", "import"]) {
    const visit = history.visits.find((entry: { step: string }) => entry.step === step)
    assert.equal(visit.result.outcome, "settled")
    assert.equal(visit.result.record.state, "skipped")
  }
})

function startable(invoke: (...args: string[]) => any) {
  const made = invoke("recipe", "workflow", "prop")
  assert.equal(made.first, ".overmaind/workflows/jam/concept.md")
  const listed = invoke("pipeline", "list")
  const starts = (name: string) => listed.find((entry: { name: string }) => entry.name === name).starts
    .map((start: { name: string; at: string; inputs: string[] }) => [start.name, start.at, start.inputs])
  assert.deepEqual(starts("jam/prop"), [
    ["brief", "choose-image", ["run"]],
    ["image", "supplied", ["run", "image", "source"]],
  ])
  // The concept workflow stands on its own: any Jam run whose recipe starts with a concept can use it.
  assert.deepEqual(starts("jam/concept"), [
    ["brief", "make", ["run", "recipe"]],
    ["image", "supplied", ["run", "recipe", "image", "source"]],
  ])
  const prop = listed.find((entry: { name: string }) => entry.name === "jam/prop")
  assert.equal(prop.startBy, "inputs")
  assert.deepEqual(prop.categories, ["Art", "3D"])
  const helper = invoke("pipeline", "show", "jam/step")
  assert.equal(helper.title, "Jam recipe stage")
  assert.equal(helper.internal, true)
  const run = prop.inputs.find((input: { name: string }) => input.name === "run").description
  // Each input leads with what to supply; formats and examples follow.
  const lead = (name: string) => prop.inputs.find((input: { name: string }) => input.name === name).description.split(/(?<=\.) /)[0]
  assert.deepEqual(["run", "image", "source"].map(lead), ["A Jam run with a brief.", "An existing concept image in the project.", "Where the image came from."])
  assert.match(run, /subject:attempt, for example lantern:1/)
  assert.match(run, /jam run start prop/)
  // A recheck is one fallback shared by every later stage; each says what it does.
  invoke("pipeline", "validate", "jam/prop")
  const rechecks = invoke("pipeline", "show", "jam/prop").steps.filter((step: { outcomes: string[] }) => step.outcomes.includes("recheck"))
  assert.ok(rechecks.length > 2)
  for (const step of rechecks) assert.match(step.outcomeNotes?.recheck ?? "", /checked again from the first; stages that are still accepted pass straight through/, step.id)
  assert.equal(rechecks.find((step: { id: string }) => step.id === "turnaround").outcomeNotes.settled, "Jam has accepted or skipped this stage, or it is not needed.")
}

type Invoke = (...args: string[]) => any
const CONCEPT = ".overmaind/workflows/jam/concept.md"
const STEP = ".overmaind/workflows/jam/step.md"

/** The run tree under a root: each run with its workflow and visits, found through the visits' children. */
function tree(invoke: Invoke, root: string) {
  const runs: Array<{ id: string; workflow: string; visits: Array<any> }> = []
  const walk = (id: string) => {
    const history = invoke("pipeline", "history", id)
    runs.push({ id, workflow: history.workflow, visits: history.visits })
    for (const visit of history.visits) for (const child of visit.children ?? []) walk(child)
  }
  walk(root)
  return runs
}

function jamRecord(root: string, invoke: Invoke, run: string) {
  const status = invoke("run", "status", run)
  const file = readJson(root, status.run) as { steps: { concept: { records: Array<{ id: string }> } }; jobs: unknown[] }
  return { status, file, concept: file.steps.concept.records }
}

// Both ways in hand the turnaround the same thing: the accepted concept record holding the image.
function accept(root: string, invoke: Invoke, run: string, review: any, image: string) {
  assert.equal(review.inputs.evidence.action, "review")
  assert.equal(review.inputs.evidence.step.id, "concept")
  invoke("run", "review", run, "concept", "--accept", "--relay", "fixture: use this concept")
  const turnaround = invoke("pipeline", "done", review.run, review.visit, "--claim", review.claim)
  assert.equal(turnaround.inputs.evidence.step.id, "turnaround")
  assert.equal(turnaround.inputs.evidence.step.state, "ready", "the turnaround is not waiting on its concept")
  assert.equal(turnaround.activeWorkflow, STEP)
  const from = turnaround.inputs.from
  assert.equal(from.step, "concept")
  assert.equal(from.state, "accepted")
  assert.deepEqual(from.files.map((file: { path: string }) => file.path), [image], "the turnaround is given the accepted concept image")
  const { concept } = jamRecord(root, invoke, run)
  assert.equal(from.record, concept.at(-1)?.id)
  return turnaround
}

test("a prop makes its concept by calling the reusable concept workflow, and resuming neither remakes nor re-requests it", () => {
  const { root, invoke } = project()
  startable(invoke)
  invoke("run", "start", "prop", "crate", "--brief-text", "A wooden supply crate")
  const run = "crate:1"
  const choice = invoke("pipeline", "start", "jam/prop", "--input", JSON.stringify({ run }))
  assert.equal(choice.step, "choose-image")
  assert.deepEqual(choice.outcomes, ["create", "supply"])
  const make = invoke("pipeline", "done", choice.run, choice.visit, "--claim", choice.claim, "--outcome", "create")
  // prop → concept workflow → shared step workflow, where an agent makes the image.
  const [prop, concept, step] = tree(invoke, make.run)
  assert.deepEqual([prop!.workflow, concept!.workflow, step!.workflow], [".overmaind/workflows/jam/prop.md", CONCEPT, STEP])
  assert.deepEqual(prop!.visits.map((visit) => visit.step), ["choose-image", "concept"])
  assert.deepEqual(concept!.visits.map((visit) => visit.step), ["make"])
  assert.equal(make.activeRun, step!.id)
  assert.equal(make.step, "do")
  assert.equal(make.inputs.evidence.step.id, "concept")
  assert.equal(make.inputs.evidence.step.skill, "jam-concept")
  assert.equal(make.inputs.from, null)

  // The agent makes the image, then stops before reporting. A successor gets the same visit.
  const candidate = "work/.scratch/crate.png"
  write(root, candidate, png(24, 24, [90, 60, 30]))
  invoke("run", "record", run, "concept", "--file", candidate, "--tool", "fixture", "--note", "Candidate image")
  invoke("pipeline", "release", make.run, make.visit, "--claim", make.claim, "--note", "Recorded the candidate; not reported yet")
  const successor = invoke("pipeline", "resume", make.run, "--agent", "successor")
  assert.equal(successor.visit, make.visit, "resuming hands over the same visit instead of starting another generation")
  const review = invoke("pipeline", "done", make.run, successor.visit, "--claim", successor.claim)
  // Reading the record finds the recorded image: the next visit reviews it, it does not make another.
  assert.equal(review.inputs.evidence.action, "review")

  // Waiting on the reviewer, a resume gets no new visit, so the review is not asked for twice.
  invoke("pipeline", "wait", make.run, review.visit, "--claim", review.claim, "--reason", "Awaiting the art lead's review")
  const held = invoke("pipeline", "resume", make.run, "--agent", "another")
  assert.notEqual(held.visit, review.visit)
  assert.equal(held.status, "busy")
  const turnaround = accept(root, invoke, run, review, candidate)

  // Resuming after the concept is accepted continues at the turnaround.
  const again = invoke("pipeline", "resume", make.run, "--agent", "later")
  assert.equal(again.status, "busy", "the turnaround visit is held, and nothing new is opened")
  const runs = tree(invoke, make.run)
  assert.equal(runs.filter((entry) => entry.workflow === CONCEPT).length, 1, "the concept workflow ran once")
  const generating = runs.flatMap((entry) => entry.visits)
    .filter((visit) => visit.step === "do" && visit.inputs?.evidence?.step?.id === "concept" && visit.inputs.evidence.action !== "review")
  assert.equal(generating.length, 1, "one generation visit for the concept")
  const { file, concept: records } = jamRecord(root, invoke, run)
  assert.equal(records.length, 1, "one concept image was recorded")
  assert.deepEqual(file.jobs, [])
  assert.equal(turnaround.inputs.from.record, records[0]?.id)
})

test("a prop can begin from a concept image the person already has, through the same concept workflow", () => {
  const { root, invoke } = project()
  startable(invoke)
  invoke("run", "start", "prop", "lamp", "--brief-text", "A brass desk lamp")
  const run = "lamp:1"
  const image = "art/lamp-sketch.png"
  write(root, image, png(32, 32, [180, 140, 40]))
  const supplied = invoke("pipeline", "start", "jam/prop", "--input", JSON.stringify({ run, image, source: "sketch by the art lead" }))
  assert.equal(supplied.step, "supplied")
  assert.equal(supplied.activeWorkflow, CONCEPT)
  assert.deepEqual(supplied.inputs, { run, image, source: "sketch by the art lead", toolkit: "tools/jam" })
  write(root, "work/.scratch/origin.md", "Supplied by the art lead at the start of the workflow.")
  invoke("run", "record", run, "concept", "--file", `concept=${image}`, "--source", "sketch by the art lead", "--source-evidence", "work/.scratch/origin.md", "--note", "Supplied at the start of the workflow")
  const review = invoke("pipeline", "done", supplied.run, supplied.visit, "--claim", supplied.claim)
  assert.equal(review.activeWorkflow, STEP)
  const turnaround = accept(root, invoke, run, review, image)
  const [prop, concept] = tree(invoke, supplied.run)
  assert.deepEqual(prop!.visits.map((visit) => visit.step), ["supplied", "turnaround"])
  assert.equal(concept!.workflow, CONCEPT)
  assert.deepEqual(concept!.visits.map((visit) => visit.step), ["supplied", "review"])
  assert.equal(jamRecord(root, invoke, run).concept.length, 1, "nothing was generated")

  write(root, image, png(32, 32, [8, 8, 8]))
  const restore = invoke("pipeline", "done", supplied.run, turnaround.visit, "--claim", turnaround.claim)
  assert.equal(restore.step, "restore-image")
  assert.deepEqual(restore.inputs.evidence.files, [image])
  assert.equal(restore.inputs.evidence.source, "sketch by the art lead")
  write(root, image, png(32, 32, [180, 140, 40]))
  const continued = invoke("pipeline", "done", supplied.run, restore.visit, "--claim", restore.claim, "--outcome", "restore")
  assert.equal(continued.inputs.evidence.step.id, "turnaround")
  assert.equal(jamRecord(root, invoke, run).concept.length, 1, "recovery reused the supplied image")
})

test("someone can supply a concept after the prop run starts", () => {
  const { root, invoke } = project()
  startable(invoke)
  const run = "bench:1"
  invoke("run", "start", "prop", "bench", "--brief-text", "A bench with an image supplied later")
  const choice = invoke("pipeline", "start", "jam/prop", "--input", JSON.stringify({ run }))
  assert.equal(choice.step, "choose-image")
  const image = "art/bench.png"
  const source = "sketch supplied by the art lead"
  write(root, image, png(16, 16))
  const intake = invoke("pipeline", "done", choice.run, choice.visit, "--claim", choice.claim, "--outcome", "supply",
    "--result", JSON.stringify({ image, source }))
  assert.equal(intake.activeWorkflow, CONCEPT)
  assert.equal(intake.step, "supplied")
  assert.deepEqual(intake.inputs, { run, image, source, toolkit: "tools/jam" })
  const [prop] = tree(invoke, choice.run)
  assert.deepEqual(prop!.visits.map((visit) => visit.step), ["choose-image", "provided-image"])
})

test("the concept workflow can run on its own for an existing Jam run", () => {
  const { root, invoke } = project()
  startable(invoke)
  invoke("run", "start", "prop", "stool", "--brief-text", "A three-legged stool")
  const run = "stool:1"
  const make = invoke("pipeline", "start", "jam/concept", "--start", "brief", "--input", JSON.stringify({ run, recipe: "prop" }))
  assert.equal(make.step, "do")
  const candidate = "work/.scratch/stool.png"
  write(root, candidate, png(16, 16, [120, 80, 40]))
  invoke("run", "record", run, "concept", "--file", candidate, "--tool", "fixture", "--note", "Candidate image")
  const review = invoke("pipeline", "done", make.run, make.visit, "--claim", make.claim)
  invoke("run", "review", run, "concept", "--accept", "--relay", "fixture: accepted")
  const finished = invoke("pipeline", "done", review.run, review.visit, "--claim", review.claim)
  assert.equal(finished.outputs.outcome, "settled")
  assert.deepEqual(finished.outputs.record.files.map((file: { path: string }) => file.path), [candidate])
})

test("stage links follow the recorded revision and preserve the contents of reviews", () => {
  const inputs = {run: "lantern:2", recipe: "prop", step: "uv"}
  const visit = {ended: "closed", children: [], publications: []}
  const action = (action: string, record: string) => ({...visit, id: action + record,
    inputs: {run: inputs.run, evidence: {id: "lantern", n: 2, action, step: {id: "uv"}}}, result: {record}})
  const settled = (record: string) => ({...visit, id: record, inputs, outcome: "settled", result: {step: "uv", outcome: "settled", record}})
  const history = {run: "child", inputs, visits: [action("work", "old"), action("review", "old"), settled("old"), settled("new"),
    {...settled("foreign"), inputs: {...inputs, run: "lantern:1"}},
    {...settled("aggregate"), children: ["nested"]},
    {...visit, id: "unfinished", ended: "", inputs, outcome: "settled", result: {step: "uv", outcome: "settled", record: "unfinished"}}]}
  assert.deepEqual(targets(history).map(v => [v.visit, v.relation]), [["workold", "made"], ["new", "supplied"]])
  assert.deepEqual(targets(history, "old").map(v => v.visit), ["workold"])
})

test("historical backfill and automatic settlement attach the exact output once", () => {
  const {root, invoke} = project()
  invoke("recipe", "workflow", "image")
  invoke("run", "start", "image", "lamp", "--brief-text", "A ceramic lamp")
  const file = "work/.scratch/lamp.png"
  write(root, file, png(16, 16))
  const {records} = invoke("run", "record", "lamp:1", "concept", "--file", file, "--tool", "fixture", "--note", "Candidate")
  invoke("run", "review", "lamp:1", "concept", "--accept", "--relay", "fixture: approved")
  const args = ["start", "jam/image", "--input", '{"run":"lamp:1"}']
  // A raw core invocation has no Jam post-commit publisher, just like a run made before this update.
  const raw = spawnSync(process.execPath, [join(TOOLKIT, "node_modules/overmaind/bin/overmaind"), ...args, "--json"],
    {cwd: root, encoding: "utf8", env: {...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", OVERMAIND_STATE_DIR: join(root, "state")}})
  assert.equal(raw.status, 0, raw.stderr)
  const {run} = JSON.parse(raw.stdout)
  const sync = (...flags: string[]) => invoke("pipeline", "sync-results", run, ...flags)
  const dry = sync("--dry-run")
  assert.equal(dry.wouldLink, 1)
  assert.equal(dry.entries[0].record, records[0].record)
  assert.equal(dry.entries[0].relation, "supplied")
  const linked = sync()
  assert.equal(linked.linked, 1)
  assert.equal(linked.entries[0].receipt, dry.entries[0].receipt)
  assert.equal(sync().alreadyLinked, 1)
  const automatic = invoke("pipeline", ...args)
  assert.equal(invoke("pipeline", "sync-results", automatic.run, "--dry-run").alreadyLinked, 1)
  write(root, file, png(16, 16, [40, 100, 160]))
  const changed = sync("--dry-run")
  assert.equal(changed.unavailable, 1)
  assert.match(changed.entries[0].message, /changed since record/)
})
