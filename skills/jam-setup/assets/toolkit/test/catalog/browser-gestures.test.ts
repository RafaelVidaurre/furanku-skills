// Trackpad gestures in the 2D viewers: a two-finger slide (a wheel event) pans and leaves the zoom
// alone; a pinch (a wheel event with ctrlKey) or Ctrl with the wheel zooms.
import assert from "node:assert/strict"
import { test } from "node:test"
import { cleanup, makeProject, png } from "./helpers.ts"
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
