import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { symlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { catalogProject } from "./catalog-support.ts"
import { TOOLKIT, write } from "./fixtures.ts"

// Each visit binds only results its start's path has produced: a join after two intake steps reads $last, not both steps.
test("every start of the audio and diagnostic workflows reaches its joins with the results it needs", {timeout: 300_000}, async () => {
  const toolkit = "tools/jam"
  const root = catalogProject({config: {toolkit}})
  const env = {...process.env, JAM_ROOT: root, JAM_NO_INSTALL: "1", XDG_STATE_HOME: join(root, "state"), OVERMAIND_STATE_DIR: join(root, "state", "workflows")}
  const execute = (exe: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [exe, ...args], {cwd: root, env, encoding: "utf8"})
    assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout)
  }
  execute(join(TOOLKIT, "../../scripts/install.mjs"), "--project", root, "--no-deps", "--workflows")
  symlinkSync(join(TOOLKIT, "node_modules"), join(root, toolkit, "node_modules"), "dir")
  execute(join(root, toolkit, "jam.mjs"), "workflow", "add", "3d-model", "3d-prop", "3d-character", "3d-animation", "image-round", "provider-test", "sound-effect", "voice-lines", "--json")
  const pipe = (...a: string[]) => execute(join(root, toolkit, "jam.mjs"), "pipeline", ...a, "--json")
  const done = (v: any, result: object, outcome?: string) =>
    pipe("done", v.root, v.visit, "--claim", v.claim, "--result", JSON.stringify(result), ...(outcome ? ["--outcome", outcome] : []))
  write(root, "in/door.wav", "RIFF")
  write(root, "in/concept.png", "PNG")
  write(root, "in/rig.glb", "glTF")
  // Every start of every public graph opens its own attempt and reaches its first piece of work.
  const art = {subject: "s", brief: "b", budget: "prop"}
  const starts: Array<[string, string | null, object, string]> = [
    ["3d-model", "brief", art, "make"],
    ["3d-model", "image", {...art, image: "in/concept.png", source: "Sam"}, "supplied"],
    ["3d-prop", "brief", {...art, height: null, pivot: "keep", scene: null}, "make"],
    ["3d-prop", "image", {...art, height: null, pivot: "keep", scene: null, image: "in/concept.png", source: "Sam"}, "supplied"],
    ["3d-character", "brief", {...art, budget: "character", skeleton: null}, "make"],
    ["3d-character", "image", {...art, budget: "character", skeleton: null, image: "in/concept.png", source: "Sam"}, "supplied"],
    ["3d-animation", null, {subject: "s", brief: "b", rig: "in/rig.glb", target: null}, "spec"],
    ["image-round", null, {subject: "s", brief: "b"}, "images"]
  ]
  for (const [name, start, input, first] of starts) {
    const opened = pipe("start", `jam/${name}`, ...(start ? ["--start", start] : []), "--input", JSON.stringify({...input, subject: `${name}-${start ?? "only"}`}))
    assert.equal(opened.step, first, `${name} ${start}`)
  }
  // sound-effect, generate start
  let v = pipe("start", "jam/sound-effect", "--start", "generate", "--input", JSON.stringify({subject: "door-creak", brief: "A creaking door"}))
  assert.equal(v.step, "generate"); assert.equal(v.inputs.prior.run, v.inputs.run)
  v = done(v, {takes: [{take: 1, file: "a.wav"}]})
  assert.equal(v.step, "shape"); assert.deepEqual(v.inputs.prior, {takes: [{take: 1, file: "a.wav"}]})
  v = done(v, {reason: "needs more wood"}, "new-take")
  assert.equal(v.step, "generate"); assert.equal(v.inputs.prior.reason, "needs more wood")
  // sound-effect, supplied start
  v = pipe("start", "jam/sound-effect", "--start", "supplied", "--input", JSON.stringify({subject: "door-slam", brief: "A slam", file: "in/door.wav", source: "Sam", license: "own"}))
  assert.equal(v.step, "add")
  v = done(v, {takes: [{take: 1}], origin: "x/origin.md"})
  assert.equal(v.step, "shape"); assert.equal(v.inputs.prior.origin, "x/origin.md")
  // voice-lines, speak start
  v = pipe("start", "jam/voice-lines", "--start", "speak", "--input", JSON.stringify({subject: "intro-lines", brief: "Intro", script: "intro"}))
  assert.equal(v.step, "voices")
  v = done(v, {lines: []})
  assert.equal(v.step, "speak"); assert.deepEqual(v.inputs.lines, [])
  v = done(v, {takes: [{line: "intro/a", take: 1}]})
  assert.equal(v.step, "settle")
  v = done(v, {lines: ["intro/a"]}, "respeak")
  assert.equal(v.step, "voices"); assert.deepEqual(v.inputs.prior.lines, ["intro/a"])
  v = done(v, {lines: ["intro/a"]})
  assert.equal(v.step, "speak"); assert.deepEqual(v.inputs.lines, ["intro/a"])
  // voice-lines, recorded start
  v = pipe("start", "jam/voice-lines", "--start", "recorded", "--input", JSON.stringify({subject: "outro-lines", brief: "Outro", script: "intro", recordings: [{line: "intro/a", file: "in/door.wav"}], source: "Sam", license: "own"}))
  assert.equal(v.step, "add")
  v = done(v, {takes: [{line: "intro/a", take: 1}], origin: "x/origin.md"})
  assert.equal(v.step, "settle"); assert.equal(v.inputs.prior.origin, "x/origin.md")
  // provider-test passes the job id to the record step
  v = pipe("start", "jam/provider-test", "--input", JSON.stringify({subject: "probe-1", provider: "meshy", operation: "test", authorized: "fixture"}))
  assert.equal(v.step, "probe")
  v = done(v, {}, "ready"); assert.equal(v.step, "job")
  v = done(v, {job: "j1"}, "succeeded"); assert.deepEqual([v.step, v.inputs.job], ["record", "j1"])
})
