// One change shown in several places is one decision: the review page groups its views under their
// headings with thumbnails, says the views are not decided, and names what is.
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { test } from "node:test"
import { cleanup, git, png, standardProject, W, write } from "./helpers.ts"
import { browserOrSkip, startServer } from "./server.ts"

const OUT = "test-output/browser/browser-view-groups"

test("an item's views are grouped under headings with thumbnails and a note, and only the item is decided", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const dir = await standardProject()
  for (const [name, colour] of [["gate-today", [40, 40, 40]], ["gate-new", [200, 160, 90]], ["gate-far", [180, 140, 80]], ["coast", [60, 120, 200]]] as const) write(dir, `shots/${name}.png`, png(64, 40, [...colour, 255]))
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "shots")
  const s = await startServer(dir)
  mkdirSync(OUT, { recursive: true })
  try {
    const { submission } = await W(s.app)("review.submit", {
      title: "Border land",
      ask: "Land the border as walkable map?",
      items: [{
        title: "Border land walkable",
        captures: [
          { label: "Gate, near", before: "shots/gate-today.png", after: "shots/gate-new.png", group: "At the gate" },
          { label: "Gate, far", file: "shots/gate-far.png", group: "At the gate" },
          { label: "Coast", file: "shots/coast.png", group: "West coast" }
        ],
        groups: [{ title: "At the gate", text: "Where you stood: the brown band is walkable." }]
      }]
    })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors: Array<string> = []
    page.on("pageerror", (error) => errors.push(error.message))
    await page.goto(`${s.url}#/reviews/s/${submission.id}`)
    await page.locator(".view-gallery").waitFor()
    assert.match(await page.locator(".decide-count").innerText(), /^To decide \(1\)/)
    assert.match(await page.locator(".rows .row .row-sub").first().innerText(), / · 3 views$/)
    assert.equal(await page.locator(".gallery-h").innerText(), "3 views in 2 groups · shown to help you judge, not decided")
    assert.deepEqual(await page.locator(".view-group-h").allTextContents(), ["At the gate", "West coast"])
    assert.deepEqual(await page.locator(".view-tile .view-tile-l").allInnerTexts(), ["Gate, near", "Gate, far", "Coast"])
    // Every view here is an image (or the after side of one), so each tile shows its picture.
    assert.equal(await page.locator(".view-tile img.view-thumb").count(), 3)
    await page.locator(".view-tile img.view-thumb").first().evaluate((image: HTMLImageElement) => image.decode())
    // The note of the group the shown view belongs to.
    assert.match(await page.locator(".group-note").innerText(), /At the gate\s*Where you stood: the brown band is walkable\./)
    // One decision, named; the views are not parts to decide.
    assert.equal(await page.locator(".you-decide").innerText(), "You decide Border land walkable")
    assert.deepEqual(await page.locator(".comp-row .part-select").allInnerTexts(), ["Border land walkable"])
    await page.screenshot({ path: `${OUT}/grouped-1440.png` })
    // Arrows step through the views in the order the gallery shows them; a group without a note shows none.
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("ArrowRight")
    await page.locator(".view-tile.on .view-tile-l", { hasText: "Coast" }).waitFor()
    assert.equal(await page.locator(".group-note").count(), 0)
    await page.setViewportSize({ width: 390, height: 844 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    assert.ok(overflow <= 0, `the page is ${overflow}px wider than the screen`)
    await page.screenshot({ path: `${OUT}/grouped-390.png`, fullPage: true })
    await page.close()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})
