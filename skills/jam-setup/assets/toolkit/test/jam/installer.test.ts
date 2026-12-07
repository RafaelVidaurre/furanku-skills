// jam-setup's installer vendors the toolkit into a project, and changes nothing else unless the
// asset pipeline is asked for or already in use. It never writes Git LFS rules or catalog files.
// Hermetic: temporary projects, no network (packages are never downloaded here).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { tempProject } from "../support.ts"
import { CONFIG, readJson, TOOLKIT, write } from "./fixtures.ts"

const INSTALL = join(TOOLKIT, "../../scripts/install.mjs")
const sha = (text: string): string => createHash("sha256").update(text).digest("hex")
const read = (root: string, path: string): string => readFileSync(join(root, path), "utf8")

const install = (root: string, ...args: ReadonlyArray<string>) => {
  const result = spawnSync(process.execPath, [INSTALL, "--project", root, "--no-deps", ...args], { encoding: "utf8", env: { ...process.env, HOME: root } })
  return { status: result.status, stderr: result.stderr, json: (result.status === 0 ? JSON.parse(result.stdout) : null) as Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Make an installed toolkit runnable without downloading anything: lend it this checkout's packages. */
const lendPackages = (root: string, toolkit = "tools/jam"): void => {
  symlinkSync(join(TOOLKIT, "node_modules"), join(root, toolkit, "node_modules"), "dir")
  assert.equal(read(TOOLKIT, "node_modules/.jam-installed"), read(root, `${toolkit}/package-lock.json`), "run any jam command once in this checkout so its packages carry the install stamp")
}

describe("installing", () => {
  it("a fresh install vendors only the toolkit; --recipes adds the pipeline's ignore rules; neither writes LFS rules or catalog files; a rerun changes nothing", () => {
    const root = tempProject({ git: true, files: { ".gitignore": "dist/\n" } })
    const first = install(root)
    assert.equal(first.status, 0, first.stderr)
    assert.equal(first.json["installed"], "installed")
    for (const file of ["jam.mjs", "package.json", "package-lock.json", ".npmrc", "catalog-plugin.ts", "catalog-plugin-web.d.ts", "src/cli/main.ts", "src/jam/cli.ts", "recipes/prop.json", "providers/meshy.json", "engines/web.json", "schemas/recipe.schema.json", "defaults/config.json", "scripts/crop_turnaround.py", "docs/cli.md", "docs/catalog-migration.md", ".jam-toolkit.json", ".gitignore"]) {
      assert.ok(existsSync(join(root, "tools/jam", file)), file)
    }
    assert.ok(!existsSync(join(root, "tools/jam/test")), "toolkit tests stay in the skill")
    assert.ok(!existsSync(join(root, "tools/jam/node_modules")))
    assert.ok(!existsSync(join(root, "tools/jam/core.mjs")), "nothing of version 1 is shipped")
    for (const untouched of ["catalog.config.json", "Art", ".gitattributes", "jam.local.json"]) assert.ok(!existsSync(join(root, untouched)), `${untouched} is not created`)
    assert.equal(read(root, ".gitignore"), "dist/\n", "only the toolkit's own folder ignores its packages")
    assert.deepEqual([first.json["configuration"], first.json["dependencies"], first.json["complete"], first.json["lfs"], first.json["catalogMigration"]], ["missing", "skipped (--no-deps)", true, "not changed: the installer never touches Git LFS", "no catalog in this project"])
    assert.match(first.json["pipeline"], /^not set up/)
    assert.deepEqual(first.json["next"], ["Commit tools/jam/ when the user wants it versioned"])

    const recipes = install(root, "--recipes")
    assert.equal(read(root, ".gitignore"), "dist/\n\n# >>> jam toolkit\n/Art/.scratch/\n/jam.local.json\n# <<< jam toolkit\n")
    assert.ok(!existsSync(join(root, ".gitattributes")) && !existsSync(join(root, "catalog.config.json")))
    assert.match(recipes.json["catalogConfig"], /^no catalog\.config\.json: "jam catalog init"/)
    assert.match(recipes.json["next"][0], /node tools\/jam\/jam\.mjs setup --from <choices\.json>/)
    const second = install(root, "--recipes")
    assert.deepEqual([second.json["installed"], second.json["gitignore"]], ["reinstalled (unchanged)", "present"])
  })

  it("--check reports the state and writes nothing", () => {
    const root = tempProject()
    const check = install(root, "--check")
    assert.deepEqual([check.json["installed"], check.json["configuration"], check.json["toolkit"]], ["absent", "missing", "tools/jam/"])
    assert.ok(!existsSync(join(root, "tools")) && !existsSync(join(root, "catalog.config.json")) && !existsSync(join(root, ".gitignore")))
    install(root)
    write(root, "tools/jam/jam.mjs", "// edited")
    write(root, "jam.config.json", JSON.stringify(CONFIG))
    const after = install(root, "--check")
    assert.deepEqual([after.json["installed"], after.json["locallyModified"], after.json["configuration"]], ["current", ["jam.mjs"], "version 2"])
    assert.equal(read(root, "tools/jam/jam.mjs"), "// edited")
  })

  it("creates only the chosen workflow and its dependencies, then leaves the copies under project control", () => {
    const toolkit = "custom tools/jam"
    const root = tempProject({ files: { "jam.config.json": JSON.stringify({ ...CONFIG, toolkit }) } })
    const first = install(root, "--workflows")
    assert.equal(first.status, 0, first.stderr)
    assert.equal(existsSync(join(root, ".overmaind")), false)
    lendPackages(root, toolkit)
    const jam = (...args: string[]) => spawnSync(process.execPath, [join(root, toolkit, "jam.mjs"), ...args, "--json"], {
      cwd: root, encoding: "utf8", env: { ...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1" }
    })
    const listed = jam("workflow", "templates")
    assert.equal(listed.status, 0, listed.stderr)
    assert.ok(JSON.parse(listed.stdout).templates.some(({name}: {name: string}) => name === "voice-lines"))
    const unknown = jam("workflow", "add", "3d-prop", "missing")
    assert.notEqual(unknown.status, 0)
    assert.match(unknown.stderr, /unknown workflow template/)
    assert.equal(existsSync(join(root, ".overmaind")), false)

    const added = jam("workflow", "add", "3d-prop")
    assert.equal(added.status, 0, added.stderr)
    const validation = jam("pipeline", "validate")
    assert.equal(validation.status, 0, validation.stderr)
    const { workflows, steps } = JSON.parse(validation.stdout)
    assert.deepEqual(workflows, ["3d-prop", "concept-image", "engine-import"].map(name => `.overmaind/workflows/jam/${name}.md`))
    assert.ok(steps.includes(".overmaind/steps/jam/open-run.md"))
    assert.match(read(root, ".overmaind/steps/jam/open-run.md"), /"custom tools\/jam\/jam\.mjs"/)
    assert.equal(existsSync(join(root, ".overmaind/workflows/jam/voice-lines.md")), false)

    const prop = ".overmaind/workflows/jam/3d-prop.md"
    const edit = read(root, prop).replace(/^# .+/, "# Our prop workflow")
    write(root, prop, edit)
    const again = jam("workflow", "add", "3d-prop")
    assert.equal(again.status, 0, again.stderr)
    assert.deepEqual(JSON.parse(again.stdout), {added: [], preserved: [prop]})
    const child = ".overmaind/workflows/jam/concept-image.md"
    rmSync(join(root, child))
    const upgraded = install(root, "--workflows", "--force")
    assert.equal(upgraded.status, 0, upgraded.stderr)
    assert.equal(read(root, prop), edit)
    assert.equal(existsSync(join(root, child)), false)
  })

  it("adopts files that already match the incoming release and protects other local changes", () => {
    const path = "docs/recipes/asset.md"
    const incoming = read(TOOLKIT, path)
    const previous = JSON.stringify({ digest: "old", files: { [path]: sha("previous release") } })
    const root = tempProject({ files: { "tools/jam/.jam-toolkit.json": previous, [`tools/jam/${path}`]: incoming } })
    assert.deepEqual(install(root, "--check").json["locallyModified"], [])
    write(root, `tools/jam/${path}`, "a different local edit")
    assert.equal(install(root).status, 1)
    assert.equal(read(root, "tools/jam/.jam-toolkit.json"), previous)
    assert.equal(read(root, `tools/jam/${path}`), "a different local edit")
    write(root, `tools/jam/${path}`, incoming)
    const updated = install(root)
    assert.equal(updated.status, 0, updated.stderr)
    assert.equal(updated.json["installed"], "upgraded")
    assert.equal(readJson<{ files: Record<string, string> }>(root, "tools/jam/.jam-toolkit.json").files[path], sha(incoming))
  })

  it("never overwrites local edits, a folder it did not create, or someone else's file, unless forced", () => {
    const edited = tempProject()
    install(edited)
    write(edited, "tools/jam/jam.mjs", "// local edit")
    const refused = install(edited)
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /locally edited toolkit files would be overwritten: jam\.mjs\. .*project recipes, adapters and providers live under jam\//)
    assert.equal(install(edited, "--force").status, 0)
    assert.notEqual(read(edited, "tools/jam/jam.mjs"), "// local edit")

    const foreign = tempProject({ files: { "tools/jam/readme.txt": "ours" } })
    const left = install(foreign)
    assert.match(left.stderr, /tools\/jam\/ exists and was not installed by jam-setup; move it aside, or install elsewhere with --dir/)
    assert.equal(read(foreign, "tools/jam/readme.txt"), "ours")

    // A marker from an older version that did not own a path the toolkit now ships.
    const taken = tempProject({ files: { "tools/jam/.jam-toolkit.json": JSON.stringify({ digest: "old", files: {} }), "tools/jam/recipes/prop.json": "{\"mine\": true}", ".gitignore": "keep-me\n" } })
    assert.match(install(taken).stderr, /already exist with other content: recipes\/prop\.json/)
    assert.equal(read(taken, "tools/jam/recipes/prop.json"), "{\"mine\": true}")
    assert.equal(install(taken, "--force").status, 0)
    assert.equal(read(taken, ".gitignore"), "keep-me\n", "a project without the pipeline keeps its ignore file as it was")
  })

  it("default content folders the project already has in another letter case keep the project's spelling", () => {
    const root = tempProject({ files: { "art/concepts/hero.png": "x", ".gitignore": "" } })
    const result = install(root, "--recipes")
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.json["roots"].scratch, "art/.scratch")
    assert.match(read(root, ".gitignore"), /\n\/art\/\.scratch\/\n/)
  })

  it("--dir installs somewhere else and records it; a project with jam.config.json keeps its pipeline ignore rules from the configured roots; no LFS rules", () => {
    const config = { ...CONFIG, roots: { scratch: "content/.work", delivered: "content/final", scan: ["content", "audio"] } }
    const root = tempProject({ git: true, files: { "jam.config.json": JSON.stringify(config) } })
    const result = install(root, "--dir", "vendor/jam-toolkit")
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.json["toolkit"], "vendor/jam-toolkit/")
    assert.ok(existsSync(join(root, "vendor/jam-toolkit/jam.mjs")) && !existsSync(join(root, "tools")))
    assert.equal(readJson<{ toolkit: string }>(root, "jam.config.json").toolkit, "vendor/jam-toolkit")
    assert.deepEqual(result.json["roots"], { scratch: "content/.work", delivered: "content/final", from: "jam.config.json" })
    assert.match(result.json["pipeline"], /^kept up/)
    assert.match(read(root, ".gitignore"), /# >>> jam toolkit\n\/content\/\.work\/\n\/jam\.local\.json\n/)
    assert.ok(!existsSync(join(root, ".gitattributes")) && !existsSync(join(root, "catalog.config.json")))
    // The next run finds the toolkit where the configuration says it is; the old --no-lfs is still accepted.
    assert.equal(install(root, "--no-lfs").json["toolkit"], "vendor/jam-toolkit/")
    assert.match(install(root, "--dir", "../outside").stderr, /--dir \.\.\/outside: expected a folder inside the project/)
  })
})

describe("upgrading from version 1", () => {
  const V1_CATALOG = { version: 1, adapter: "./tools/jam/catalog-adapter.mjs", review: { referenceRoles: ["evidence"] } }
  const v1Layout = (): string => {
    const files = { "core.mjs": "// v1 ledger", "measure.mjs": "// v1 measure", "catalog/bin/catalog.mjs": "// v1 catalog", "jam.mjs": "// v1 cli" }
    const root = tempProject({
      git: true,
      files: {
        ...Object.fromEntries(Object.entries(files).map(([path, text]) => [`tools/jam/${path}`, text])),
        "tools/jam/.jam-toolkit.json": JSON.stringify({ source: "furanku-skills jam-setup", digest: "v1", files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, sha(text)])) }),
        "tools/jam/catalog/node_modules/left/index.js": "",
        "jam.config.json": read(TOOLKIT, "test/jam/fixtures/v1-config.json"),
        "catalog.config.json": JSON.stringify(V1_CATALOG),
        "Art/style.md": "style",
        ".gitignore": "# >>> jam toolkit\n/Art/.scratch/\n/Art/.jam-jobs.lock\n/jam.local.json\n.catalog/.local/\n# <<< jam toolkit\n"
      }
    })
    return root
  }

  it("replaces the toolkit, drops what version 1 shipped, and leaves catalog.config.json for the catalog's migration", () => {
    const root = v1Layout()
    const result = install(root, "--no-lfs")
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.json["installed"], "upgraded")
    for (const gone of ["core.mjs", "measure.mjs", "catalog/node_modules"]) assert.ok(!existsSync(join(root, "tools/jam", gone)), gone)
    assert.match(read(root, "tools/jam/jam.mjs"), /src\/cli\/main\.ts/)
    assert.equal(read(root, "catalog.config.json"), JSON.stringify(V1_CATALOG), "the catalog's files are left for jam catalog migrate")
    assert.equal(result.json["catalogConfig"], "left as it is")
    // Without the toolkit's packages it cannot ask the toolkit whether the catalog's files need migrating.
    assert.equal(result.json["catalogMigration"], 'not checked: the toolkit\'s packages are not installed; run "node tools/jam/jam.mjs catalog migrate --dry-run" afterwards')
    assert.ok((result.json["next"] as Array<string>).some((line) => line.includes('"node tools/jam/jam.mjs catalog migrate --dry-run"')))
    assert.equal(read(root, ".gitignore"), "# >>> jam toolkit\n/Art/.scratch/\n/jam.local.json\n# <<< jam toolkit\n", "the catalog ignores its own machine-local folder")
    // Without the toolkit's packages the configuration cannot be migrated yet; the summary says how.
    assert.match(result.json["configuration"], /version 1: run "node tools\/jam\/jam\.mjs config migrate"/)
    assert.equal(readJson<{ version: number }>(root, "jam.config.json").version, 1)
    assert.ok((result.json["next"] as Array<string>).some((line) => /config migrate/.test(line)))
  })

  it("migrates the configuration and reports the doctor's findings once the toolkit's packages are installed", () => {
    const root = v1Layout()
    install(root, "--no-lfs")
    lendPackages(root)
    const result = install(root, "--no-lfs")
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.json["configuration"].migrated, true)
    assert.equal(result.json["catalogMigration"], "needs migration: run jam catalog migrate", "the toolkit's own dry run plans the version 1 catalog configuration's migration")
    assert.ok((result.json["next"] as Array<string>).some((line) => line.includes('"node tools/jam/jam.mjs catalog migrate"')))
    assert.deepEqual(result.json["configuration"].recipes, ["asset", "character", "player-base", "prop", "npc", "set-piece"].map((id) => `jam/recipes/${id}.json`))
    const config = readJson<{ version: number; toolkit: string; budgets: Record<string, unknown> }>(root, "jam.config.json")
    assert.deepEqual([config.version, config.toolkit, Object.keys(config.budgets).length], [2, "tools/jam", 5])
    const doctor = result.json["doctor"] as { lines: Array<{ check: string; status: string }> }
    assert.equal(doctor.lines.find((line) => line.check === "configuration")!.status, "ok")
    assert.equal(doctor.lines.find((line) => line.check === "recipes")!.status, "ok")
    assert.ok((result.json["next"] as Array<string>).at(-1)!.includes("jam/, "), "the written recipes are named among what to commit")
    assert.match(read(root, "tools/jam/.gitignore"), /^node_modules\/$/m, "the toolkit's packages are ignored")
  })

  it("leaves an older catalog.config.json to the catalog's migration; with the pipeline, adds jam to a version 3 file that does not name it", () => {
    for (const older of [{ version: 1, adapter: "manifest", options: { manifest: "content/library.json" } }, { version: 2, plugins: ["manifest"], options: { manifest: { file: "content/library.json" } } }]) {
      const root = tempProject({ files: { "catalog.config.json": JSON.stringify(older) } })
      install(root)
      lendPackages(root)
      const result = install(root)
      assert.deepEqual([result.json["catalogConfig"], result.json["catalogMigration"]], [undefined, "needs migration: run jam catalog migrate"])
      assert.equal(read(root, "catalog.config.json"), JSON.stringify(older))
      assert.ok(!existsSync(join(root, "content/library.json")), "the installer creates no catalog file")
    }

    const current = JSON.stringify({ version: 3, plugins: [{ plugin: "jam", options: {} }, "./jam/catalog/game.ts"] })
    const v3 = tempProject({ files: { "catalog.config.json": current } })
    assert.equal(install(v3).json["catalogConfig"], undefined, "without the pipeline the catalog configuration is not the installer's")
    assert.equal(install(v3, "--recipes").json["catalogConfig"], "present", "an object entry naming jam lists it")
    assert.equal(read(v3, "catalog.config.json"), current)
    writeFileSync(join(v3, "catalog.config.json"), JSON.stringify({ version: 3, plugins: [{ plugin: "manifest", options: { file: "content/library.json" } }] }))
    assert.equal(install(v3, "--recipes").json["catalogConfig"], "added the jam plugin")
    assert.deepEqual(readJson<{ plugins: unknown }>(v3, "catalog.config.json").plugins, [{ plugin: "manifest", options: { file: "content/library.json" } }, "jam"])
    assert.ok(!existsSync(join(v3, "content/library.json")))
  })

  it("asks the toolkit whether the catalog's files need migrating: a version 1 manifest, records without the format 2 marker, a manifest option without a file", () => {
    const config = JSON.stringify({ version: 3, plugins: [{ plugin: "manifest", options: { file: "content/library.json" } }, "jam"] })
    const root = tempProject({ files: { "catalog.config.json": config, "content/library.json": JSON.stringify({ version: 1, units: [] }), ".catalog/categories.json": JSON.stringify({ categories: ["Lore"], revision: 1 }) } })
    install(root)
    lendPackages(root)
    const result = install(root)
    assert.equal(result.json["catalogMigration"], "needs migration: run jam catalog migrate")
    assert.ok((result.json["next"] as Array<string>).some((line) => line.includes('"node tools/jam/jam.mjs catalog migrate"')))
    assert.equal(read(root, "content/library.json"), JSON.stringify({ version: 1, units: [] }), "the installer rewrites no catalog file")

    write(root, "content/library.json", JSON.stringify({ version: 2, units: [] }))
    // Format 2 kept copies of submitted files in Git; format 3 does not, so it needs the migration too.
    write(root, ".catalog/format.json", JSON.stringify({ format: 2 }))
    assert.equal(install(root).json["catalogMigration"], "needs migration: run jam catalog migrate")
    write(root, ".catalog/format.json", JSON.stringify({ format: 3 }))
    const migrated = install(root)
    assert.equal(migrated.json["catalogMigration"], "current")
    assert.ok(!(migrated.json["next"] as Array<string>).some((line) => line.includes("catalog migrate")))

    // A plain "manifest" entry reads catalog.manifest.json, which may still be version 1.
    write(root, "catalog.config.json", JSON.stringify({ version: 3, plugins: ["manifest", "jam"] }))
    write(root, "catalog.manifest.json", JSON.stringify({ version: 1, units: [] }))
    assert.equal(install(root).json["catalogMigration"], "needs migration: run jam catalog migrate")
  })

  it("an unreadable catalog file is not taken as current: the installer passes on the dry run's refusal naming the file", () => {
    const root = tempProject({ files: { "catalog.config.json": JSON.stringify({ version: 3, plugins: ["manifest", "jam"] }), "catalog.manifest.json": JSON.stringify({ version: 2, units: [] }), ".catalog/format.json": "{ not json" } })
    install(root)
    lendPackages(root)
    const result = install(root)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.json["catalogMigration"], /^dry run refused: cannot migrate: \.catalog\/format\.json/)
    assert.ok((result.json["next"] as Array<string>).some((line) => line.startsWith("Check the catalog's files: dry run refused")))
    writeFileSync(join(root, "catalog.config.json"), "{ not json")
    const broken = install(root)
    assert.equal(broken.status, 0, broken.stderr)
    assert.equal(broken.json["catalogMigration"].startsWith("dry run refused: "), true)
  })
})
