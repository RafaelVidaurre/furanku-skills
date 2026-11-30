// 3D models in every format the page's viewer reads, and the files they need beside them: found,
// served, frozen with review evidence, and part of the model's digest.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { modelClips, modelFormat, modelReferences } from "../../src/catalog/plugins/models.ts"
import { cleanup, glb, human, makeProject, open, png, tmp, W, write } from "./helpers.ts"
import { ASCII_FBX, BINARY_FBX, gltfFiles, MTL, OBJ, PLY, STL_ASCII, stlBinary } from "./model-fixtures.ts"

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

const head = (bytes: Uint8Array | string) => {
  const buffer = typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes)
  return [buffer.subarray(0, 512), buffer.length] as const
}

// ---------- recognising formats

test("a model is recognised by its bytes in every format the viewer reads, and other text is not a model", async () => {
  const texture = png(2, 2, [200, 0, 0, 255])
  const gltf = await gltfFiles(texture)
  assert.equal(modelFormat(...head(await glb())), "glb")
  assert.equal(modelFormat(...head(gltf["ship.gltf"]!)), "gltf")
  assert.equal(modelFormat(...head(ASCII_FBX)), "fbx")
  assert.equal(modelFormat(...head(BINARY_FBX)), "fbx")
  assert.equal(modelFormat(...head(OBJ)), "obj")
  assert.equal(modelFormat(...head(STL_ASCII)), "stl")
  assert.equal(modelFormat(...head(stlBinary())), "stl")
  assert.equal(modelFormat(...head(PLY)), "ply")
  // An STL header of the wrong size is not one; neither are a material library, notes or other JSON.
  assert.equal(modelFormat(...head(Buffer.concat([stlBinary(), Buffer.alloc(1)]))), null)
  assert.equal(modelFormat(...head(MTL)), null)
  assert.equal(modelFormat(...head("Some notes about the hull.\nv2 is better.\n")), null)
  assert.equal(modelFormat(...head(JSON.stringify({ asset: { id: 3 }, version: "2.0" }))), null)
  assert.equal(modelFormat(...head(texture)), null)
})

test("a model's references are read from glTF, OBJ material libraries and text and binary FBX; embedded textures are not references", async () => {
  const dir = tmp()
  const files = await gltfFiles(png(2, 2, [200, 0, 0, 255]))
  for (const [name, bytes] of Object.entries(files)) write(dir, name, bytes)
  write(dir, "ship.obj", OBJ)
  write(dir, "mats/ship.mtl", MTL)
  write(dir, "ship.fbx", ASCII_FBX)
  write(dir, "walk.fbx", BINARY_FBX)
  write(dir, "tri.stl", STL_ASCII)
  assert.deepEqual(await modelReferences(join(dir, "ship.gltf")), [{ name: "ship.bin", paths: ["ship.bin"] }, { name: "tex/hull%20paint.png", paths: ["tex/hull paint.png"] }])
  assert.deepEqual(await modelReferences(join(dir, "ship.obj")), [
    { name: "mats/ship.mtl", paths: ["mats/ship.mtl"] },
    { name: "mats/../tex/hull.png", paths: ["mats/../tex/hull.png", "mats/hull.png"] },
    { name: "mats/bump.png", paths: ["mats/bump.png"] }
  ])
  // The viewer asks for a Windows path's last part: the place it names comes first, then beside the model.
  assert.deepEqual(await modelReferences(join(dir, "ship.fbx")), [{ name: "hull.png", paths: ["../tex/hull.png", "hull.png"] }])
  assert.deepEqual(await modelReferences(join(dir, "walk.fbx")), [{ name: "textures/hull.png", paths: ["textures/hull.png", "hull.png"] }])
  assert.deepEqual(await modelReferences(join(dir, "tri.stl")), [])
  // Clips: a take that animates something is a clip; an empty default take is not.
  assert.deepEqual(await modelClips(join(dir, "ship.fbx")), ["Spin"])
  assert.deepEqual(await modelClips(join(dir, "walk.fbx")), ["Walk"])
  assert.deepEqual(await modelClips(join(dir, "ship.gltf")), [])
  assert.deepEqual(await modelClips(join(dir, "tri.stl")), [])
  cleanup(dir)
})

// ---------- in the catalog

const project = async (): Promise<{ dir: string; texture: Uint8Array }> => {
  const texture = png(2, 2, [200, 0, 0, 255])
  const files = await gltfFiles(texture)
  const dir = await makeProject({
    assets: {
      ...Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`art/ship/${name}`, bytes])),
      "art/raft/raft.obj": OBJ,
      "art/raft/mats/ship.mtl": MTL,
      "art/raft/tex/hull.png": texture,
      "art/tri.stl": stlBinary(),
      "art/scan.ply": PLY,
      "art/crate.fbx": BINARY_FBX
    },
    units: [
      { id: "armor/ship", type: "armor", name: "Ship", attrs: {}, links: [{ role: "model", asset: "art/ship/ship.gltf" }] },
      { id: "armor/raft", type: "armor", name: "Raft", attrs: {}, links: [{ role: "model", asset: "art/raft/raft.obj" }] },
      { id: "armor/tri", type: "armor", name: "Tri", attrs: {}, links: [{ role: "model", asset: "art/tri.stl" }] },
      { id: "armor/scan", type: "armor", name: "Scan", attrs: {}, links: [{ role: "model", asset: "art/scan.ply" }] },
      { id: "armor/crate", type: "armor", name: "Crate", attrs: {}, links: [{ role: "model", asset: "art/crate.fbx" }] }
    ]
  })
  return { dir, texture }
}

