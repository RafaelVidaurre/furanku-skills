// Large images on a phone: the viewer fetches a copy about as wide as it draws the picture, tiles
// fetch thumbnails, the next view is fetched ahead, the original arrives only when zoom asks for
// more pixels than the copy holds, and going back to a view shows it at once without fetching again.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Browser } from "playwright"
import { cleanup, makeProject, png, W } from "./helpers.ts"
import { browserOrSkip, newPage, startServer, type TestServer } from "./server.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

let browser: Browser | undefined
let skip: string | undefined
let server: TestServer
let dir: string
let review: Any

const NAMES = ["one", "two", "three"] as const

before(async () => {
  const found = await browserOrSkip()
  if ("skip" in found) { skip = found.skip; return }
  browser = found.browser
  const big = (shade: number) => png(2200, 1100, (x, y) => [(x * 3 + shade) % 256, (y * 5) % 256, shade, 255])
  dir = await makeProject({
    assets: Object.fromEntries(NAMES.map((name, i) => [`art/${name}.png`, big(i * 80)])),
    units: [{ id: "shot", type: "still", name: "Shot", links: NAMES.map((name) => ({ role: "art", asset: `art/${name}.png` })) }],
    extra: { types: { still: { label: "Still", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image"], many: true }] } } }
  })
  server = await startServer(dir)
  const s = await W(server.app)("review.submit", {
    items: [{ target: { kind: "unit", id: "shot" }, views: NAMES.map((name) => ({ part: `art:art/${name}.png`, caption: name })) }]
  })
  review = await server.app.run("review.get", { submission: s.submission.id })
})

after(async () => {
  await browser?.close()
  await server?.close()
  if (dir) cleanup(dir)
})

test("on a phone a large image arrives as a copy, the next view ahead of time, the original only when zoomed, and a previous view at once", async (t) => {
  if (skip) return t.skip(skip)
  const item = review.items[0]
  const view = (name: string) => item.views.find((v: Any) => v.caption === name)
  const leafUrl = (name: string) => item.parts.find((p: Any) => p.id === view(name).part).leaves[0].url as string
  const at = (name: string) => `${server.url}#/reviews/s/${review.id}/${item.id}?view=${view(name).id}`
  const p = await newPage(browser!, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true })
  const fetched: Array<string> = []
  p.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/media/")) fetched.push(u.pathname + u.search) })
  const asked = (name: string) => fetched.filter((u) => u.startsWith(leafUrl(name)))
  const settle = () => p.evaluate(() => (window as Any).catalogViewer.settled(15000))
  try {
    await p.goto(at("one"))
    assert.ok(await settle())
    const state = (await p.evaluate(() => (window as Any).catalogViewer.state())).viewer
    // The viewer measures in the original's pixels, whichever copy it draws.
    assert.deepEqual([state.status, state.natural], ["ready", { width: 2200, height: 1100 }])
    assert.ok(asked("one").includes(`${leafUrl("one")}?w=2048`), asked("one").join(" "))
    assert.ok(!asked("one").includes(leafUrl("one")), "the original is not fetched at fit")
    // Every tile asks for its thumbnail; the next view is fetched ahead.
    for (const name of NAMES) assert.ok(asked(name).includes(`${leafUrl(name)}?w=256`), `${name} thumbnail`)
    for (let i = 0; i < 50 && !asked("two").includes(`${leafUrl("two")}?w=2048`); i++) await p.waitForTimeout(100)
    assert.ok(asked("two").includes(`${leafUrl("two")}?w=2048`), asked("two").join(" "))

    // Zoomed to actual size, the copy has too few pixels: the original replaces it.
    const zoomed = await p.evaluate(() => (window as Any).catalogViewer.control({ zoom: { scale: 1, x: 0, y: 0 } }))
    assert.equal(zoomed.ok, true)
    assert.ok(await settle())
    assert.ok(asked("one").includes(leafUrl("one")), asked("one").join(" "))
    const drawn = await p.evaluate(() => { const img = document.querySelector(".stage .viewer-2d img") as HTMLImageElement; return [img.naturalWidth, img.style.width] })
    assert.deepEqual(drawn, [2200, "2200px"])

    // Forward and back: the previous view shows at once, and nothing is fetched again.
    await p.goto(at("two"))
    assert.ok(await settle())
    const before = fetched.length
    await p.goto(at("one"))
    const status = await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => done((window as Any).catalogViewer.state().viewer?.status))))
    assert.equal(status, "ready")
    assert.ok(await settle())
    assert.deepEqual(fetched.slice(before).filter((u) => u.startsWith(leafUrl("one"))), [])
    assert.deepEqual(p.errors, [])
  } finally {
    await p.close()
  }
})

test("a dropped review read and a transient image gateway error recover without reloading", async (t) => {
  if (skip) return t.skip(skip)
  const p = await newPage(browser!, { viewport: { width: 390, height: 844 } })
  try {
    let reads = 0, pictures = 0
    await p.route("**/api/run/review.get", (route) => ++reads === 1 ? route.abort() : route.continue())
    const first = review.items[0].parts.find((part: Any) => part.id === review.items[0].views[0].part).leaves[0].url
    await p.route((url) => url.pathname + url.search === first + "?w=1024", (route) => ++pictures === 1 ? route.fulfill({ status: 502 }) : route.continue())
    await p.goto(`${server.url}#/reviews/s/${review.id}/${review.items[0].id}`)
    await p.waitForFunction(() => window.catalogViewer.state().viewer?.status === "ready", undefined, { timeout: 8000 })
    assert.equal(reads, 2)
    assert.equal(pictures, 2)
    assert.deepEqual(p.errors, [])
  } finally {
    await p.close()
  }
})
