// The review viewer across reviews: Left and Right step views wherever focus is (except where a
// control uses them), Wide and the image comparison mode are remembered in the browser, and full
// screen steps through views with its own Previous and Next below the view.
import assert from "node:assert/strict"
import { test } from "node:test"
import { cleanup, makeProject, png, W } from "./helpers.ts"
import { browserOrSkip, newPage, screenshots, startServer, type TestPage } from "./server.ts"

const { shot } = screenshots(import.meta.url)
const shade = (n: number) => [40 * n, 90, 160, 255]

const state = (p: TestPage) => p.evaluate(() => ({
  view: document.querySelector(".strip [aria-selected=true]")?.textContent ?? null,
  mode: document.querySelector('[aria-label="Comparison mode"] [aria-checked="true"]')?.getAttribute("aria-label") ?? null,
  wide: document.querySelector(".wide-toggle")?.getAttribute("aria-pressed") ?? null,
  full: !!document.querySelector(".stage-full")
}))
const settled = (p: TestPage) => p.evaluate(() => window.catalogViewer.settled(15000))
const press = async (p: TestPage, key: string) => { await p.keyboard.press(key); await settled(p) }
const box = async (p: TestPage, selector: string) => (await p.locator(selector).first().boundingBox())!

test("review viewer: arrows step views from viewer controls; Wide and comparison mode persist across reviews and reloads; full screen steps views", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const dir = await makeProject({ assets: {
    ...Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => [[`shots/${n}a.png`, png(96, 64, shade(n))], [`shots/${n}b.png`, png(96, 64, shade(n + 1))]])),
    "shots/tall.png": png(64, 96, shade(6))
  } })
  const server = await startServer(dir)
  try {
    const pair = (n: number, label: string) => ({ label, before: `shots/${n}a.png`, after: `shots/${n}b.png`, labels: ["Now", "New"] })
    const submit = W(server.app)
    const first = await submit("review.submit", { title: "Far view", brief: "What the reviewer reads below the viewer.", items: [{ title: "Far view", captures: [pair(1, "Level 1"), pair(2, "Level 40"), pair(3, "Level 88")] }] })
    const second = await submit("review.submit", { title: "Near view", items: [
      { title: "Near view", captures: [pair(4, "Level 1"), pair(5, "Level 40")] },
      { title: "Odd sizes", captures: [{ label: "Tall", before: "shots/1a.png", after: "shots/tall.png", labels: ["Now", "New"] }] }
    ] })
    const url = (s: typeof first) => `${server.url}#/reviews/s/${s.submission.id}/${s.submission.items[0].id}`
    const p = await newPage(found.browser, { viewport: { width: 1440, height: 900 } })
    p.setDefaultTimeout(8000)
    await p.goto(url(first))
    await settled(p)
    assert.deepEqual(await state(p), { view: "Level 1", mode: "Divider", wide: "false", full: false })

    // Focus on a comparison mode button, an evidence viewer or a view tab: arrows step views.
    await p.getByRole("radio", { name: "Toggle" }).click()
    await press(p, "ArrowRight")
    assert.deepEqual(await state(p), { view: "Level 40", mode: "Toggle", wide: "false", full: false }, "the chosen mode carries to the next view")
    await p.getByRole("radio", { name: "Side by side" }).click()
    await p.locator(".viewer-2d").first().click()
    await press(p, "ArrowRight")
    assert.equal((await state(p)).view, "Level 88", "an image viewer with focus does not keep the arrows")
    await press(p, "ArrowRight")
    assert.equal((await state(p)).view, "Level 88", "the last view stays, as the disabled Next view button does")
    await p.getByRole("tab", { name: "Level 40" }).click()
    await press(p, "ArrowLeft")
    assert.deepEqual(await state(p), { view: "Level 1", mode: "Side by side", wide: "false", full: false })

    // Controls that use arrows keep them: the divider, and text being edited.
    await p.getByRole("radio", { name: "Divider" }).click()
    const handle = p.locator(".slider-handle")
    await handle.focus()
    await press(p, "ArrowRight")
    assert.equal(await handle.getAttribute("aria-valuenow"), "55")
    await p.getByRole("textbox", { name: "Comment", exact: true }).focus()
    await press(p, "ArrowRight")
    assert.equal((await state(p)).view, "Level 1")

    // Wide: the stage spans the page; the description and decision column sit below it side by side.
    const wideButton = p.getByRole("button", { name: "Wide view" })
    await wideButton.click()
    await p.getByRole("radio", { name: "Toggle" }).click()
    const checkWide = async () => {
      const [body, stage, rest, side] = await Promise.all([
        box(p, ".d-body"), box(p, ".stage"), box(p, ".d-rest"), box(p, ".d-side")
      ])
      assert.ok(stage.width > body.width - 4, "the stage spans the page")
      assert.ok(side.y >= stage.y + stage.height, "the decision column sits below the stage")
      assert.ok(rest.y >= stage.y + stage.height && side.x >= rest.x + rest.width, "beside the description")
    }
    await checkWide()
    await shot(p, "wide")

    // Another review and a reload open in Wide and Toggle.
    await p.goto(url(second))
    await settled(p)
    assert.deepEqual(await state(p), { view: "Level 1", mode: "Toggle", wide: "true", full: false })
    await checkWide()
    await p.reload()
    await settled(p)
    assert.deepEqual(await state(p), { view: "Level 1", mode: "Toggle", wide: "true", full: false })

    // A pair of different sizes cannot open in the remembered mode; it opens side by side and leaves
    // the remembered choice alone.
    await p.getByRole("button", { name: "Next item" }).click()
    await settled(p)
    assert.equal((await state(p)).mode, "Side by side")
    await p.getByRole("button", { name: "Previous item" }).click()
    await settled(p)
    assert.equal((await state(p)).mode, "Toggle")

    // Full screen: Previous and Next below the view step through the same views and stay open.
    await p.getByRole("button", { name: "Full screen" }).click()
    await p.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Close full screen")
    const view = await box(p, ".stage-full .stage-view")
    const next = p.locator(".stage-full .full-nav").getByRole("button", { name: "Next view" })
    const previous = p.locator(".stage-full .full-nav").getByRole("button", { name: "Previous view" })
    assert.ok((await next.boundingBox())!.y >= view.y + view.height - 1, "the buttons sit below the view")
    assert.equal(await previous.isDisabled(), true)
    await shot(p, "full-screen")
    await next.click()
    await settled(p)
    assert.deepEqual(await state(p), { view: "Level 40", mode: "Toggle", wide: "true", full: true })
    assert.equal(await next.isDisabled(), true, "the last view ends the steps")
    await previous.click()
    await press(p, "ArrowRight")
    assert.deepEqual(await state(p), { view: "Level 40", mode: "Toggle", wide: "true", full: true }, "arrows step in full screen too")
    await press(p, "Escape")
    assert.equal((await state(p)).full, false)

    // Stored values that are not choices read as the defaults.
    await p.evaluate(() => { localStorage.setItem("catalog-pref:image-compare-mode", "sideways"); localStorage.setItem("catalog-pref:review-wide", "yes") })
    await p.reload()
    await settled(p)
    assert.deepEqual(await state(p), { view: "Level 40", mode: "Divider", wide: "false", full: false })

    // A narrow screen keeps one column in Wide.
    await p.evaluate(() => localStorage.setItem("catalog-pref:review-wide", "1"))
    await p.setViewportSize({ width: 390, height: 800 })
    await p.reload()
    await settled(p)
    const [stage, rest, side] = await Promise.all([box(p, ".stage"), box(p, ".d-rest"), box(p, ".d-side")])
    assert.ok(rest.y >= stage.y + stage.height && side.y >= rest.y + rest.height - 1, "stage, description and decision stack")
    assert.equal(await wideButton.isVisible(), false)
    await shot(p, "wide-390")
    assert.deepEqual(p.errors, [])
  } finally {
    await found.browser.close()
    await server.close()
    cleanup(dir)
  }
})
