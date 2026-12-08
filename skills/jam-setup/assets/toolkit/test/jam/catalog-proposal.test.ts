// What a workflow step puts in front of a person: a step whose only output is a short text file is
// a proposal named as what the person adopts; a role whose files are named views of one thing (a
// turnaround) is one decision with those files as its views.
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"
import { it } from "node:test"
import { ReviewDesk } from "../../src/jam/runs/ReviewDesk.ts"
import { Runs } from "../../src/jam/runs/Runs.ts"
import { latestRecord } from "../../src/jam/runs/schema.ts"
import { bridge, catalogProject, openCatalog } from "./catalog-support.ts"
import { createHash } from "node:crypto"
import { glb, png, write } from "./fixtures.ts"
import { record, start } from "./flow.ts"

const SPEC = {
  id: "walk-loop",
  purpose: "The hero's default walk.",
  rig: { model: "art/hero/hero.glb", map: "art/hero/hero.map.json" },
  fps: 30,
  length: { min: 1, max: 1.2 },
  loop: false,
  root: { mode: "in-place" },
  ground: { kind: "flat" },
  accept: { footSlide: 0.02, penetration: 0.01, boundaryJump: 0.05 }
}

it("a workflow step that records one text file submits it as a named proposal", async () => {
  const root = catalogProject()
  await start(root, "animation", "walk")
  write(root, "art/hero/hero.glb", await glb({ triangles: 200 }))
  write(root, "art/hero/hero.map.json", JSON.stringify({ label: "hero", landmarks: { pelvis: "hips" } }))
  write(root, "work/.scratch/walk/clip.json", JSON.stringify(SPEC))
  await record(root, "walk", "define", { files: ["spec=work/.scratch/walk/clip.json"], tool: "editor" })
  const asked = await bridge(root, Effect.gen(function*() {
    const opened = yield* (yield* Runs).open("walk")
    // The desk reads only that the run belongs to a workflow; its policy is not consulted here.
    const workflow = { path: "workflows/animation.md", revision: "fixture", policy: opened.recipe } as unknown as NonNullable<typeof opened.ref.run.workflow>
    const run = { ...opened.ref.run, workflow }
    const step = opened.recipe.steps.find((candidate) => candidate.id === "define")!
    return yield* (yield* ReviewDesk).submit({ ...opened, ref: { ...opened.ref, run } }, step, latestRecord(run, "define")!)
  }))
  const [item] = (await openCatalog(root).run("review.get", { submission: asked.submission })).items
  assert.equal(item.target, null)
  assert.match(item.text, /walk-loop/, "the file's text is what the person reads")
  assert.deepEqual(item.parts.map((part: { id: string; reviewable: boolean }) => [part.id, part.reviewable]), [["item:file-1", true]])
})

it("a workflow step's named views of one thing are one decision, each file a view of it", async () => {
  const root = catalogProject()
  await start(root, "animation", "walk")
  write(root, "art/hero/hero.glb", await glb({ triangles: 200 }))
  write(root, "art/hero/hero.map.json", JSON.stringify({ label: "hero", landmarks: { pelvis: "hips" } }))
  write(root, "work/.scratch/walk/clip.json", JSON.stringify(SPEC))
  await record(root, "walk", "define", { files: ["spec=work/.scratch/walk/clip.json"], tool: "editor" })
  const keys = ["front", "side", "back"] as const
  const files = keys.map((key, index) => {
    const bytes = png(8, 8, [index * 40, 10, 10])
    const path = `work/.scratch/walk/${key}.png`
    write(root, path, bytes)
    return { role: "view", key, path, sha256: createHash("sha256").update(bytes).digest("hex") }
  })
  write(root, "work/.scratch/walk/candidate.png", png(8, 8, [1, 200, 1]))
  const candidate = { role: "concept", path: "work/.scratch/walk/candidate.png", sha256: createHash("sha256").update(png(8, 8, [1, 200, 1])).digest("hex") }
  const asked = await bridge(root, Effect.gen(function*() {
    const opened = yield* (yield* Runs).open("walk")
    const workflow = { path: "workflows/turnaround.md", revision: "fixture", policy: opened.recipe } as unknown as NonNullable<typeof opened.ref.run.workflow>
    const run = { ...opened.ref.run, workflow }
    const defined = opened.recipe.steps.find((candidate) => candidate.id === "define")!
    const step = { ...defined, title: "Turnaround", produces: [{ role: "view", kind: "image", keys: [...keys] }, { role: "concept", kind: "image", min: 1 }] } as unknown as typeof defined
    const shot = { ...latestRecord(run, "define")!, files: [...files, candidate] } as unknown as NonNullable<ReturnType<typeof latestRecord>>
    return yield* (yield* ReviewDesk).submit({ ...opened, ref: { ...opened.ref, run } }, step, shot)
  }))
  const [item] = (await openCatalog(root).run("review.get", { submission: asked.submission })).items
  const decided = item.parts.filter((part: { reviewable: boolean }) => part.reviewable).map((part: { id: string; label: string }) => [part.id, part.label])
  assert.deepEqual(decided, [["item:role-view", "View"], ["item:file-4", "Concept · candidate"]], "the three views are one decision; a file of another role keeps its own")
  assert.deepEqual(item.parts.filter((part: { id: string }) => part.id.startsWith("capture:")).map((part: { shows: string }) => part.shows), ["item:role-view", "item:role-view", "item:role-view", "item:file-4"])
})
