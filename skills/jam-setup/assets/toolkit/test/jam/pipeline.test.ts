import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"
import { jamProject, png, TOOLKIT, write } from "./fixtures.ts"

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
  let visit = invoke("pipeline", "start", "jam/prop", "--input", '{"run":"imported:1"}')
  while (visit.state === "continue") visit = invoke("pipeline", "next", visit.run)
  assert.equal(visit.inputs.evidence.step.id, "delivery")
  const history = invoke("pipeline", "history", visit.run)
  for (const step of ["collision", "import"]) {
    const visit = history.visits.find((entry: { step: string }) => entry.step === `check-${step}`)
    assert.equal(visit.result.state, "skipped")
  }
})
