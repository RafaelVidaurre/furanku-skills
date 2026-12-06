import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { glb, jamProject, png, readJson, TOOLKIT, write } from "./fixtures.ts"

const manifest = "tools/jam/overmaind-extension.json"
function project() {
  const root = jamProject({ git: true })
  write(root, manifest, readFileSync(join(TOOLKIT, "overmaind-extension.json")))
  function call(args: string[], success = true) {
    const reply = spawnSync(process.execPath, [join(TOOLKIT, "jam.mjs"), ...args, "--json"], { cwd: root, encoding: "utf8",
      env: { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", OVERMAIND_STATE_DIR: join(root, "workflow-state") } })
    if (!success) {
      assert.notEqual(reply.status, 0)
      return reply.stderr || reply.stdout
    }
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  return { root, call }
}

test("preparing a Jam workflow preserves other extension settings and enables Jam once", () => {
  const { root, call } = project()
  const original = { version: 1, enabled: ["tools/other.json"], exportRoots: ["reports"], toolOrigins: ["https://reviews.example"] }
  write(root, ".overmaind/extensions.json", JSON.stringify(original))
  call(["recipe", "workflow", "image"])
  call(["recipe", "workflow", "image"])
  assert.deepEqual(readJson(root, ".overmaind/extensions.json"), { ...original, enabled: [...original.enabled, manifest], exportRoots: ["reports", "work/.scratch/.workflow-exports"] })
})

test("publishing exact image revisions is idempotent and refuses substituted bytes", () => {
  const { root, call } = project()
  call(["recipe", "workflow", "image"])
  call(["run", "start", "image", "sample", "--brief-text", "A concept"])
  const file = "work/.scratch/test.png"
  write(root, file, png(16, 16))
  const record = () => call(["run", "record", "sample:1", "concept", "--file", file, "--tool", "fixture", "--note", "Candidate image"]).records[0].record
  const publish = (recordId: string) => ["run", "publish", "sample:1", "concept", "--record", recordId]
  const first = record()
  const staged = call(publish(first))
  assert.equal(staged.record, "sample:1/concept/" + first)
  assert.equal(staged.artifacts, 1)
  assert.ok(staged.receipt)
  assert.deepEqual(call(publish(first)), staged)
  call(["run", "review", "sample:1", "concept", "--revise", "--reason", "Change the colour"])
  write(root, file, png(16, 16, [40, 100, 160]))
  assert.match(call(publish(first), false), /changed since record/)
  const second = call(publish(record()))
  assert.notEqual(second.receipt, staged.receipt)
  assert.deepEqual(readdirSync(join(root, "work/.scratch/.workflow-exports")), [])
})

test("stages a recorded GLB with its explicitly labeled still and excludes private evidence", async () => {
  const { root, call } = project()
  write(root, "jam/recipes/model-test.json", JSON.stringify({ version: 1, id: "model-test", title: "Test model",
    steps: [{ id: "mesh", title: "Generate mesh", produces: [{ role: "model", kind: "model" }], review: "none" }] }))
  call(["recipe", "workflow", "model-test"])
  call(["run", "start", "model-test", "sample", "--brief-text", "Small mesh"])
  const model = "work/.scratch/mesh.glb"
  write(root, model, await glb({ triangles: 2 }))
  write(root, "work/.scratch/preview.png", png(16, 16))
  write(root, "work/.scratch/private.png", png(16, 16))
  const { records } = call(["run", "record", "sample:1", "mesh", "--file", "model=" + model,
    "--evidence", "preview=work/.scratch/preview.png", "--evidence", "reference=work/.scratch/private.png", "--tool", "fixture", "--note", "Mesh"])
  const publication = call(["run", "publish", "sample:1", "mesh", "--record", records[0].record])
  assert.equal(publication.artifacts, 2)
  assert.ok(publication.receipt)
})
