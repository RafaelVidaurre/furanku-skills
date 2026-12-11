import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { catalogProject, openCatalog } from "./catalog-support.ts"
import { glb, png, TOOLKIT, write } from "./fixtures.ts"
import { answerReview, openReview, openViewer } from "./viewer-support.ts"

test("installed workflows keep their exact evidence and route both review verdicts across concurrent attempts", {timeout: 300_000}, async t => {
  const toolkit = "project tools/jam"
  const root = catalogProject({config: {toolkit}})
  const env = {...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "state"), OVERMAIND_STATE_DIR: join(root, "state", "workflows")}
  const launch = (executable: string, args: string[]) =>
    spawnSync(process.execPath, [executable, ...args], {cwd: root, env, encoding: "utf8"})
  const execute = (executable: string, ...args: string[]) => {
    const reply = launch(executable, args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  const install = (...flags: string[]) => execute(join(TOOLKIT, "../../scripts/install.mjs"), "--project", root, "--no-deps", "--workflows", ...flags)
  const executable = join(root, toolkit, "jam.mjs")
  const jam = (...args: string[]) => execute(executable, ...args, "--json")
  const pipe = (...args: string[]) => jam("pipeline", ...args)
  const refused = (pattern: RegExp, ...args: string[]) => {
    const reply = launch(executable, [...args, "--json"])
    assert.notEqual(reply.status, 0)
    assert.match(reply.stderr + reply.stdout, pattern)
  }
  const legacy = execute(join(TOOLKIT, "jam.mjs"), "run", "start", "provider-test", "old", "--brief-text", "pre-cutover", "--json")
  install()
  symlinkSync(join(TOOLKIT, "node_modules"), join(root, toolkit, "node_modules"), "dir")
  jam("workflow", "add", "3d-model", "3d-prop", "3d-character", "3d-animation", "image-round", "provider-test", "sound-effect", "voice-lines")
  t.after(() => launch(executable, ["catalog", "stop"]))
  const library = pipe("validate")
  assert.deepEqual([library.valid, library.workflows.length, library.steps.length], [true, 10, 11])
  assert.equal(jam("run", "status", legacy.attempt).recipe, "provider-test")
  const oldLedger = JSON.parse(readFileSync(join(root, legacy.run), "utf8"))
  assert.equal(oldLedger.workflow, undefined)
  refused(/legacy-recipe/, "run", "start", "asset", "old-model", "--brief-text", "legacy")
  assert.equal(jam("run", "start", "asset", "old-model", "--legacy-recipe", "--brief-text", "legacy").recipe, "asset")
  for (const name of ["3d-model", "3d-prop", "3d-character", "3d-animation", "image-round", "provider-test", "sound-effect", "voice-lines"]) {
    const opened = jam("run", "start", name, "fixture", "--brief-text", "Test the contract")
    const ledger = JSON.parse(readFileSync(join(root, opened.run), "utf8"))
    assert.equal(ledger.workflow.path, `.overmaind/workflows/jam/${name}.md`)
    assert.deepEqual(jam("run", "contract", name), ledger.workflow)
    assert.ok(ledger.workflow.policy.steps.length)
  }
  // Exercise the diagnostic's contract using only synthetic ledger receipts.
  const diagnostic = jam("run", "start", "provider-test", "probe", "--brief-text", "local fixture").attempt
  write(root, "request.json", "{}")
  write(root, "response.json", "{}")
  const recordResponse = ["run", "record", diagnostic, "test", "--file", "response=response.json", "--note", "fixture"]
  refused(/succeeded job/, ...recordResponse, "--tool", "fixture")
  const job = ["job", "open", diagnostic, "test", "--provider", "meshy", "--operation", "test",
    "--estimate", "1", "--request", "request.json", "--price-source", "fixture quote"]
  refused(/authorized/, ...job)
  jam(...job, "--authorized", "fixture")
  jam("job", "submitted", diagnostic, "j1", "--provider-job", "fixture-receipt")
  jam("job", "done", diagnostic, "j1", "--actual", "1", "--evidence", "fixture-receipt")
  assert.equal(jam(...recordResponse, "--job", "j1").records[0].state, "accepted")
  refused(/allows 1 provider job/, ...job, "--authorized", "fixture")
  refused(/deliver/i, "run", "deliver", diagnostic)
  const source = {subject: "barrel", brief: "A barrel", budget: "prop"}
  const art = "work/.scratch/concept.png"
  write(root, art, png(16, 16))
  write(root, "origin.md", "Project drawing")
  const start = (input: object) => pipe("start", "jam/3d-prop", "--input", JSON.stringify({...source, height: null, pivot: "bottom-center", scene: null, ...input}))
  const generated = start({})
  const supplied = start({image: art, source: "Project drawing"})
  assert.equal(jam("run", "next", generated.inputs.run).workflow, generated.root)
  assert.deepEqual([generated.step, generated.inputs.run, supplied.step, supplied.inputs.run], ["make", "barrel:1", "supplied", "barrel:2"])
  write(root, "fixture.glb", await glb({triangles: 1000, texture: 8}))
  const outside = pipe("start", "jam/3d-model", "--input", JSON.stringify({...source, model: "fixture.glb", entry: "uv", source: "Project model"}))
  assert.deepEqual([outside.step, outside.inputs.run, outside.inputs.from.source], ["uv", "barrel:3", "Project model"])

  refused(/job from another attempt/, "run", "record", generated.inputs.run, "concept", "--file", art, "--note", "fixture", "--job", "probe/j1")
  refused(/cannot be used as content/, "run", "record", generated.inputs.run, "concept", "--file", art, "--note", "fixture", "--job", diagnostic + "/j1")
  const unsupported = pipe("start", "jam/engine-import", "--input", JSON.stringify({run: generated.inputs.run, kind: "static", target: null}))
  assert.deepEqual([unsupported.step, unsupported.inputs.run], ["skip", generated.inputs.run])

  // An older and a newer attempt can each own a review for the same project file.
  const app = openCatalog(root)
  const viewer = await openViewer(executable, root, env)
  for (const [visit, verdict] of [[generated, "approved"], [supplied, "changes"]] as const) {
    const attempt = visit.inputs.run
    refused(/exact subject:attempt/, "run", "record", "barrel", "concept", "--file", art, "--note", "Candidate", "--tool", "fixture")
    const receipt = jam("run", "record", attempt, "concept", "--file", art, "--note", "Candidate", ...(visit === supplied ? ["--source", "Project drawing", "--source-evidence", "origin.md"] : ["--tool", "fixture"]))
    const record = receipt.records[0].record
    refused(/candidate has changed/, "run", "request-review", attempt, "concept", "--record", "different-record")
    refused(/exact workflow attempt/, "run", "request-review", "barrel", "concept", "--record", record)
    refused(/record|candidate/, "run", "review", attempt, "concept", "--accept", "--relay", "fixture: approved", "--record", "different-record")
    const review = pipe("done", visit.root, visit.visit, "--claim", visit.claim, "--result", JSON.stringify({record}))
    assert.deepEqual([review.inputs.run, review.inputs.step, review.inputs.record], [attempt, "concept", record])
    const bound = pipe("review", visit.root, review.visit, "--claim", review.claim)
    const submitted = await app.run("review.get", {submission: bound.submission})
    assert.match(submitted.title, new RegExp(attempt))
    assert.equal((await answerReview(viewer, visit.root, () => ({verdict, comment: "Adjust the hoops"}))).status, 200)
    const next = pipe("review-watch", bound.activeRun, review.visit, "--seconds", "45")
    assert.deepEqual([next.step, next.inputs.run], [verdict === "approved" ? "turnaround" : "make", attempt])
    assert.equal(jam("run", "status", attempt).steps[0].decidedSubmission, bound.submission)
  }

  // Finish the supplied-model path without a provider or an engine.
  const modelRun = outside.inputs.run
  const mesh = ["--file", "model=fixture.glb", "--note", "Synthetic model"]
  jam("run", "record", modelRun, "uv", ...mesh, "--source", "Fixture model", "--source-evidence", "origin.md", "--accept", "Verified fixture UV")
  const advance = (visit: typeof outside, result: object) => pipe("done", visit.root, visit.visit, "--claim", visit.claim, "--result", JSON.stringify(result))
  const texture = advance(outside, {model: "fixture.glb"})
  jam("run", "record", modelRun, "texture", ...mesh, "--tool", "fixture", "--accept", "Verified fixture texture")
  const final = advance(texture, {model: "fixture.glb"})
  assert.deepEqual([final.step, final.inputs.run], ["final", modelRun])
  const finalRecord = jam("run", "record", modelRun, "delivery", ...mesh, "--tool", "fixture").records[0].record
  const signOff = advance(final, {record: finalRecord})
  const signOffReview = pipe("review", signOff.root, signOff.visit, "--claim", signOff.claim)
  assert.equal((await answerReview(viewer, signOff.root, () => ({verdict: "approved", comment: "Checked fixture GLB"}))).status, 200)
  assert.equal((await app.run("review.get", {submission: signOffReview.submission})).counts.approved, 1)
  const delivery = pipe("review-watch", signOffReview.activeRun, signOff.visit, "--seconds", "45")
  assert.deepEqual([delivery.step, delivery.inputs.run], ["deliver", modelRun])
  const delivered = jam("run", "deliver", modelRun)
  assert.equal(advance(delivery, {delivered: delivered.delivered}).status, "finished")
  assert.equal(jam("run", "where", modelRun).delivered, true)

  install("--force")
  assert.equal(jam("run", "status", "barrel:1").steps[0].state, "accepted")
  assert.equal(jam("run", "status", "barrel:2").steps[0].state, "revise")

  await t.test("a claimed review can replace its frozen candidate and accept just the new record", async t => {
    const make = start({})
    const attempt = make.inputs.run
    const record = (file: string) => jam("run", "record", attempt, "concept", "--file", file, "--tool", "fixture", "--note", "Candidate").records[0].record
    const original = record(art)
    const review = pipe("done", make.root, make.visit, "--claim", make.claim, "--result", JSON.stringify({record: original}))
    const assignment = [review.root, review.visit, "--claim", review.claim]
    const first = pipe("review", ...assignment)
    const oldQuestion = await openReview(viewer, review.root)
    const correctedPath = "work/.scratch/corrected-concept.png"
    write(root, correctedPath, png(16, 16, [40, 100, 160]))
    const corrected = record(correctedPath)

    refused(new RegExp(`jam pipeline review-replace .* --record ${corrected}`), "pipeline", "review", ...assignment)
    const relay = (item: string) => ["answer", review.root, review.visit, "--verdicts", JSON.stringify({items: [{id: item, verdict: "approved"}]}), "--relay", "Fixture reviewer"]
    refused(/newer candidate/, "pipeline", ...relay(first.items[0].id))
    const history = () => pipe("history", first.activeRun).visits.find((visit: {id: string}) => visit.id === review.visit)
    const before = history()
    const ledger = () => JSON.parse(readFileSync(join(root, jam("run", "status", attempt).run), "utf8"))
    const replace = ["review-replace", ...assignment, "--record", corrected]
    const help = launch(executable, ["pipeline", "wait", "--help"])
    assert.equal(help.status, 0, help.stderr)
    if (!help.stdout.includes("--review-publication")) {
      refused(/requires an overmAInd version with wait --review-publication/, "pipeline", ...replace)
      assert.deepEqual(history(), before)
      assert.equal(ledger().steps.concept.records.at(-1).submission, undefined)
      t.diagnostic("Verified the older runtime refuses replacement. The scoped review requires the upstream build.")
      return
    }

    refused(/claim/i, "pipeline", "review-replace", review.root, review.visit, "--claim", "wrong-claim", "--record", corrected)
    refused(/candidate changed/, "pipeline", "review-replace", ...assignment, "--record", original)
    assert.deepEqual(history(), before)
    assert.equal(ledger().steps.concept.records.at(-1).submission, undefined)

    const replacement = pipe(...replace)
    assert.equal(replacement.record, corrected)
    assert.notEqual(replacement.submission, first.submission)
    assert.equal(replacement.items.length, 1)
    const newQuestion = await openReview(viewer, review.root)
    assert.deepEqual(newQuestion.review.items.map(item => item.id), [replacement.items[0].id])
    const shown = await fetch(new URL(newQuestion.review.items[0]!.url, viewer))
    assert.equal(shown.status, 200)
    assert.deepEqual(Buffer.from(await shown.arrayBuffer()), readFileSync(join(root, correctedPath)))
    assert.notEqual(newQuestion.asked, oldQuestion.asked)
    assert.deepEqual(pipe(...replace), replacement)
    assert.equal((await openReview(viewer, review.root)).asked, newQuestion.asked)
    const replaced = history()
    assert.deepEqual(replaced.publications.map((entry: {receipt: string}) => entry.receipt), [first.receipt, replacement.receipt])
    assert.deepEqual(replaced.waits.map((wait: {reviewPublications: string[]}) => wait.reviewPublications), [[first.receipt], [replacement.receipt]])
    refused(/verdict|item/i, "pipeline", ...relay(first.items[0].id))
    const next = pipe(...relay(replacement.items[0].id))
    assert.equal(next.step, "turnaround")
    assert.equal(history().result.record, corrected)
    assert.equal((await app.run("review.get", {submission: first.submission})).counts.approved, 0)
    assert.equal((await app.run("review.get", {submission: replacement.submission})).counts.approved, 1)
    assert.equal(pipe("review-watch", ...replacement.next.slice(2), "--seconds", "0").step, "turnaround")
  })
})
