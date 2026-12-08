// A workflow step whose only output is a short text file reaches the catalog as a proposal: the
// file is named as what the person adopts, so the catalog takes it as a decision and not a note.
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"
import { it } from "node:test"
import { ReviewDesk } from "../../src/jam/runs/ReviewDesk.ts"
import { Runs } from "../../src/jam/runs/Runs.ts"
import { latestRecord } from "../../src/jam/runs/schema.ts"
import { bridge, catalogProject, openCatalog } from "./catalog-support.ts"
import { glb, write } from "./fixtures.ts"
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
