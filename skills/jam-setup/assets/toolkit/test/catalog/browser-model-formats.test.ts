// The page's 3D viewer opens every model format the catalog recognises, with the textures the
// model reads from beside it, and says which files it needs that are not there.
import assert from "node:assert/strict"
import { after, before, describe, it } from "node:test"
import { cleanup, makeProject, png } from "./helpers.ts"
import { ASCII_FBX, BINARY_FBX, gltfFiles, MTL, OBJ, PLY, STL_ASCII, stlBinary } from "./model-fixtures.ts"
import { browserOrSkip, newPage, screenshots, startServer, type TestServer } from "./server.ts"

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const { shot } = screenshots(import.meta.url)
let dir: string
let server: TestServer
let found: Awaited<ReturnType<typeof browserOrSkip>>

before(async () => {
  found = await browserOrSkip()
  if ("skip" in found) return
  const texture = png(4, 4, [200, 40, 40, 255])
  const gltf = await gltfFiles(texture)
  const assets: Record<string, Uint8Array | string> = {
    ...Object.fromEntries(Object.entries(gltf).map(([name, bytes]) => [`art/ship/${name}`, bytes])),
    "art/raft/raft.obj": OBJ,
    "art/raft/mats/ship.mtl": MTL,
    "art/raft/tex/hull.png": texture,
    "art/tri.stl": STL_ASCII,
    "art/tri-binary.stl": stlBinary(),
    "art/scan.ply": PLY,
    "art/fbx/tri.fbx": ASCII_FBX,
    "art/tex/hull.png": texture,
    "art/crate.fbx": BINARY_FBX
  }
  const model = (id: string, asset: string) => ({ id: `armor/${id}`, type: "armor", name: id, attrs: {}, links: [{ role: "model", asset }] })
  dir = await makeProject({
    assets,
    units: [model("ship", "art/ship/ship.gltf"), model("raft", "art/raft/raft.obj"), model("tri", "art/tri.stl"), model("tri-binary", "art/tri-binary.stl"), model("scan", "art/scan.ply"), model("fbx", "art/fbx/tri.fbx")]
  })
  server = await startServer(dir)
})
after(async () => {
  if ("browser" in (found ?? {})) await (found as { browser: Any }).browser.close()
  await server?.close()
  if (dir) cleanup(dir)
})

/** What the stage's viewer reports on a unit's page, and its note line. */
const viewer = async (id: string, picture: string): Promise<{ st: Any; note: string }> => {
  const page = await newPage((found as { browser: Any }).browser, { viewport: { width: 1280, height: 860 } })
  await page.goto(`${server.url}#/main/u/${encodeURIComponent(id)}`)
  await page.evaluate(() => (window as Any).catalogViewer.settled(15000))
  const st = (await page.evaluate(() => (window as Any).catalogViewer.state())).viewer
  const note = (await page.locator(".stage .viewer-note").allInnerTexts()).join(" ")
  await shot(page, picture)
  await page.close()
  assert.deepEqual(page.errors, [], id)
  return { st, note }
}

describe("model formats in the viewer", () => {
  it("a glTF with its buffer and texture in other files is drawn textured", async (t) => {
    if ("skip" in found) return t.skip(found.skip)
    const { st } = await viewer("armor/ship", "model-gltf-files")
    assert.equal(st.status, "ready")
    assert.equal(st.kind, "model")
    assert.equal(st.textures.length, 1)
    assert.equal(st.textures[0].width, 4)
  })

  it("an OBJ is drawn with its material library's textures, and names the one that is not there", async (t) => {
    if ("skip" in found) return t.skip(found.skip)
    const { st, note } = await viewer("armor/raft", "model-obj-mtl")
    assert.equal(st.status, "ready")
    assert.equal(st.meshes.length, 1)
    assert.equal(st.textures.length, 1)
    assert.match(note, /Not found beside the model: mats\/bump\.png/)
  })

  it("STL (text and binary), PLY and a text FBX with a texture found beside it open in the viewer", async (t) => {
    if ("skip" in found) return t.skip(found.skip)
    for (const id of ["armor/tri", "armor/tri-binary", "armor/scan"]) {
      const { st } = await viewer(id, `model-${id.split("/")[1]}`)
      assert.equal(st.status, "ready", id)
      assert.equal(st.meshes.length, 1, id)
    }
    const { st, note } = await viewer("armor/fbx", "model-fbx")
    assert.equal(st.status, "ready")
    // The FBX names its texture by a Windows path: it is found where that path points from the model.
    assert.equal(note, "")
  })
})

it("a failed 3D module offers a reload that restores the same model", async (t) => {
  if ("skip" in found) return t.skip(found.skip)
  const page = await newPage(found.browser)
  try {
    await page.route("**/model-viewer.js", (route) => route.abort(), { times: 1 })
    await page.goto(`${server.url}#/main/u/armor%2Fship`)
    await page.getByRole("button", { name: "Reload", exact: true }).click({ timeout: 6000 })
    await page.waitForFunction(() => window.catalogViewer?.state().viewer?.status === "ready")
    assert.equal(await page.evaluate(() => window.catalogViewer.state().viewer.kind), "model")
  } finally {
    await page.close()
  }
})
