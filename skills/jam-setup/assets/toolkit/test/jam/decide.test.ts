import assert from "node:assert/strict"
import { test } from "node:test"
import { outcomeFor, overall, parseRecordKey } from "../../src/jam/runs/decide.ts"

test("a review's verdicts name one of the step's outcomes", () => {
  assert.equal(outcomeFor(["done"], "rejected"), "done")
  assert.equal(outcomeFor(["accepted", "revise"], "approved"), "accepted")
  assert.equal(outcomeFor(["accepted", "revise"], "changes"), "revise")
  assert.equal(outcomeFor(["accepted", "revise", "rejected"], "rejected"), "rejected")
  assert.equal(outcomeFor(["ship", "hold"], "approved"), undefined)
  assert.equal(overall([{ verdict: "approved" }, { verdict: "approved" }]), "approved")
  assert.equal(overall([{ verdict: "rejected" }, { verdict: "rejected" }]), "rejected")
  assert.equal(overall([{ verdict: "approved" }, { verdict: "rejected" }]), "changes")
})

test("a published record key names the Jam attempt, step and record", () => {
  assert.deepEqual(parseRecordKey("lantern:2/texture/r7/visuals-v1"), { run: "lantern:2", step: "texture", record: "r7" })
  assert.deepEqual(parseRecordKey("lantern:1/concept/r1"), { run: "lantern:1", step: "concept", record: "r1" })
  assert.equal(parseRecordKey("concept/ember-cage/19"), null)
  assert.equal(parseRecordKey("lantern/concept/r1"), null)
})
