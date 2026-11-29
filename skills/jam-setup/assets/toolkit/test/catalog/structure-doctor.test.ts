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
