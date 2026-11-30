import assert from "node:assert/strict"
import test from "node:test"
import { definePlugin } from "../../src/catalog/plugin.ts"
import { cleanup, makeProject, png, TYPES, write } from "./helpers.ts"
import { browserOrSkip, newPage, screenshots, startServer, type TestServer } from "./server.ts"

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const { shot } = screenshots(import.meta.url)

test("Content and Assets search separately and a related asset remains reachable from its content", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  let server: TestServer | undefined
  let dir: string | undefined
  try {
    dir = await makeProject({
      assets: { "art/chest.png": png() },
      extra: {
        assets: [{ id: "art/chest.png", path: "art/chest.png" }],
        types: {
          ...TYPES,
          lore: { ...TYPES.lore, fields: [...TYPES.lore.fields, { key: "internal", label: "Internal", derived: true }] },
          resource: { label: "Build output", scope: "material", roles: [], fields: [] }
        }
      },
      units: [
        { id: "design", type: "lore", name: "Chest design", category: "Furniture", attrs: { text: "Storage", internal: "private/path" } },
        { id: "build", type: "resource", name: "Chest build", category: "Furniture/Exports", attrs: {} }
      ],
      collections: [{ id: "batch", name: "Export batch", members: [{ unit: "build" }] }]
    })
    write(dir, "catalog.config.json", { version: 3, plugins: ["manifest", "build-links"] })
    const links = definePlugin({
      name: "build-links",
      relations: [{ name: "build", label: "Produced", inverseLabel: "Produced from", from: (unit) => unit.id === "design" ? ["build"] : [] }]
    })
    server = await startServer(dir, { plugins: { "build-links": links } })
    const app = server.app
    const main = await app.run("unit.search", { library: "content", q: "chest" })
    const material = await app.run("unit.search", { library: "assets", q: "chest" })
    assert.deepEqual(main.ids, ["design"])
    assert.deepEqual(material.ids, ["build"])
    assert.equal(main.units[0].attrsPreview.some((a: Any) => a.label === "Internal"), false)
    assert.equal(main.all, 1)
    assert.equal(material.facets.cat.values.find((v: Any) => v.value === "Furniture").count, 1)
    assert.equal((await app.run("unit.search", { library: "assets", scope: "main" })).total, 0)
    assert.equal((await app.run("collection.search", { q: "chest" })).total, 1)
    assert.equal((await app.run("collection.search", { q: "chest", memberLibrary: "content" })).total, 0)
    const page = await newPage(browser)
    await page.goto(server.url + "#/main")
    await page.getByRole("listitem").filter({ hasText: "Chest design" }).waitFor()
    await page.getByRole("combobox", { name: "Search content" }).fill("chest")
    const options = page.getByRole("option")
    await options.filter({ hasText: "Chest design" }).waitFor()
    assert.equal(await options.count(), 1)
    await shot(page, "content-chest")
    await options.filter({ hasText: "Chest design" }).click()
    const related = page.getByRole("region", { name: "Related" }).getByRole("link", { name: "Chest build" })
    await related.click()
    await page.locator("h1").filter({ hasText: "Chest build" }).waitFor()
    assert.match(page.url(), /#\/material\/u\//)
    assert.equal(await page.locator(".primary-nav a[aria-current=page]").innerText(), "Assets")
    assert.equal(await page.locator(".list-pane").count(), 0)
    assert.equal(await page.getByRole("button", { name: "Review", exact: true }).count(), 0)
    await shot(page, "material-unit-detail")
    await page.getByRole("link", { name: "Back to list" }).click()
    await page.getByRole("listitem").filter({ hasText: "Chest build" }).waitFor()
    await page.getByRole("combobox", { name: "Search assets" }).fill("chest")
    await options.filter({ hasText: "Chest build" }).waitFor()
    await options.filter({ hasText: "chest.png" }).waitFor()
    assert.equal(await options.count(), 2)
    await shot(page, "assets-chest")
    await options.filter({ hasText: "chest.png" }).click()
    assert.match(page.url(), /#\/assets\/a\//)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(server.url + "#/main")
    await page.getByRole("listitem").filter({ hasText: "Chest design" }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await shot(page, "main-list-narrow")
    assert.deepEqual(page.errors, [])
  } finally {
    await browser.close()
    await server?.close()
    if (dir) cleanup(dir)
  }
})