const modelOf = async (app: Awaited<ReturnType<typeof open>>, id: string): Promise<Any> => (await app.run("unit.get", { id })).links[0].asset

test("every model format is shown with the files it needs; one not found is named and the model is still shown", async () => {
  const { dir, texture } = await project()
  const app = await open(dir)
  const ship = await modelOf(app, "armor/ship")
  assert.equal(ship.state, "ok")
  assert.equal(ship.mime, "model/gltf+json")
  assert.deepEqual(Object.keys(ship.files), ["ship.bin", "tex/hull%20paint.png"])
  assert.equal(ship.missing, undefined)
  // The page reads a companion by the name the model asks for, at the model's own version.
  const served = await app.assetFile("art/ship/ship.gltf", "tex/hull%20paint.png")
  assert.equal(served.mime, "image/png")
  assert.equal(served.version, ship.version)
  assert.ok(ship.files["tex/hull%20paint.png"].startsWith(`/media/asset/${encodeURIComponent("art/ship/ship.gltf")}?v=${ship.version}&file=`))
  await assert.rejects(app.assetFile("art/ship/ship.gltf", "../../catalog.config.json"), (error: Any) => error.code === "not_found")

  const raft = await modelOf(app, "armor/raft")
  assert.equal(raft.mime, "model/obj")
  assert.deepEqual(Object.keys(raft.files), ["mats/ship.mtl", "mats/../tex/hull.png"])
  assert.deepEqual(raft.missing, ["mats/bump.png"])
  for (const [id, mime] of [["armor/tri", "model/stl"], ["armor/scan", "model/x-ply"], ["armor/crate", "model/x-fbx"]] as const) {
    const asset = await modelOf(app, id)
    assert.equal(asset.state, "ok", id)
    assert.equal(asset.mime, mime)
  }
  // The FBX's texture is not in the project: it is named, and the model is shown.
  assert.deepEqual((await modelOf(app, "armor/crate")).missing, ["textures/hull.png"])

  // A missing texture that appears is found without the model changing, and changes its version.
  write(dir, "art/raft/mats/bump.png", texture)
  const found = await modelOf(await open(dir), "armor/raft")
  assert.equal(found.missing, undefined)
  assert.notEqual(found.version, raft.version)
  cleanup(dir)
})

test("a model's companions are frozen with its review: a changed texture marks the review changed and the frozen texture stays readable", async () => {
  const { dir, texture } = await project()
  const run = W(await open(dir), human)
  const { submission } = await run("review.submit", { items: [{ target: { kind: "unit", id: "armor/ship" } }] })
  let app = await open(dir)
  const review = await app.run("review.get", { submission: submission.id })
  const item = review.items[0]
  const part = item.parts.find((candidate: Any) => candidate.id.startsWith("model"))
  const leaf = part.leaves[0]
  assert.equal(leaf.status, "ok")
  assert.deepEqual(Object.keys(leaf.files), ["ship.bin", "tex/hull%20paint.png"])
  await run("review.decide", { submission: submission.id, item: item.id, whole: "approved" })
  const reviewed = async () => (await (await open(dir)).run("unit.get", { id: "armor/ship" })).review.parts.find((candidate: Any) => candidate.id === part.id)
  assert.equal((await reviewed()).changed, false)

  // The texture changes; the model file does not.
  write(dir, "art/ship/tex/hull paint.png", png(2, 2, [0, 0, 200, 255]))
  assert.equal((await reviewed()).changed, true)
  app = await open(dir)
  const frozen = await app.evidenceMedia(submission.id, item.id, part.id, "", "tex/hull%20paint.png")
  assert.deepEqual(Buffer.from(frozen.bytes), Buffer.from(texture))
  assert.equal(frozen.mime, "image/png")
  await assert.rejects(app.evidenceMedia(submission.id, item.id, part.id, "", "nothing.png"), (error: Any) => error.code === "not_found")

  // Restoring the texture restores the reviewed content.
  write(dir, "art/ship/tex/hull paint.png", texture)
  assert.equal((await reviewed()).changed, false)
  cleanup(dir)
})

test("a capture of a model file freezes the files beside it, from the checkout or from a commit", async () => {
  const { dir } = await project()
  // The after side differs from the committed before side.
  writeFileSync(join(dir, "art/ship/ship.gltf"), readFileSync(join(dir, "art/ship/ship.gltf"), "utf8").replace("{", '{"extras":{"v":2},'))
  const run = W(await open(dir), human)
  const { submission } = await run("review.submit", {
    items: [{
      title: "Raft",
      decide: [{ id: "design", label: "Design" }],
      captures: [{ label: "Raft now", file: "art/raft/raft.obj" }, { label: "Ship then and now", before: { revision: "HEAD", path: "art/ship/ship.gltf" }, after: "art/ship/ship.gltf" }]
    }]
  })
  const review = await (await open(dir)).run("review.get", { submission: submission.id })
  const parts = review.items[0].parts
  const raft = parts.find((part: Any) => part.label === "Raft now").leaves[0]
  assert.deepEqual(Object.keys(raft.files), ["mats/ship.mtl", "mats/../tex/hull.png"])
  const pair = parts.find((part: Any) => part.label === "Ship then and now").leaves
  assert.deepEqual(pair.map((leaf: Any) => Object.keys(leaf.files ?? {})), [["ship.bin", "tex/hull%20paint.png"], ["ship.bin", "tex/hull%20paint.png"]])
  assert.ok(pair.every((leaf: Any) => leaf.status === "ok"))
  cleanup(dir)
})
