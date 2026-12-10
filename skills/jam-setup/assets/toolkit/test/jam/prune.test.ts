import assert from "node:assert/strict"
import { existsSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { pruneRuns } from "../../src/jam/runs/prune.ts"
import { jam, jamProject, png, write } from "./fixtures.ts"
import { AGENT_MODE, record, start, stateOf } from "./flow.ts"
import { startRun } from "../../src/jam/runs/start.ts"

const DIR = "work/.scratch/barrel/1"
const old = (root: string, path: string): void => {
  const then = new Date(Date.now() - 48 * 3_600_000)
  utimesSync(join(root, path), then, then)
}

describe("pruning run folders", () => {
  it("deletes only what no record names, keeps recent work, and takes superseded files only when asked", async () => {
    const root = jamProject({ config: AGENT_MODE })
    await start(root, "asset", "barrel", { budget: "prop" })
    write(root, `${DIR}/concept-1.png`, png(16, 16))
    await record(root, "barrel", "concept", { files: [`${DIR}/concept-1.png`] })
    write(root, `${DIR}/concept-2.png`, png(16, 16, [10, 200, 10]))
    await record(root, "barrel", "concept", { files: [`${DIR}/concept-2.png`] })
    // Working files no record names: decoded frames from a review, and one made a moment ago.
    write(root, `${DIR}/review/frames/0001.png`, png(8, 8))
    write(root, `${DIR}/review/flow.npy`, Buffer.alloc(4096))
    write(root, `${DIR}/take-in-progress.png`, png(8, 8))
    for (const path of ["concept-1.png", "concept-2.png", "review/frames/0001.png", "review/flow.npy", "brief.md", "run.json"]) old(root, `${DIR}/${path}`)

    const preview = await jam(root, pruneRuns({ runs: [], idleHours: 24, history: false, apply: false }))
    assert.deepEqual(preview.attempts.map((attempt) => [attempt.run, attempt.files.map((file) => [file.path, file.why]), attempt.recent]), [
      ["barrel:1", [[`${DIR}/review/flow.npy`, "loose"], [`${DIR}/review/frames/0001.png`, "loose"]], 1]
    ])
    assert.equal(preview.bytes, 4096 + preview.attempts[0]!.files[1]!.size)
    assert.ok(existsSync(join(root, `${DIR}/review/flow.npy`)), "a preview deletes nothing")

    const pruned = await jam(root, pruneRuns({ runs: ["barrel"], idleHours: 24, history: false, apply: true }))
    assert.equal(pruned.files, 2)
    assert.ok(!existsSync(join(root, `${DIR}/review`)), "the folders it emptied go too")
    for (const kept of ["concept-1.png", "concept-2.png", "take-in-progress.png", "brief.md", "run.json"]) assert.ok(existsSync(join(root, `${DIR}/${kept}`)), kept)

    const before = await stateOf(root, "barrel", "concept")
    const history = await jam(root, pruneRuns({ runs: ["barrel:1"], idleHours: 0, history: true, apply: true }))
    assert.deepEqual(history.attempts[0]!.files.map((file) => [file.path, file.why]), [
      [`${DIR}/concept-1.png`, "history"],
      [`${DIR}/take-in-progress.png`, "loose"]
    ])
    assert.ok(existsSync(join(root, `${DIR}/concept-2.png`)), "the current record keeps its file")
    assert.equal(await stateOf(root, "barrel", "concept"), before, "the step's state comes from its current record, which is whole")
    assert.notEqual(before, "stale")
  })

  it("leaves a run being written alone", async () => {
    const root = jamProject({ config: AGENT_MODE })
    await start(root, "asset", "barrel", { budget: "prop" })
    write(root, `${DIR}/loose.png`, png(8, 8))
    write(root, `${DIR}/run.json.lock`, JSON.stringify({ pid: process.pid, host: "here", at: new Date().toISOString() }))
    const locked = await jam(root, pruneRuns({ runs: ["barrel"], idleHours: 0, history: false, apply: true }))
    assert.equal(locked.files, 0)
    assert.match(locked.skipped[0]!.reason, /locked by a command writing it/)
    assert.ok(existsSync(join(root, `${DIR}/loose.png`)))
  })

  it("prunes on its own after a record and when a new attempt starts, keeping the last day's work", async () => {
    const root = jamProject({ config: AGENT_MODE })
    await start(root, "asset", "barrel", { budget: "prop" })
    write(root, `${DIR}/frames/0001.png`, png(8, 8))
    write(root, `${DIR}/fresh.png`, png(8, 8))
    old(root, `${DIR}/frames/0001.png`)
    write(root, `${DIR}/concept.png`, png(16, 16))
    const recorded = await record(root, "barrel", "concept", { files: [`${DIR}/concept.png`] })
    assert.equal(recorded.pruned?.files, 1)
    assert.ok(!existsSync(join(root, `${DIR}/frames`)), "a day-old file no record names goes")
    assert.ok(existsSync(join(root, `${DIR}/fresh.png`)) && existsSync(join(root, `${DIR}/concept.png`)))

    old(root, `${DIR}/fresh.png`)
    const second = await jam(root, startRun({ recipe: "asset", id: "barrel", briefText: "Again", human: [], budget: "prop" }))
    assert.equal(second.n, 2)
    assert.match(second.notes.join("\n"), /cleared 1 file\(s\).*from earlier attempts/)
    assert.ok(!existsSync(join(root, `${DIR}/fresh.png`)))
    assert.ok(existsSync(join(root, `${DIR}/concept.png`)), "the earlier attempt keeps what its records name")
  })
})
