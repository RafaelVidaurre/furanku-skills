import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { Document, NodeIO } from "@gltf-transform/core"
import { embeddedTextureMaps } from "../../src/jam/runs/stageVisuals.ts"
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

test("joint records publish distinct topology, UV and texture results, including maps only present in the GLB", async () => {
  const { root, call } = project()
  const stages = ["topology", "uv", "texture", "unwrap-detail"]
  write(root, "jam/recipes/model-stages.json", JSON.stringify({ version: 1, id: "model-stages", title: "Model stages",
    steps: stages.map((id, i) => ({ id, title: id, ...(id === "unwrap-detail" ? { skill: "jam-3d-uv" } : {}), produces: [{ role: "model", kind: "model" }], review: "none", needs: i ? [stages[i - 1]] : [] })) }))
  call(["recipe", "workflow", "model-stages"])
  call(["run", "start", "model-stages", "sample", "--brief-text", "A textured mesh"])
  const model = "work/.scratch/mesh.glb"
  write(root, model, await glb({ triangles: 2, texture: 16 }))
  const labels = ["wire", "layout", "uv-checker", "lit", "unlit", "source", "preview"]
  const evidence = labels.flatMap((label, i) => {
    const path = "work/.scratch/" + label + ".png"
    write(root, path, png(16, 16, [40 + i, 50, 60]))
    return ["--evidence", label + "=" + path]
  })
  const { records } = call(["run", "record", "sample:1", ...stages, "--file", "model=" + model, ...evidence, "--tool", "fixture", "--note", "One modeled asset"])
  const expected: Record<string, string[]> = { topology: ["Wireframe"], uv: ["UV layout", "UV checker"], texture: ["Base color", "Lit surface", "Unlit surface"] }
  for (const { step, record } of records) {
    const args = ["run", "publish", "sample:1", step, "--record", record]
    const published = call(args)
    assert.equal(published.record, "sample:1/" + step + "/" + record + "/visuals-v1")
    const state = join(root, "workflow-state")
    const db = new DatabaseSync(join(state, readdirSync(state)[0]!, "runs.sqlite"), { readOnly: true })
    try {
      const row = db.prepare("SELECT body FROM publications WHERE receipt = ?").get(published.receipt)!
      const body = JSON.parse(String(row.body))
      const gallery = step === "unwrap-detail" ? "uv" : step
      assert.equal(body.type, "jam/" + gallery)
      assert.deepEqual(body.artifacts.map((a: { label: string }) => a.label), expected[gallery])
      assert.equal(body.artifacts[0].role, "primary")
      assert.ok(body.artifacts.every((a: { mediaType: string }) => a.mediaType === "image/png"))
    } finally { db.close() }
    assert.deepEqual(call(args), published)
  }

  write(root, model, await glb({ triangles: 4, texture: 16 }))
  assert.match(call(["run", "publish", "sample:1", "texture", "--record", records[2].record], false), /changed since record/)
})

test("recorded clips publish as motion that the viewer plays", () => {
  const { root, call } = project()
  write(root, "jam/recipes/motion-test.json", JSON.stringify({ version: 1, id: "motion-test", title: "Motion",
    steps: [{ id: "motion", title: "Motion", produces: [{ role: "clip", kind: "video", min: 1 }], review: "human" }] }))
  call(["recipe", "workflow", "motion-test"])
  call(["run", "start", "motion-test", "sample", "--brief-text", "Grass sways"])
  const clip = Buffer.alloc(64)
  clip.writeUInt32BE(24, 0)
  clip.write("ftypisom", 4)
  write(root, "work/.scratch/whole.mp4", clip)
  write(root, "work/.scratch/close.mp4", Buffer.concat([clip, Buffer.from([1])]))
  const { records } = call(["run", "record", "sample:1", "motion", "--file", "clip:whole=work/.scratch/whole.mp4",
    "--file", "clip:close=work/.scratch/close.mp4", "--tool", "fixture", "--note", "Two clips"])
  const published = call(["run", "publish", "sample:1", "motion", "--record", records[0].record])
  assert.equal(published.artifacts, 2)
  const state = join(root, "workflow-state")
  const db = new DatabaseSync(join(state, readdirSync(state)[0]!, "runs.sqlite"), { readOnly: true })
  try {
    const body = JSON.parse(String(db.prepare("SELECT body FROM publications WHERE receipt = ?").get(published.receipt)!.body))
    assert.equal(body.type, "jam/motion")
    assert.deepEqual(body.artifacts.map((a: { mediaType: string }) => a.mediaType), ["video/mp4", "video/mp4"])
  } finally { db.close() }
})

test("embedded maps preserve material channels, image names and bytes without duplicating packed maps", async () => {
  const d = new Document()
  d.createBuffer()
  const color = png(12, 12, [210, 150, 88])
  const packed = png(12, 12, [255, 190, 130])
  const albedo = d.createTexture("Brass").setImage(color).setMimeType("image/png")
  const orm = d.createTexture("Image_0").setImage(packed).setMimeType("image/png")
  d.createMaterial().setOcclusionTexture(orm).setMetallicRoughnessTexture(orm).setBaseColorTexture(albedo)
  const maps = await embeddedTextureMaps(await new NodeIO().writeBinary(d))
  assert.deepEqual(maps.map(m => m.label), ["Base color · Brass", "Metallic / roughness + Occlusion"])
  assert.deepEqual(maps.map(m => Buffer.from(m.bytes)), [color, packed])
})
