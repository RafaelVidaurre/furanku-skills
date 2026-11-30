// review.submit says what a submission leaves on the table: a before/after drawn into one picture,
// a unit's model left out, renders of one model from several angles, clips no view plays. Advice
// never refuses a submission.
import assert from "node:assert/strict"
import { test } from "node:test"
import { cleanup, open, png, standardProject, W, write } from "./helpers.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

test("review.submit advises on stitched before/afters, left-out models, angle renders and unplayed clips", async () => {
  const dir = await standardProject()
  write(dir, "art/shots/helm-both.png", png(8, 4))
  write(dir, "art/shots/helm-front.png", png(4, 4))
  write(dir, "art/shots/helm-side.png", png(4, 4))
  try {
    const app = await open(dir)
    const run = W(app)
    const pictured = await run("review.submit", {
      title: "Helm pass",
      items: [{
        target: { kind: "unit", id: "armor/helm" },
        parts: ["icon"],
        captures: [
          { label: "Helm before and after", file: "art/shots/helm-both.png" },
          { label: "Front view", file: "art/shots/helm-front.png" },
          { label: "Side view", file: "art/shots/helm-side.png" }
        ]
      }]
    })
    const advice = pictured.advice as Array<string>
    assert.ok(advice.some((line) => line.includes('"Helm before and after" is one picture showing a before and an after')), advice.join("\n"))
    assert.ok(advice.some((line) => line.includes("the unit has a model (Model) that the submission does not show")), advice.join("\n"))
    assert.ok(advice.some((line) => line.includes("several pictures from different angles")), advice.join("\n"))

    const modelled = await run("review.submit", { title: "Helm model", items: [{ target: { kind: "unit", id: "armor/helm" }, parts: ["model"] }] })
    assert.ok((modelled.advice as Array<string>).some((line) => /has 1 animation clip \(Idle\) and no view plays one/.test(line)), JSON.stringify(modelled.advice))

    const played = await run("review.submit", { title: "Helm idle", items: [{ target: { kind: "unit", id: "armor/helm" }, parts: ["model"], views: [{ part: "model", caption: "Idle", state: { animation: { clip: "Idle", time: 0, playing: true } } }] }] })
    assert.equal(played.advice, undefined, "a submission that uses the viewer needs no advice")
    assert.equal((await app.run("review.get", { submission: pictured.submission.id })).id, pictured.submission.id, "advice never refuses")
  } finally {
    cleanup(dir)
  }
})
