// Inspecting images on a phone: two fingers zoom around their midpoint and the picture never jumps
// when a finger lands or lifts; a double tap switches between the fit and actual size; a single
// image opens full screen. Comparisons zoom too, and open in the mode the reviewer last chose in
// this browser, whatever the sizes of the pair.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Browser } from "playwright"
import { cleanup, makeProject, png, W } from "./helpers.ts"
import { browserOrSkip, newPage, startServer, type TestPage, type TestServer } from "./server.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Point = readonly [number, number]

let browser: Browser | undefined
let skip: string | undefined
let server: TestServer
let dir: string
let review: Any

before(async () => {
  const found = await browserOrSkip()
  if ("skip" in found) { skip = found.skip; return }
  browser = found.browser
  const stripes = (w: number, h: number) => png(w, h, (x, y) => [(x * 7) % 256, (y * 5) % 256, 120, 255])
  dir = await makeProject({
    assets: { "art/hud.png": stripes(400, 200), "art/hud-old.png": png(400, 200, [30, 30, 30, 255]), "art/hud-wide.png": png(420, 210, [90, 20, 20, 255]) },
    units: [{ id: "hud", type: "still", name: "HUD", links: [{ role: "art", asset: "art/hud.png" }] }],
    extra: { types: { still: { label: "Still", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image"] }] } } }
  })
  server = await startServer(dir)
  const s = await W(server.app)("review.submit", {
    items: [{
      target: { kind: "unit", id: "hud" },
      views: [
        { part: "art", caption: "Alone" },
        { part: "art", caption: "Same size", before: { path: "art/hud-old.png" } },
        { part: "art", caption: "Other size", before: { path: "art/hud-wide.png" } }
      ]
    }]
  })
  review = await server.app.run("review.get", { submission: s.submission.id })
})

after(async () => {
  await browser?.close()
  await server?.close()
  if (dir) cleanup(dir)
})

const at = (caption: string) => {
  const item = review.items[0]
  const view = item.views.find((v: Any) => v.caption === caption)
  return `${server.url}#/reviews/s/${review.id}/${item.id}?view=${view.id}`
}
const phone = () => newPage(browser!, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
const settle = (p: TestPage) => p.evaluate(() => (window as Any).catalogViewer.settled(15000))
const zoomOf = async (p: TestPage) => (await p.evaluate(() => (window as Any).catalogViewer.state().viewer)).zoom
const mode = (p: TestPage) => p.getAttribute('.stage [aria-label="Comparison mode"] [aria-checked="true"]', "aria-label")

/** Fingers on the screen, through the browser's own touch input. */
const fingers = async (p: TestPage) => {
  const cdp = await p.context().newCDPSession(p)
  const send = (type: string, points: ReadonlyArray<Point>) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  return {
    /** Two fingers from `from` to `to`, in steps. */
    pinch: async (from: readonly [Point, Point], to: readonly [Point, Point], steps = 8) => {
      await send("touchStart", from)
      for (let i = 1; i <= steps; i++) {
        const f = (k: 0 | 1): Point => [from[k][0] + ((to[k][0] - from[k][0]) * i) / steps, from[k][1] + ((to[k][1] - from[k][1]) * i) / steps]
        await send("touchMove", [f(0), f(1)])
      }
      await p.waitForTimeout(150)
    },
    /** The first finger stays where it is while the second lifts. */
    lift: async (stay: Point) => { await send("touchMove", [stay]); await p.waitForTimeout(150) },
    end: async () => { await send("touchEnd", []); await p.waitForTimeout(150) },
    tap: async ([x, y]: Point) => { await send("touchStart", [[x, y]]); await send("touchEnd", []); await p.waitForTimeout(60) },
    close: () => cdp.detach()
  }
}

test("on a phone two fingers zoom an image around their midpoint, a lifted finger never moves it, a double tap fits or shows actual size, and it opens full screen", async (t) => {
  if (skip) return t.skip(skip)
  const p = await phone()
  await p.goto(at("Alone"))
  await settle(p)
  const box = (await p.locator(".stage .viewer-2d").boundingBox())!
  const fit = await zoomOf(p)
  const mid: Point = [box.x + box.width / 2, box.y + box.height / 2]
  const local = (point: Point) => [point[0] - box.x, point[1] - box.y]
  const pictureAt = (z: Any, point: Point) => [(local(point)[0] - z.x) / z.scale, (local(point)[1] - z.y) / z.scale]

  const touch = await fingers(p)
  await touch.pinch([[mid[0] - 40, mid[1]], [mid[0] + 40, mid[1]]], [[mid[0] - 120, mid[1]], [mid[0] + 120, mid[1]]])
  const pinched = await zoomOf(p)
  assert.ok(Math.abs(pinched.scale / fit.scale - 3) < 0.05, `the zoom follows the fingers' spread (${fit.scale} → ${pinched.scale})`)
  const [was, now] = [pictureAt(fit, mid), pictureAt(pinched, mid)]
  assert.ok(Math.hypot(was[0]! - now[0]!, was[1]! - now[1]!) < 1.5, "the picture under the fingers' midpoint stays under it")
  await touch.lift([mid[0] - 120, mid[1]])
  assert.deepEqual(await zoomOf(p), pinched, "lifting a finger does not move the picture")
  await touch.end()
  assert.deepEqual(await zoomOf(p), pinched)

  await touch.tap(mid)
  await touch.tap(mid)
  assert.deepEqual(await zoomOf(p), fit, "a double tap returns to the fit")
  await p.waitForTimeout(400)
  await touch.tap(mid)
  await touch.tap(mid)
  assert.equal((await zoomOf(p)).scale, 1, "a double tap at the fit shows actual size")
  await touch.close()

  await p.getByRole("button", { name: "Full screen" }).click()
  await p.waitForSelector(".stage-full")
  await p.getByRole("button", { name: "Exit full screen" }).click()
  assert.equal(await p.locator(".stage-full").count(), 0)
  assert.deepEqual(p.errors, [])
  await p.close()
})

test("a comparison opens in the mode last chosen in this browser, whatever the sizes of its pair, and after a reload", async (t) => {
  if (skip) return t.skip(skip)
  const p = await newPage(browser!, { viewport: { width: 1280, height: 860 } })
  await p.goto(at("Other size"))
  await settle(p)
  assert.equal(await mode(p), "Side by side", "with nothing chosen, a pair of different sizes opens side by side")
  await p.getByRole("radio", { name: "Toggle" }).click()
  await p.goto(at("Same size"))
  await settle(p)
  assert.equal(await mode(p), "Toggle", "another pair opens in the chosen mode")
  await p.getByRole("radio", { name: "Divider" }).click()
  await p.goto(at("Other size"))
  await settle(p)
  assert.equal(await mode(p), "Divider", "a pair of different sizes opens in it too")
  await p.reload()
  await settle(p)
  assert.equal(await mode(p), "Divider", "and so does the next visit")
  assert.deepEqual(p.errors, [])
  await p.close()
})

test("on a phone two fingers zoom a toggle and a divider, a tap still flips or places, and Fit returns to the whole picture", async (t) => {
  if (skip) return t.skip(skip)
  const p = await phone()
  await p.goto(at("Same size"))
  await settle(p)
  await p.getByRole("radio", { name: "Toggle" }).click()
  const frame = p.locator(".stage .frame")
  const box = (await frame.boundingBox())!
  const mid: Point = [box.x + box.width / 2, box.y + box.height / 2]
  const scaleOf = async () => Number(/scale\(([\d.]+)\)/.exec((await p.locator(".stage .frame .zoom-layer").getAttribute("style")) ?? "")?.[1] ?? 1)

  const touch = await fingers(p)
  await touch.pinch([[mid[0] - 30, mid[1]], [mid[0] + 30, mid[1]]], [[mid[0] - 90, mid[1]], [mid[0] + 90, mid[1]]])
  await touch.end()
  assert.ok(Math.abs(await scaleOf() - 3) < 0.05, "two fingers zoom the toggle")
  const shown = await p.getAttribute(".stage .frame img", "alt")
  await p.waitForTimeout(400)
  await touch.tap(mid)
  assert.notEqual(await p.getAttribute(".stage .frame img", "alt"), shown, "a tap flips it")
  assert.ok(Math.abs(await scaleOf() - 3) < 0.05, "and the other side shows the same detail")
  await p.locator(".stage .frame").getByRole("button", { name: "Fit" }).click()
  assert.equal(await scaleOf(), 1)

  await p.getByRole("radio", { name: "Divider" }).click()
  const slider = (await p.locator(".stage .slider").boundingBox())!
  const centre: Point = [slider.x + slider.width / 2, slider.y + slider.height / 2]
  await touch.pinch([[centre[0] - 30, centre[1]], [centre[0] + 30, centre[1]]], [[centre[0] - 60, centre[1]], [centre[0] + 60, centre[1]]])
  await touch.end()
  assert.equal(await p.getAttribute(".slider-handle", "aria-valuenow"), "50", "two fingers zoom without moving the divider")
  const layers = await p.locator(".stage .slider .zoom-layer").evaluateAll((els) => els.map((e) => e.getAttribute("style")))
  assert.equal(layers.length, 2)
  assert.ok(layers.every((s) => s === layers[0] && /scale\(2/.test(s ?? "")), "both sides zoom together")
  await p.waitForTimeout(400)
  await touch.tap([slider.x + slider.width * 0.25, centre[1]])
  assert.ok(Math.abs(Number(await p.getAttribute(".slider-handle", "aria-valuenow")) - 25) <= 2, "a tap still places the divider")
  await touch.close()
  assert.deepEqual(p.errors, [])
  await p.close()
})
