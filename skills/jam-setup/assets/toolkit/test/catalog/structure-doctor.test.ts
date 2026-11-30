// `doctor` keeps the page's layout honest: the top bar is a few broad sections whose types the
// sidebar lists, and every card of one type shows the same kind of picture.
import assert from "node:assert/strict"
import { test } from "node:test"
import { definePlugin } from "../../src/catalog/plugin.ts"
import { cleanup, makeProject, open, png, write } from "./helpers.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const art = { key: "art", label: "Art", mediaKinds: ["image"] }

test("doctor: sections used as a list of types, and cards of one type drawn differently", async () => {
  const dir = await makeProject({
    assets: { "art/a.png": png(4, 4), "art/b.png": png(8, 4), "art/c.png": png(4, 4) },
    extra: {
      types: {
        enemy: { label: "Enemy", plural: "Enemies", scope: "enemies", thumb: "art", fields: [], roles: [art] },
        trap: { label: "Trap", scope: "traps", fields: [], roles: [] },
        prop: { label: "Prop", scope: "dressing", fields: [], roles: [] },
        item: { label: "Item", scope: "loot", fields: [], roles: [] },
        drop: { label: "Drop", scope: "loot", fields: [], roles: [] }
      }
    },
    units: [
      { id: "enemy/a", type: "enemy", links: [{ role: "art", asset: "art/a.png" }] },
      { id: "enemy/b", type: "enemy", links: [{ role: "art", asset: "art/b.png", sheet: { fps: 8, grid: { columns: 2 } } }] },
      { id: "enemy/c", type: "enemy", links: [] },
      { id: "trap/a", type: "trap" },
      { id: "prop/a", type: "prop" },
      { id: "item/a", type: "item" },
      { id: "drop/a", type: "drop" }
    ]
  })
  write(dir, "catalog.config.json", { version: 3, plugins: ["manifest", "sections"] })
  const sections = definePlugin({
    name: "sections",
    scopes: [
      { id: "enemies", label: "Enemies", description: "" },
      { id: "traps", label: "Traps", description: "" },
      { id: "dressing", label: "Set dressing", description: "" },
      { id: "loot", label: "Loot", description: "" }
    ]
  })
  try {
    const app = await open(dir, { plugins: { sections } })
    assert.deepEqual((await app.run("problems", {})).problems, [])
    const report = await app.run("doctor", {})
    const check = (name: string): Array<Any> => report.checks.find((c: Any) => c.name === name).problems
    assert.deepEqual(check("structure").map((p: Any) => [p.subject, p.severity]), [["scopes", "problem"], ["scope:enemies", "problem"], ["scope:traps", "problem"]],
      "too many sections, and sections named after their only type; one type under another name, or two types, is not flagged")
    assert.match(check("structure")[0].message, /4 sections fill the top bar/)
    assert.match(check("structure")[0].fix, /catalog-integration\.md/)
    assert.deepEqual(check("display").map((p: Any) => [p.severity, p.message]), [
      ["info", "Enemy: 1 of 3 units have no picture on their card"],
      ["info", "Enemy: 1 of 2 cards play an animation and the rest show a still; cards of one type show the same kind of picture"]
    ])
  } finally {
    cleanup(dir)
  }
})

test("doctor: the default sections pass whatever they hold", async () => {
  const dir = await makeProject({
    extra: { types: { asset: { label: "Asset", scope: "material", fields: [], roles: [] }, lore: { label: "Lore", fields: [], roles: [] } } },
    units: [{ id: "asset/a", type: "asset" }, { id: "lore/a", type: "lore" }]
  })
  try {
    const report = await (await open(dir)).run("doctor", {})
    assert.deepEqual(report.checks.find((c: Any) => c.name === "structure").problems, [])
  } finally {
    cleanup(dir)
  }
})

