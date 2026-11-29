// The catalog sets itself up: `jam catalog init` writes what the catalog reads, with no installer
// step behind it. The jam-setup installer creates no catalog file, and a file it finds in an
// older format is one the catalog refuses with the migration instruction.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { symlinkSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { tempProject } from "../support.ts"
import { rejects } from "../catalog/helpers.ts"
import { openCatalog } from "./catalog-support.ts"
import { CONFIG, png, readJson, TOOLKIT, write } from "./fixtures.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const INSTALL = join(TOOLKIT, "../../scripts/install.mjs")
const jam = (root: string, ...args: ReadonlyArray<string>) => spawnSync(process.execPath, [join(TOOLKIT, "jam.mjs"), ...args, "--root", root], { encoding: "utf8", env: { ...process.env, HOME: root } })

describe("jam catalog init", () => {
  it("lists the plugins asked for, adds jam in a project that uses jam recipes, and starts a manifest the catalog reads", async () => {
    const root = tempProject({ git: true, files: { "jam.config.json": JSON.stringify(CONFIG) } })
    const made = jam(root, "catalog", "init", "--manifest", "Art/catalog.json", "--json")
    assert.equal(made.status, 0, made.stderr)
    assert.deepEqual(JSON.parse(made.stdout), { created: ["catalog.config.json", "Art/catalog.json"], plugins: ["manifest", "jam"] })
    assert.deepEqual(readJson(root, "catalog.config.json"), { version: 3, plugins: [{ plugin: "manifest", options: { file: "Art/catalog.json" } }, "jam"] })
    assert.deepEqual(readJson<{ assetRoots: unknown; unitFiles: unknown }>(root, "Art/catalog.json"), { ...readJson(TOOLKIT, "defaults/catalog-manifest.json"), assetRoots: ["Art"], unitFiles: ["Art/units"] })
    // Hand-registered content goes where the started manifest says: a file per unit under Art/units.
    write(root, "Art/Kit/chair.png", png(8, 8))
    write(root, "Art/units/chair.json", JSON.stringify({ id: "kit/chair", type: "external-asset", name: "Chair", links: [{ role: "image", asset: "Art/Kit/chair.png" }] }))
    const app = openCatalog(root)
    const summary = await app.run("summary", {})
    assert.deepEqual([summary.plugins, summary.counts.units, summary.problems], [["media-core", "manifest", "jam"], 1, 0])
    assert.deepEqual((await app.run("problems", {})).problems, [])
    const again = jam(root, "catalog", "init")
    assert.equal(again.status, 1)
    assert.match(again.stderr, /catalog\.config\.json already exists/)
  })

  it("in a project without jam recipes it lists only what was asked", () => {
    const root = tempProject({ git: true })
    const made = jam(root, "catalog", "init", "--plugin", "engine", "--plugin", "./jam/catalog/game.ts", "--json")
    assert.equal(made.status, 0, made.stderr)
    assert.deepEqual(readJson(root, "catalog.config.json"), { version: 3, plugins: ["engine", "./jam/catalog/game.ts"] })
  })
})

describe("the installer and the catalog's files", () => {
  it("a configuration it leaves for migration is one the catalog refuses with the same instruction", async () => {
    const root = tempProject({ git: true, files: { "catalog.config.json": JSON.stringify({ version: 2, plugins: ["manifest"], options: { manifest: { file: "Art/catalog.json" } } }) } })
    const install = (): Record<string, Any> => {
      const result = spawnSync(process.execPath, [INSTALL, "--project", root, "--no-deps"], { encoding: "utf8", env: { ...process.env, HOME: root } })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout) as Record<string, Any>
    }
    install()
    symlinkSync(join(TOOLKIT, "node_modules"), join(root, "tools/jam/node_modules"), "dir")
    assert.equal(install()["catalogMigration"], "needs migration: run jam catalog migrate")
    const error = await rejects(openCatalog(root).run("summary", {}), "unsupported")
    assert.deepEqual([error.message, error.fix], ["catalog.config.json was written by an older toolkit (version 2)", "run: jam catalog migrate"])
  })
})
