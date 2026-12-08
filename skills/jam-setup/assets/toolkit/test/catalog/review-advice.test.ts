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

test("review.submit warns, never refuses, when a submission looks like one thing split into several decisions", async () => {
  const dir = await standardProject()
  write(dir, "shots/gate.png", png(4, 4, [1, 1, 1, 255]))
  write(dir, "shots/band.png", png(4, 4, [2, 2, 2, 255]))
  write(dir, "shots/today.png", png(4, 4, [3, 3, 3, 255]))
  try {
    const app = await open(dir)
    const run = W(app)
    // One change, one item per place, no ask: every item silently becomes an approval.
    const split = await run("review.submit", {
      title: "Border land",
      items: [
        { title: "At the gate", captures: [{ label: "Gate", before: "shots/today.png", after: "shots/gate.png" }] },
        { title: "In the band", captures: [{ label: "Band", before: "shots/today.png", after: "shots/band.png" }] },
        { title: "Gate again", captures: [{ label: "Gate", file: "shots/gate.png" }] },
        { target: { kind: "unit", id: "armor/helm" }, parts: ["icon"] },
        { target: { kind: "unit", id: "armor/helm" }, parts: ["icon"], title: "Helm again" }
      ]
    })
    const advice = split.advice as Array<string>
    const says = (pattern: RegExp) => assert.ok(advice.some((line) => pattern.test(line)), `${pattern}\n${advice.join("\n")}`)
    says(/"Iron Helm", "Helm again" all show armor\/helm, so the person decides it 2 times/)
    says(/"At the gate", "Gate again" show the same file/)
    says(/"At the gate", "In the band", "Gate again" name no decision/)
    says(/Several items and no ask/)
    assert.ok(!advice.some((line) => /"In the band".*same file/.test(line)), "a shared before side is a baseline, not the same thing")
    assert.equal((await app.run("review.get", { submission: split.submission.id })).items.length, 5, "the submission is recorded as given")

    // Separate decisions, each named, with the question asked: nothing to say.
    const named = await run("review.submit", {
      title: "Two props",
      ask: "Keep each prop's new metal?",
      items: [
        { title: "Candelabrum", decide: [{ id: "metal", label: "Candelabrum metal" }], captures: [{ label: "Lit", file: "shots/gate.png" }] },
        { title: "Sconce", decide: [{ id: "metal", label: "Sconce metal" }], captures: [{ label: "Lit", file: "shots/band.png" }] }
      ]
    })
    assert.equal(named.advice, undefined, JSON.stringify(named.advice))
  } finally {
    cleanup(dir)
  }
})
