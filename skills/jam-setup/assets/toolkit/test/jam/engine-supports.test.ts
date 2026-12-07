import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { jamProject, TOOLKIT } from "./fixtures.ts"

// `jam engine supports` as an overmAInd check runs it: the query as JSON on standard input.
const ask = (root: string, input: string) => {
  const env: NodeJS.ProcessEnv = { ...process.env, JAM_NO_INSTALL: "1" }
  delete env["JAM_ROOT"]
  delete env["JAM_JSON"]
  const result = spawnSync(process.execPath, [join(TOOLKIT, "jam.mjs"), "engine", "supports"], { cwd: root, input, encoding: "utf8", env })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}
const query = (root: string, value: unknown) => ask(root, JSON.stringify(value))

const adapter = jamProject({
  config: { engine: { adapter: "partial", facts: {} } },
  files: {
    "jam/engines/partial/adapter.json": JSON.stringify({
      id: "partial",
      label: "Partial engine",
      facts: { unitsPerMeter: 1, up: "+Y", forward: "+Z", handedness: "right" },
      commands: {
        import: { run: ["node", "commands/import.mjs"], kinds: ["skinned", "animation"] },
        "conform-skeleton": { run: ["node", "commands/conform.mjs"] },
        capture: null
      }
    })
  }
})

const snapshot = (root: string): string =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((file) => `${file}:${statSync(file).mtimeMs}:${readFileSync(file).length}`)
    .join("\n")

describe("jam engine supports", () => {
  it("exits 0 when the adapter's command takes the kind, or takes any kind when kind is null or left out", () => {
    for (const value of [{ command: "import", kind: "skinned" }, { command: "conform-skeleton", kind: null }, { command: "import" }]) {
      const answer = query(adapter, value)
      assert.equal(answer.status, 0, JSON.stringify(value) + answer.stderr)
      assert.match(answer.stdout, /supported by engine adapter partial/)
    }
  })

  it("exits 1 with the reason when the command, the kind or the fact is unavailable", () => {
    assert.deepEqual([query(adapter, { command: "import", kind: "static" }).status, query(adapter, { command: "import", kind: "static" }).stdout.trim()],
      [1, "unavailable: engine adapter partial's import command takes skinned, animation, not static"])
    assert.match(query(adapter, { command: "capture", kind: null }).stdout, /unavailable: engine adapter partial has no capture command/)
    assert.match(query(adapter, { fact: "collision" }).stdout, /unavailable: engine adapter partial states no collision fact/)
    const none = query(jamProject(), { command: "import", kind: "audio" })
    assert.deepEqual([none.status, none.stdout.trim()], [1, "unavailable: no engine adapter is configured, so there is no import command"])
    const preset = jamProject({ config: { engine: { adapter: "godot", facts: {} } } })
    assert.equal(query(preset, { command: "import", kind: "static" }).status, 1, "a facts-only preset runs no commands")
    assert.equal(query(preset, { fact: "collision" }).status, 0, "but it states its collision convention")
  })

  it("keeps errors apart from unavailable: 2 for a wrong query, 3 for an adapter it cannot read", () => {
    for (const input of ["not json", "[]", JSON.stringify({ kind: "static" }), JSON.stringify({ command: "import", fact: "collision" }), JSON.stringify({ command: "", kind: null }), JSON.stringify({ command: "import", kind: 3 })]) {
      const answer = ask(adapter, input)
      assert.equal(answer.status, 2, input + answer.stdout)
      assert.match(answer.stderr, /^error: /)
    }
    const ghost = query(jamProject({ config: { engine: { adapter: "ghost", facts: {} } } }), { command: "import", kind: "static" })
    assert.equal(ghost.status, 3)
    assert.match(ghost.stderr, /engine adapter ghost .* is neither/)
  })

  it("prints the answer as JSON with --json and changes no file", () => {
    const before = snapshot(adapter)
    const result = spawnSync(process.execPath, [join(TOOLKIT, "jam.mjs"), "engine", "supports", "--json"], { cwd: adapter, input: JSON.stringify({ command: "import", kind: "animation" }), encoding: "utf8", env: { ...process.env, JAM_NO_INSTALL: "1" } })
    assert.deepEqual(JSON.parse(result.stdout), { supported: true, adapter: "partial", query: { command: "import", kind: "animation" } })
    assert.equal(snapshot(adapter), before)
  })
})
