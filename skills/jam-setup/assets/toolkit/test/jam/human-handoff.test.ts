import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import { join, relative } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { fileKey } from "../../src/catalog/records/layout.ts"
import { catalogProject, openCatalog } from "./catalog-support.ts"
import { tone } from "../catalog/helpers.ts"
import { png, TOOLKIT, write } from "./fixtures.ts"
import { answerReview, openReview, openViewer } from "./viewer-support.ts"

test("a person's overmaind review of a Jam candidate is recorded in the catalog and decides the visit", { timeout: 180_000 }, async () => {
  const root = catalogProject()
  const executable = join(TOOLKIT, "jam.mjs")
  const env = { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "local-state"), OVERMAIND_STATE_DIR: join(root, "local-state", "runs") }
  const launch = (args: string[], input?: string) =>
    spawnSync(process.execPath, [executable, ...args, "--json"], { cwd: root, encoding: "utf8", env, ...(input === undefined ? {} : { input }) })
  const run = (...args: string[]) => {
    const reply = launch(args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  for (const file of ["overmaind-extension.json", "workflows/perform-and-publish.md"])
    write(root, "tools/jam/" + file, readFileSync(join(TOOLKIT, file)))
  run("recipe", "workflow", "image")
  run("run", "start", "image", "sample", "--brief-text", "A concept to review", "--human", "concept")
  const first = run("pipeline", "start", "jam/image", "--input", JSON.stringify({ run: "sample:1" }))
  write(root, "work/.scratch/image.png", png(16, 16))
  run("run", "record", "sample:1", "concept", "--file", "work/.scratch/image.png", "--tool", "fixture", "--note", "Candidate")
  const visit = run("pipeline", "done", first.run, first.visit, "--claim", first.claim)
  assert.equal(visit.inputs.evidence.action, "review")
  assert.notEqual(launch(["pipeline", "review", first.run, visit.visit, "--claim", "wrong"]).status, 0)

  const asked = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  assert.ok(asked.submission && asked.receipt)
  assert.deepEqual(asked.next, ["pipeline", "review-watch", visit.activeRun, visit.visit])
  assert.equal(run("pipeline", "review-watch", visit.activeRun, visit.visit, "--seconds", "0").status, "waiting")
  const waiting = run("pipeline", "history", visit.activeRun).visits.find((v: { id: string }) => v.id === visit.visit)
  assert.equal(waiting.waits.at(-1).review, "jam/catalog")
  assert.match(waiting.waits.at(-1).question, /A concept to review/)

  // An unknown item or outcome records nothing and leaves the step waiting for the review.
  const payload = (items: unknown[], outcomes = ["done"]) => JSON.stringify({ run: first.run, visit: visit.visit, step: "review", kind: "jam/catalog", asked: "2026-12-09T00:00:00.000Z", outcomes, words: null, items })
  assert.notEqual(launch(["run", "decide"], payload([{ id: "x", record: "nobody:1/concept/r1", label: "Concept", verdict: "approved", comment: null }])).status, 0)
  const current = run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").record
  assert.notEqual(launch(["run", "decide"], payload([{ id: "x", record: `sample:1/concept/${current}`, label: "Concept", verdict: "approved", comment: null }], ["ship", "hold"])).status, 0)
  assert.equal(run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").state, "review")

  // The person answers in the overmaind viewer, which runs Jam's decide command.
  const viewer = await openViewer(executable, root, env)
  const drawn = await openReview(viewer, first.run)
  assert.equal(drawn.review.label, "Catalog review")
  assert.match(JSON.stringify(drawn.review), /Send it back to be reworked from this one/)
  assert.deepEqual(asked.items.map((item: { id: string }) => item.id), drawn.review.items.map((item) => item.id))
  const answered = await answerReview(viewer, first.run, () => ({ verdict: "changes", comment: "Make the lid taller" }), "Close.")
  assert.deepEqual([answered.status, answered.body], [200, { answered: true }])
  const reviewed = run("pipeline", "history", visit.activeRun).visits.find((v: { id: string }) => v.id === visit.visit)
  assert.equal(reviewed.outcome, "done")
  assert.deepEqual([reviewed.result.verdict, reviewed.result.decision, reviewed.result.submission], ["changes", "revise", asked.submission])
  assert.match(reviewed.result.reason, /Make the lid taller/)
  assert.deepEqual(reviewed.result.items.map((item: { id: string; verdict: string; comment: string }) => [item.id, item.verdict, item.comment]), [[drawn.review.items[0]!.id, "changes", "Make the lid taller"]])
  assert.equal(reviewed.answer.review.items[0].verdict, "changes")

  const status = run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept")
  assert.equal(status.state, "revise")
  assert.match(status.reason, /Make the lid taller/)
  const catalog = openCatalog(root)
  type Review = { items: { parts: { reviewable: boolean; verdict: string | null; decision: { comment: string; by: { kind: string }; relay?: unknown } | null }[] }[]; decisions: unknown[] }
  const decided = await catalog.run("review.get", { submission: asked.submission }) as Review
  const part = decided.items[0]!.parts.find((p) => p.reviewable)!
  assert.equal(part.verdict, "changes")
  assert.equal(part.decision?.by.kind, "human")
  assert.equal(part.decision?.relay, undefined, "an answer in the viewer is the person's own")
  // The record is one item: its comment is about the record, with no file named.
  assert.match(part.decision!.comment, /^Close\.\nMake the lid taller$/)

  // The same answer arriving again (same visit, same question) records nothing new.
  const again = {
    run: first.run, visit: visit.visit, step: "review", kind: "jam/catalog", asked: waiting.waits.at(-1).since, outcomes: ["done"], words: "Close.",
    items: [{ id: drawn.review.items[0]!.id, record: `sample:1/concept/${status.record}`, label: "Concept", verdict: "changes", comment: "Make the lid taller" }]
  }
  const started = Date.now()
  const replay = launch(["run", "decide"], JSON.stringify(again))
  assert.equal(replay.status, 0, replay.stderr || replay.stdout)
  assert.ok(Date.now() - started < 10_000, "overmaind stops a decide command after ten seconds")
  assert.deepEqual(JSON.parse(replay.stdout).outcome, "done")
  const replayed = await openCatalog(root).run("review.get", { submission: asked.submission }) as Review
  assert.equal(decided.decisions.length, 1)
  assert.deepEqual(replayed.decisions, decided.decisions)
  assert.equal(run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").state, "revise")

  const next = run("pipeline", "review-watch", visit.activeRun, visit.visit, "--seconds", "0")
  assert.equal(next.inputs.evidence.action, "work")
  assert.match(JSON.stringify(next.inputs.evidence), /Make the lid taller/)
})

test("an answer an agent relays from elsewhere is recorded as that relay, not as this checkout's person", { timeout: 180_000 }, async () => {
  const root = catalogProject()
  const executable = join(TOOLKIT, "jam.mjs")
  const env = { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "local-state"), OVERMAIND_STATE_DIR: join(root, "local-state", "runs") }
  const launch = (args: string[], input?: string) =>
    spawnSync(process.execPath, [executable, ...args, "--json"], { cwd: root, encoding: "utf8", env, ...(input === undefined ? {} : { input }) })
  const run = (...args: string[]) => {
    const reply = launch(args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  for (const file of ["overmaind-extension.json", "workflows/perform-and-publish.md"])
    write(root, "tools/jam/" + file, readFileSync(join(TOOLKIT, file)))
  run("recipe", "workflow", "image")
  run("run", "start", "image", "sample", "--brief-text", "A concept to review", "--human", "concept")
  const first = run("pipeline", "start", "jam/image", "--input", JSON.stringify({ run: "sample:1" }))
  write(root, "work/.scratch/image.png", png(16, 16))
  run("run", "record", "sample:1", "concept", "--file", "work/.scratch/image.png", "--tool", "fixture", "--note", "Candidate")
  const visit = run("pipeline", "done", first.run, first.visit, "--claim", first.claim)
  const asked = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  const current = run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").record
  const since = run("pipeline", "history", visit.activeRun).visits.find((v: { id: string }) => v.id === visit.visit).waits.at(-1).since

  // A relayed answer must say where it was given; refused, it records nothing.
  const bare = { run: first.run, visit: visit.visit, step: "review", kind: "jam/catalog", asked: "2026-12-09T00:00:00.000Z", outcomes: ["done"], words: null, answeredIn: "relay", relay: null,
    items: [{ id: asked.items[0].id, record: `sample:1/concept/${current}`, label: "Concept", verdict: "approved", comment: null }] }
  assert.notEqual(launch(["run", "decide"], JSON.stringify(bare)).status, 0)
  assert.equal(run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").state, "review")

  // The person said yes in chat; an agent passes it on through overmaind.
  run("pipeline", "answer", first.run, visit.visit, "--verdicts", JSON.stringify({ items: [{ id: asked.items[0].id, verdict: "approved" }] }), "--words", "Ship it", "--relay", "team chat")
  const reviewed = run("pipeline", "history", visit.activeRun).visits.find((v: { id: string }) => v.id === visit.visit)
  assert.deepEqual([reviewed.outcome, reviewed.result.decision, reviewed.result.relay], ["done", "accept", "team chat"])

  type Decision = { by: { name: string; kind: string }; relay?: { by: string; channel: string; words: string }; comment: string }
  const decided = await openCatalog(root).run("review.get", { submission: asked.submission }) as { decisions: Decision[] }
  assert.equal(decided.decisions.length, 1)
  const [decision] = decided.decisions
  assert.equal(decision!.by.kind, "agent", "the agent that passed the answer on is the actor, not the checkout's git user")
  assert.deepEqual(decision!.relay, { by: "a person", channel: "team chat", words: "Ship it" })
  const step = run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept")
  assert.equal(step.state, "accepted")
  assert.deepEqual([step.decided.via, step.decided.channel], ["relay", "team chat"])

  // The same relayed answer arriving again records nothing new.
  const again = { ...bare, asked: since, words: "Ship it", relay: "team chat" }
  const replay = launch(["run", "decide"], JSON.stringify(again))
  assert.equal(replay.status, 0, replay.stderr || replay.stdout)
  assert.deepEqual((await openCatalog(root).run("review.get", { submission: asked.submission }) as { decisions: Decision[] }).decisions, decided.decisions)
})

test("a decide killed after recording the decision is retried within the time limit: the same outcome, nothing recorded twice, no lock in the way", { timeout: 180_000 }, async () => {
  const root = catalogProject()
  const executable = join(TOOLKIT, "jam.mjs")
  const env = { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "local-state"), OVERMAIND_STATE_DIR: join(root, "local-state", "runs") }
  const launch = (args: string[], input?: string) =>
    spawnSync(process.execPath, [executable, ...args, "--json"], { cwd: root, encoding: "utf8", env, ...(input === undefined ? {} : { input }) })
  const run = (...args: string[]) => {
    const reply = launch(args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  for (const file of ["overmaind-extension.json", "workflows/perform-and-publish.md"])
    write(root, "tools/jam/" + file, readFileSync(join(TOOLKIT, file)))
  run("recipe", "workflow", "image")
  run("run", "start", "image", "sample", "--brief-text", "A concept to review", "--human", "concept")
  const first = run("pipeline", "start", "jam/image", "--input", JSON.stringify({ run: "sample:1" }))
  write(root, "work/.scratch/image.png", png(16, 16))
  run("run", "record", "sample:1", "concept", "--file", "work/.scratch/image.png", "--tool", "fixture", "--note", "Candidate")
  const visit = run("pipeline", "done", first.run, first.visit, "--claim", first.claim)
  const asked = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  const current = run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").record
  const since = run("pipeline", "history", visit.activeRun).visits.find((v: { id: string }) => v.id === visit.visit).waits.at(-1).since
  const runFile = join(root, "work/.scratch", (readdirSync(join(root, "work/.scratch"), { recursive: true }) as string[]).find((path) => path.startsWith("sample") && path.endsWith("run.json"))!)
  const unreviewed = readFileSync(runFile)

  // A project source that takes longer to load than overmaind waits: deciding never loads it.
  write(root, "catalog/slow.mjs", "export default { name: \"slow\", sources: [{ name: \"slow\", inputs: () => [], load: () => new Promise((done) => setTimeout(() => done({}), 15000)) }] }\n")
  write(root, "catalog.config.json", JSON.stringify({ version: 3, plugins: ["jam", "./catalog/slow.mjs"] }))
  const review = JSON.stringify({ run: first.run, visit: visit.visit, step: "review", kind: "jam/catalog", asked: since, outcomes: ["done"], words: "Ship it", answeredIn: "relay", relay: "team chat",
    items: [{ id: asked.items[0].id, record: `sample:1/concept/${current}`, label: "Concept", verdict: "approved", comment: null }] })
  const decide = () => {
    const started = Date.now()
    const reply = launch(["run", "decide"], review)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    assert.ok(Date.now() - started < 10_000, `overmaind stops a decide command after ten seconds; this one took ${Date.now() - started}ms`)
    return reply.stdout
  }
  const answered = decide()
  assert.equal(JSON.parse(answered).outcome, "done")
  type Decision = { id: string }
  const recorded = await openCatalog(root).run("review.get", { submission: asked.submission }) as { items: { id: string }[]; decisions: Decision[] }
  const decided = recorded.decisions
  assert.equal(decided.length, 1)

  // Killed after the catalog recorded the decision: the run never heard of it, and the locks the
  // command held are still there, naming a process that is gone.
  writeFileSync(runFile, unreviewed)
  const gone = JSON.stringify({ pid: 2 ** 22 + 7, host: hostname(), at: "2026-12-11T16:30:43.000Z" })
  const request = `request:overmaind:${visit.visit}:${since}:${recorded.items[0]!.id}`
  write(root, `.catalog/.local/locks/${fileKey(request)}.lock`, JSON.stringify({ name: request, ...JSON.parse(gone) }))
  write(root, relative(root, `${runFile}.lock`), gone)
  assert.equal(decide(), answered, "the retry answers what the first attempt did")
  assert.deepEqual((await openCatalog(root).run("review.get", { submission: asked.submission }) as { decisions: Decision[] }).decisions, decided, "and records nothing again")
  assert.equal(run("run", "status", "sample:1").steps.find((s: { step: string }) => s.step === "concept").state, "accepted")
  assert.deepEqual(readdirSync(join(root, ".catalog/.local/locks")), [], "no lock is left behind")
  assert.equal(existsSync(`${runFile}.lock`), false)
})

test("a pick review accepts the one chosen candidate, sends the one chosen with changes back to be refined, or sends every candidate back for a new round, and a later round reviews again", { timeout: 180_000 }, () => {
  const root = catalogProject()
  const env = { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "local-state") }
  const launch = (args: string[], input?: string) =>
    spawnSync(process.execPath, [join(TOOLKIT, "jam.mjs"), ...args, "--json"], { cwd: root, encoding: "utf8", env, ...(input === undefined ? {} : { input }) })
  const run = (...args: string[]) => {
    const reply = launch(args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  const concept = (subject: string) => run("run", "status", `${subject}:1`).steps.find((s: { step: string }) => s.step === "concept")
  let round = 0
  const paint = (subject: string) => {
    write(root, `work/.scratch/${subject}-${++round}.png`, png(16, 16, [40 + round * 20, 90, 160]))
    run("run", "record", `${subject}:1`, "concept", "--file", `work/.scratch/${subject}-${round}.png`, "--tool", "fixture", "--note", `Candidate ${round}`)
    return { id: `${subject}${round}`.padEnd(16, "0") + ":concept", record: `${subject}:1/concept/${concept(subject).record}`, slot: "concept", label: subject, comment: null as string | null }
  }
  const decide = (kind: string, items: object[], words: string | null = null) => launch(["run", "decide"], JSON.stringify({
    run: "r", visit: "v", step: "paint", kind, asked: `2026-12-09T00:00:0${round}.000Z`, outcomes: ["accepted", "revise"], words, items
  }))
  const judged = (items: ReturnType<typeof paint>[], verdicts: string[]) => items.map((item, i) => ({ ...item, verdict: verdicts[i] }))
  for (const subject of ["harbour", "marsh"]) run("run", "start", "image", subject, "--brief-text", "A scene to paint", "--human", "concept")
  let candidates = [paint("harbour"), paint("marsh")]

  for (const [verdicts, why] of [[["chosen", "chosen-with-changes"], /exactly one/], [["not-chosen", "not-chosen"], /new round/], [["chosen-with-changes", "not-chosen"], /what to change/]] as const) {
    const refused = decide("jam/pick", judged(candidates, [...verdicts]))
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr + refused.stdout, why)
  }
  assert.deepEqual([concept("harbour").state, concept("marsh").state], ["review", "review"])

  // None chosen, with words: every candidate goes back for a new round.
  const none = decide("jam/pick", judged(candidates, ["not-chosen", "not-chosen"]).map((item, i) => (i ? { ...item, comment: "Too green" } : item)), "Try dusk light")
  assert.equal(none.status, 0, none.stderr || none.stdout)
  const sentBack = JSON.parse(none.stdout)
  assert.deepEqual([sentBack.outcome, sentBack.result.verdict, sentBack.result.chosen], ["revise", "changes", null])
  assert.equal(sentBack.result.items[1].comment, "Too green")
  assert.deepEqual([concept("harbour").state, concept("marsh").state], ["revise", "revise"])
  assert.match(concept("marsh").reason, /Try dusk light[\s\S]*Too green/)

  // The next round: one chosen, with changes. Nothing is accepted: the chosen record goes back with them.
  candidates = [paint("harbour"), paint("marsh")]
  const withChanges = decide("jam/pick", judged(candidates, ["not-chosen", "chosen-with-changes"]).map((item, i) => (i ? { ...item, comment: "Lower horizon" } : item)), "Keep the reeds")
  assert.equal(withChanges.status, 0, withChanges.stderr || withChanges.stdout)
  const refine = JSON.parse(withChanges.stdout)
  assert.deepEqual([refine.outcome, refine.result.verdict], ["revise", "changes"])
  assert.deepEqual(refine.result.chosen, { ...candidates[1], comment: "Lower horizon" })
  assert.equal(refine.result.changes, "Lower horizon\nKeep the reeds")
  assert.deepEqual(refine.result.records.map((r: { decision: string }) => r.decision), ["reject", "revise"])
  assert.deepEqual([concept("harbour").state, concept("marsh").state], ["rejected", "revise"])
  assert.match(concept("marsh").reason, /Keep the reeds[\s\S]*Chose marsh, with changes: Lower horizon/)

  // The next round: one chosen, from an answer that offers only Choose and Not this one.
  candidates = [paint("harbour"), paint("marsh")]
  const chose = decide("jam/pick", judged(candidates, ["chosen", "not-chosen"]).map((item, i) => (i ? item : { ...item, comment: "Warmer sky" })))
  assert.equal(chose.status, 0, chose.stderr || chose.stdout)
  const decided = JSON.parse(chose.stdout)
  assert.equal(decided.outcome, "accepted")
  assert.deepEqual(decided.result.chosen, { ...candidates[0], comment: "Warmer sky" })
  assert.equal(decided.result.changes, null)
  assert.deepEqual(decided.result.items.map((item: { verdict: string }) => item.verdict), ["chosen", "not-chosen"])
  assert.deepEqual(decided.result.records.map((r: { decision: string }) => r.decision), ["accept", "reject"])
  assert.deepEqual([concept("harbour").state, concept("marsh").state], ["accepted", "rejected"])

  // A refinement after the pick is a new current record, reviewed again.
  const refined = paint("harbour")
  assert.equal(concept("harbour").state, "review")
  const approved = decide("jam/catalog", judged([refined], ["approved"]))
  assert.equal(approved.status, 0, approved.stderr || approved.stdout)
  assert.equal(JSON.parse(approved.stdout).outcome, "accepted")
  assert.equal(concept("harbour").state, "accepted")
})

test("a person plays each sound take in the overmaind viewer and their review decides the visit", { timeout: 180_000 }, async () => {
  const recipe = { version: 1, id: "chime", title: "Chime", steps: [{ id: "sound", title: "Chime sound", produces: [{ role: "sound", kind: "audio", min: 1 }], review: "human" }] }
  const root = catalogProject({ files: { "jam/recipes/chime.json": JSON.stringify(recipe) } })
  const executable = join(TOOLKIT, "jam.mjs")
  const env = { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "local-state"), OVERMAIND_STATE_DIR: join(root, "local-state", "runs") }
  const run = (...args: string[]) => {
    const reply = spawnSync(process.execPath, [executable, ...args, "--json"], { cwd: root, encoding: "utf8", env })
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  for (const file of ["overmaind-extension.json", "workflows/perform-and-publish.md"])
    write(root, "tools/jam/" + file, readFileSync(join(TOOLKIT, file)))
  run("recipe", "workflow", "chime")
  run("run", "start", "chime", "bell", "--brief-text", "A soft door chime")
  const first = run("pipeline", "start", "jam/chime", "--input", JSON.stringify({ run: "bell:1" }))
  write(root, "work/.scratch/bell-high.wav", tone({ frequency: 880 }))
  write(root, "work/.scratch/bell-low.wav", tone({ frequency: 440 }))
  run("run", "record", "bell:1", "sound", "--file", "sound=work/.scratch/bell-high.wav", "--file", "sound=work/.scratch/bell-low.wav", "--tool", "fixture", "--note", "Two takes")
  const visit = run("pipeline", "done", first.run, first.visit, "--claim", first.claim)
  assert.equal(visit.inputs.evidence.action, "review")
  const asked = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  // The record is decided once; each take is a view of it.
  assert.deepEqual(asked.items.map((item: { slot: string | null; views: string[] }) => [item.slot, item.views.length]), [[null, 2]])

  const viewer = await openViewer(executable, root, env)
  const drawn = await openReview(viewer, first.run)
  const [take] = drawn.review.items as unknown as { views: { mediaType: string; url: string }[] }[]
  assert.deepEqual(take!.views.map((view) => view.mediaType), ["audio/wav", "audio/wav"])
  assert.equal((await fetch(new URL(take!.views[1]!.url, viewer))).headers.get("content-type"), "audio/wav")
  const answered = await answerReview(viewer, first.run, () => ({ verdict: "changes", comment: "The high take is too shrill" }))
  assert.deepEqual([answered.status, answered.body], [200, { answered: true }])
  const status = run("run", "status", "bell:1").steps.find((s: { step: string }) => s.step === "sound")
  assert.equal(status.state, "revise")
  assert.match(status.reason, /too shrill/)
  const next = run("pipeline", "review-watch", visit.activeRun, visit.visit, "--seconds", "0")
  assert.equal(next.inputs.evidence.action, "work")
})
