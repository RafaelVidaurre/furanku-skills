// A unit's page leads with what designers read (stats in a grid, then text) and keeps how the unit
// is stored (technical and derived fields, undeclared attributes, its source files) collapsed.
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { test } from "node:test"
import { cleanup, makeProject } from "./helpers.ts"
import { browserOrSkip, startServer } from "./server.ts"

const OUT = "test-output/browser/browser-unit-fields"

test("gameplay fields come first; technical ones wait under Technical details", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const dir = await makeProject({
    extra: {
      types: {
        enemy: {
          label: "Enemy",
          fields: [
            { key: "health", label: "Health", kind: "number", group: "Stats" },
            { key: "speed", label: "Speed", kind: "number", unit: "m/s", group: "Stats" },
            { key: "lore", label: "Description" },
            { key: "scene", label: "Gameplay scene", technical: true },
            { key: "class", label: "Class", technical: true }
          ],
          roles: []
        }
      }
    },
    units: [{ id: "enemy/goblin", type: "enemy", name: "Goblin", attrs: { health: 40, speed: 3.5, lore: "A small, quick thief who strikes from the shadows and runs before anyone can answer.", scene: "game/enemies/goblin/goblin.tscn", class: "EnemySpec", uid: "uid://abc" } }]
  })
  const s = await startServer(dir)
  mkdirSync(OUT, { recursive: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    await page.goto(`${s.url}#/main/u/enemy%2Fgoblin`)
    await page.locator(".content-properties").waitFor()
    const main = page.locator(".content-properties")
    assert.deepEqual(await main.locator(".attrs.stats dt").allInnerTexts().then((all) => all.map((x) => x.toLowerCase())), ["health", "speed"])
    assert.deepEqual(await main.locator(".attrs.prose dt").allInnerTexts().then((all) => all.map((x) => x.toLowerCase())), ["description"])
    assert.equal(await main.getByText("goblin.tscn").count(), 0, "no path among the gameplay fields")
    const technical = page.locator("details.disclosure", { hasText: "Technical details" })
    assert.equal(await technical.getAttribute("open"), null, "collapsed by default")
    await technical.locator("summary").click()
    assert.deepEqual(await technical.locator(".tech dt").allInnerTexts(), ["Gameplay scene", "Class", "uid"])
    await page.screenshot({ path: `${OUT}/unit.png` })
    await page.close()
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})
