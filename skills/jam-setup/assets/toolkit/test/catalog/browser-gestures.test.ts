// Trackpad gestures in the viewers: a two-finger slide (a wheel event) pans and leaves the zoom
// alone; a pinch (a wheel event with ctrlKey) or Ctrl with the wheel zooms. Linked 3D viewers move
// together around their own models.
import assert from "node:assert/strict"
import { test } from "node:test"
import { cleanup, glb, human, makeProject, open, png, W } from "./helpers.ts"
import { browserOrSkip, startServer } from "./server.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

test("a two-finger slide pans an image and a sprite sheet; a pinch zooms", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const dir = await makeProject({
    assets: { "art/map.png": png(64, 48), "art/walk.png": png(64, 16) },
    extra: {
      types: {
        still: { label: "Still", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image"] }] },
        anim: { label: "Anim", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image"] }] }
      }
    },
    units: [
      { id: "still/map", type: "still", name: "Map", links: [{ role: "art", asset: "art/map.png" }] },
      { id: "anim/walk", type: "anim", name: "Walk", links: [{ role: "art", asset: "art/walk.png", sheet: { fps: 8, grid: { columns: 4 } } }] }
    ]
  })
  const s = await startServer(dir)
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    const state = () => page.evaluate(() => (window as Any).catalogViewer.state().viewer)
    const settle = () => page.evaluate(() => (window as Any).catalogViewer.settled(15000))

    await page.goto(`${s.url}#/main/u/still%2Fmap`)
    await settle()
    const viewer = page.locator(".viewer-2d").first()
    const box = (await viewer.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const before = (await state()).zoom
    await page.mouse.wheel(40, 30)
    await page.waitForTimeout(150)
    const slid = (await state()).zoom
    assert.equal(slid.scale, before.scale, "a slide does not zoom")
    assert.deepEqual([slid.x, slid.y], [before.x - 40, before.y - 30], "it moves the picture by the slide")
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -50)
    await page.keyboard.up("Control")
    await page.waitForTimeout(150)
    assert.ok((await state()).zoom.scale > slid.scale, "a pinch (wheel with ctrlKey) zooms in")

    await page.goto(`${s.url}#/main/u/anim%2Fwalk`)
    await settle()
    const sprite = page.locator(".viewer-sprite")
    const sb = (await sprite.boundingBox())!
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 3)
    const zoom0 = (await state()).zoom.scale
    await page.mouse.wheel(25, -15)
    await page.waitForTimeout(150)
    const after = await state()
    assert.deepEqual([after.zoom.scale, after.sprite.pan], [zoom0, { x: -25, y: 15 }])
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -50)
    await page.keyboard.up("Control")
    await page.waitForTimeout(150)
    assert.ok((await state()).zoom.scale > zoom0)
    await page.getByRole("button", { name: "Fit" }).click()
    assert.deepEqual((await state()).sprite.pan, { x: 0, y: 0 }, "fit brings it back to the centre")
    await page.close()
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})

test("in linked 3D viewers of models of different sizes, each frames its own model, and a slide, pinch or drag moves both alike", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const dir = await makeProject({ assets: { "art/small.glb": await glb({ size: 1 }), "art/big.glb": await glb({ size: 10 }) } })
  const { submission } = await W(await open(dir), human)("review.submit", {
    items: [{ title: "Sign", decide: [{ id: "keep", label: "Keep" }], captures: [{ label: "Small against big", before: "art/small.glb", after: "art/big.glb" }] }]
  })
  const item = (await (await open(dir)).run("review.get", { submission: submission.id })).items[0]
  const s = await startServer(dir)
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
    await page.goto(`${s.url}#/reviews/s/${submission.id}/${item.id}`)
    await page.evaluate(() => (window as Any).catalogViewer.settled(15000))
    await page.waitForTimeout(300)
    type Cam = { position: number[]; target: number[] }
    const cams = async (): Promise<[Cam, Cam]> => {
      const all = await page.evaluate(() => (window as Any).catalogViewer.viewers().filter((v: Any) => v.kind === "model" && v.camera))
      assert.equal(all.length, 2)
      return [all[0].camera, all[1].camera]
    }
    const dist = (c: Cam) => Math.hypot(...c.position.map((x, i) => x - c.target[i]!))
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= Math.max(1e-3, Math.abs(b) * 0.02), `${what}: ${a} vs ${b}`)
    let [small, big] = await cams()
    // Each framed around its own model: the big one's camera is ten times as far.
    near(dist(big) / dist(small), 10, "framed alike")

    const viewers = page.locator(".viewer-3d")
    const left = (await viewers.nth(0).boundingBox())!
    await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2)
    // A slide pans both: the distance stays, the targets move, the big one ten times as far.
    await page.mouse.wheel(30, 20)
    await page.waitForTimeout(150)
    const [small2, big2] = await cams()
    near(dist(small2), dist(small), "a slide does not zoom")
    const moved = (a: Cam, b: Cam) => Math.hypot(...a.target.map((x, i) => x - b.target[i]!))
    assert.ok(moved(small2, small) > 0, "the slid viewer pans")
    near(moved(big2, big) / moved(small2, small), 10, "the linked viewer pans alike")
    // A pinch on the other viewer zooms both by the same factor.
    const right = (await viewers.nth(1).boundingBox())!
    await page.mouse.move(right.x + right.width / 2, right.y + right.height / 2)
    await page.keyboard.down("Control")
    await page.mouse.wheel(0, -40)
    await page.keyboard.up("Control")
    await page.waitForTimeout(150)
    ;[small, big] = await cams()
    assert.ok(dist(big) < dist(big2), "a pinch zooms in")
    near(dist(small) / dist(small2), dist(big) / dist(big2), "both zoom alike")
    // Dragging orbits the dragged viewer, and the other follows.
    await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2)
    await page.mouse.down()
    await page.mouse.move(left.x + left.width / 2 + 120, left.y + left.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(150)
    const [small3, big3] = await cams()
    assert.notDeepEqual(small3.position, small.position, "the dragged viewer orbits")
    near(dist(big3) / dist(small3), dist(big) / dist(small), "the other keeps the same framing")
    await page.close()
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})