test("a field's filter is offered only on lists of the types that filter by it, and doctor names filters that narrow nothing", async () => {
  const dir = await makeProject({
    extra: {
      types: {
        enemy: { label: "Enemy", fields: [{ key: "status", label: "Implementation", filter: true }, { key: "enabled", label: "Enabled", filter: true }], roles: [] },
        drop: { label: "Drop", fields: [{ key: "rarity", label: "Rarity", filter: true }, { key: "risk", label: "Run loss", filter: true }], roles: [] }
      }
    },
    units: [
      { id: "enemy/a", type: "enemy", attrs: { status: "Complete", enabled: "Yes" } },
      { id: "enemy/b", type: "enemy", attrs: { status: "Broken", enabled: "Yes" } },
      { id: "drop/a", type: "drop", attrs: { rarity: "Rare" } },
      { id: "drop/b", type: "drop", attrs: { rarity: "Epic" } }
    ]
  })
  try {
    const app = await open(dir)
    const offered = async (filters: Record<string, Array<string>>) => Object.keys((await app.run("unit.search", { filters })).facets).filter((key) => key.startsWith("attr."))
    assert.deepEqual(await offered({}), [], "a list of mixed types offers no type's fields")
    assert.deepEqual(await offered({ type: ["enemy"] }), ["attr.status"], "Enabled is Yes for every enemy, so it narrows nothing")
    assert.deepEqual(await offered({ type: ["drop"] }), ["attr.rarity"])
    assert.deepEqual(await offered({ "attr.rarity": ["Rare"] }), ["attr.rarity"], "a filter in use stays offered")
    assert.deepEqual((await app.run("unit.search", { filters: { "attr.rarity": ["Rare"] } })).units.map((u: Any) => u.id), ["drop/a"])
    const report = await app.run("doctor", {})
    assert.deepEqual(report.checks.find((c: Any) => c.name === "filters").problems.map((p: Any) => p.message), [
      "Drop: no unit has a value for the \"Run loss\" filter; fill it or drop `filter` from the field"
    ])
  } finally {
    cleanup(dir)
  }
})

test("a unit's page data: technical fields are marked, kept off cards, and doctor names path-like gameplay fields", async () => {
  const dir = await makeProject({
    extra: {
      types: {
        enemy: {
          label: "Enemy",
          fields: [
            { key: "health", label: "Health", kind: "number", group: "Stats" },
            { key: "scene", label: "Gameplay scene" },
            { key: "spec", label: "Spec", technical: true }
          ],
          roles: []
        }
      }
    },
    units: [
      { id: "enemy/a", type: "enemy", attrs: { health: 40, scene: "game/enemies/a/a.tscn", spec: "res://enemies/a.tres", stray: "x" } },
      { id: "enemy/b", type: "enemy", attrs: { health: 60, scene: "game/enemies/b/b.tscn", spec: "res://enemies/b.tres" } }
    ]
  })
  try {
    const app = await open(dir)
    const unit = await app.run("unit.get", { id: "enemy/a" })
    assert.deepEqual(unit.type.fields.map((f: Any) => [f.key, f.technical, f.summary]), [["health", false, true], ["scene", false, true], ["spec", true, false]])
    const report = await app.run("doctor", {})
    assert.deepEqual(report.checks.find((c: Any) => c.name === "fields").problems.map((p: Any) => p.message), [
      "Enemy: \"Gameplay scene\" holds paths or addresses, which is how the unit is stored; mark the field `technical: true` so it sits under Technical details"
    ])
  } finally {
    cleanup(dir)
  }
})

test("a card shows the first of its type's card roles the unit has; doctor names a type none of whose cards has a picture", async () => {
  const dir = await makeProject({
    assets: { "art/a.png": png(4, 4), "art/b.png": png(4, 4) },
    extra: {
      types: {
        asset: { label: "Asset", thumb: ["preview", "source"], fields: [], roles: [{ key: "preview", label: "Preview", mediaKinds: ["image"] }, { key: "source", label: "Imported from", mediaKinds: ["image"] }] },
        icon: { label: "Icon", thumb: "icon", fields: [], roles: [{ key: "icon", label: "Icon", mediaKinds: ["image"] }, { key: "sketch", label: "Sketch", mediaKinds: ["image"] }] }
      }
    },
    units: [
      { id: "asset/previewed", type: "asset", links: [{ role: "preview", asset: "art/a.png" }, { role: "source", asset: "art/b.png" }] },
      { id: "asset/imported", type: "asset", links: [{ role: "source", asset: "art/b.png" }] },
      { id: "icon/sketched", type: "icon", links: [{ role: "sketch", asset: "art/a.png" }] }
    ]
  })
  try {
    const app = await open(dir)
    const found = await app.run("unit.search", { pageSize: 10 })
    const thumb = (id: string) => found.units.find((u: Any) => u.id === id).thumb?.path ?? null
    assert.deepEqual([thumb("asset/previewed"), thumb("asset/imported"), thumb("icon/sketched")], ["art/a.png", "art/b.png", null], "the preview, else the imported file; a sketch is not the icon")
    assert.deepEqual((await app.run("schema", {})).schema.types.asset.cards, ["preview", "source"])
    const display = (await app.run("doctor", {})).checks.find((c: Any) => c.name === "display").problems.map((p: Any) => p.message)
    assert.ok(display.includes("Icon: none of its 1 units has a card picture (icon); make that media or name a role the units have as `thumb`"), display.join("\n"))
    assert.equal(display.some((m: string) => m.startsWith("Asset:")), false, "the asset type's cards have pictures")
  } finally {
    cleanup(dir)
  }
})
