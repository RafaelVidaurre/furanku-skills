import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"
import { jamProject, png, readJson, TOOLKIT, write } from "./fixtures.ts"

function project() {
  const root = jamProject({ git: true })
  const executable = join(TOOLKIT, "jam.mjs")
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  write(root, "tools/jam/workflows/perform.md", readFileSync(join(TOOLKIT, "workflows/perform.md")))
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
  const first = invoke("pipeline", "start", "jam/image", "--input", JSON.stringify({ run }))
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
  assert.equal(review.inputs.evidence.action, "review")
  invoke("pipeline", "wait", first.run, review.visit, "--claim", review.claim, "--reason", "Awaiting review")
  invoke("run", "review", run, "concept", "--revise", "--reason", "Change the colour")
  const revise = done(review)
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

test("a static prop can enter at delivery and skip the engine stages when no adapter is configured", () => {
  const { invoke } = project()
  invoke("recipe", "workflow", "prop")
  invoke("run", "start", "prop", "imported", "--from", "delivery", "--brief-text", "Existing prop")
  let visit = invoke("pipeline", "start", "jam/prop", "--start", "brief", "--input", '{"run":"imported:1"}')
  while (visit.state === "continue") visit = invoke("pipeline", "next", visit.run)
  assert.equal(visit.inputs.evidence.step.id, "delivery")
  const history = invoke("pipeline", "history", visit.run)
  for (const step of ["collision", "import"]) {
    const visit = history.visits.find((entry: { step: string }) => entry.step === step)
    assert.equal(visit.result.outcome, "settled")
    assert.equal(visit.result.record.state, "skipped")
  }
})

function startable(invoke: (...args: string[]) => any) {
  invoke("recipe", "workflow", "prop")
  const listed = invoke("pipeline", "list").find((entry: { name: string }) => entry.name === "jam/prop")
  assert.deepEqual(listed.starts.map((start: { name: string; at: string; inputs: string[] }) => [start.name, start.at, start.inputs]), [
    ["brief", "concept", ["run"]],
    ["image", "supplied", ["run", "image", "source"]],
  ])
  assert.match(listed.inputs.find((input: { name: string }) => input.name === "run").description, /jam run start prop/)
}

// Both ways into the prop pipeline must leave the same thing for the turnaround to build on:
// an accepted concept record holding the image, whether it was supplied or generated.
function reachTurnaround(root: string, invoke: (...args: string[]) => any, run: string, review: any, image: string) {
  assert.equal(review.inputs.evidence.action, "review")
  assert.equal(review.inputs.evidence.step.id, "concept")
  invoke("run", "review", run, "concept", "--accept", "--relay", "fixture: use this concept")
  const turnaround = invoke("pipeline", "done", review.run, review.visit, "--claim", review.claim)
  assert.equal(turnaround.inputs.evidence.step.id, "turnaround")
  assert.equal(turnaround.inputs.evidence.step.state, "ready", "the turnaround is not waiting on its concept")
  assert.deepEqual(turnaround.inputs.evidence.step.needs, ["concept"])
  const status = invoke("run", "status", run)
  const concept = status.steps.find((step: { step: string }) => step.step === "concept")
  assert.equal(concept.state, "accepted")
  const find = (value: unknown): any => {
    if (Array.isArray(value)) return value.map(find).find(Boolean)
    if (value === null || typeof value !== "object") return undefined
    if ((value as { id?: unknown }).id === concept.record) return value
    return Object.values(value).map(find).find(Boolean)
  }
  const record = find(readJson(root, status.run))
  assert.deepEqual(record.files.map((file: { path: string }) => file.path), [image], "the accepted concept record holds the image")
  return turnaround
}

test("a prop can begin from a concept image the person already has", () => {
  const { root, invoke } = project()
  startable(invoke)
  invoke("run", "start", "prop", "lamp", "--brief-text", "A brass desk lamp")
  const run = "lamp:1"
  const image = "art/lamp-sketch.png"
  write(root, image, png(32, 32, [180, 140, 40]))
  const supplied = invoke("pipeline", "start", "jam/prop", "--start", "image", "--input", JSON.stringify({ run, image, source: "sketch by the art lead" }))
  assert.equal(supplied.step, "supplied")
  assert.deepEqual(supplied.inputs, { run, image, source: "sketch by the art lead", toolkit: "tools/jam" })
  write(root, "work/.scratch/origin.md", "Supplied by the art lead at the start of the workflow.")
  invoke("run", "record", run, "concept", "--file", `concept=${image}`, "--source", "sketch by the art lead", "--source-evidence", "work/.scratch/origin.md", "--note", "Supplied at the start of the workflow")
  const review = invoke("pipeline", "done", supplied.run, supplied.visit, "--claim", supplied.claim)
  reachTurnaround(root, invoke, run, review, image)
  const steps = invoke("pipeline", "history", supplied.run).visits.map((visit: { step: string }) => visit.step)
  assert.deepEqual(steps, ["supplied", "concept", "turnaround"])
})

test("a prop can make its concept with the shared step workflow and continue from its result", () => {
  const { root, invoke } = project()
  startable(invoke)
  invoke("run", "start", "prop", "crate", "--brief-text", "A wooden supply crate")
  const run = "crate:1"
  const make = invoke("pipeline", "start", "jam/prop", "--start", "brief", "--input", JSON.stringify({ run }))
  assert.notEqual(make.activeRun, make.run, "the concept is made in a called run of the step workflow")
  assert.equal(make.step, "do")
  assert.equal(make.inputs.evidence.step.id, "concept")
  assert.equal(make.inputs.evidence.step.skill, "jam-concept")
  const candidate = "work/.scratch/crate.png"
  write(root, candidate, png(24, 24, [90, 60, 30]))
  invoke("run", "record", run, "concept", "--file", candidate, "--tool", "fixture", "--note", "Candidate image")
  const review = invoke("pipeline", "done", make.run, make.visit, "--claim", make.claim)
  const turnaround = reachTurnaround(root, invoke, run, review, candidate)
  const root_ = invoke("pipeline", "history", make.run)
  const concept = root_.visits.find((visit: { step: string }) => visit.step === "concept")
  assert.equal(concept.result.outcome, "settled")
  assert.equal(concept.result.record.state, "accepted")
  assert.equal(turnaround.activeWorkflow, ".overmaind/workflows/jam/step.md")
})
