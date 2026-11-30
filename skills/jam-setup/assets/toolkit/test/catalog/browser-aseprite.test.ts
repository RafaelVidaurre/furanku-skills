// Aseprite files are an optional media kind: a project that links them gets cards and a player
// decoded from the file itself, one clip per tag, with no export step and no other program.
import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { test } from "node:test"
import { aseprite, cleanup, makeProject, open, png } from "./helpers.ts"
import { browserOrSkip, startServer } from "./server.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const OUT = "test-output/browser/browser-aseprite"
const types = { creature: { label: "Creature", plural: "Creatures", thumb: "art", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image", "aseprite"] }] } }

test("an Aseprite file is recognised by its bytes, and its card names the tag the link asks for", async () => {
  const dir = await makeProject({
    assets: { "art/slime.aseprite": aseprite({ tags: [{ name: "idle", from: 0, to: 0 }] }), "art/fake.aseprite": png(4, 4) },
    extra: { types },
    units: [
      { id: "creature/slime", type: "creature", name: "Slime", links: [{ role: "art", asset: "art/slime.aseprite", meta: { tag: "hop" } }] },
      { id: "creature/fake", type: "creature", name: "Fake", links: [{ role: "art", asset: "art/fake.aseprite" }] }
    ]
  })
  try {
    const app = await open(dir)
    const found = await app.run("unit.search", {})
    const thumb = (id: string) => found.units.find((unit: Any) => unit.id === id).thumb
    assert.deepEqual([thumb("creature/slime").kind, thumb("creature/slime").state, thumb("creature/slime").tag], ["aseprite", "ok", "hop"])
    assert.equal(thumb("creature/fake").state, "invalid", "a file is a sprite by its bytes, not its name")
  } finally {
    cleanup(dir)
  }
})

test("the page decodes an Aseprite file: the card is the idle tag's first frame, and the player plays its tags", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const dir = await makeProject({
    assets: { "art/slime.aseprite": aseprite({ frames: [[255, 0, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]], tags: [{ name: "hop", from: 0, to: 0 }, { name: "idle", from: 1, to: 2 }] }) },
    extra: { types },
    units: [{ id: "creature/slime", type: "creature", name: "Slime", links: [{ role: "art", asset: "art/slime.aseprite" }] }]
  })
  const s = await startServer(dir)
  mkdirSync(OUT, { recursive: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    const errors: Array<string> = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.goto(s.url)
    const card = page.getByRole("listitem").filter({ hasText: "Slime" }).locator("canvas")
    await card.waitFor()
    await page.waitForFunction(() => { const c = document.querySelector("[role=listitem] canvas") as HTMLCanvasElement | null; return !!c && c.width > 0 && c.width === c.height })
    // The thumbnail shows idle's first frame (blue), with the hidden green layer over it left out.
    const center = await card.evaluate((c) => { const k = c as HTMLCanvasElement; return [...k.getContext("2d")!.getImageData(k.width >> 1, k.height >> 1, 1, 1).data] })
    assert.deepEqual(center, [0, 0, 255, 255])
    await page.screenshot({ path: `${OUT}/card.png` })

    const opened = await s.viewer("viewer.open", { target: { kind: "unit", id: "creature/slime" } })
    const state = (r: Any) => r.state.viewer
    assert.deepEqual([state(opened).kind, state(opened).status, state(opened).animation.clip, state(opened).animation.clips, state(opened).sheet.frames], ["aseprite", "ready", "idle", ["hop", "idle", "All frames"], 2])
    const second = await s.viewer("viewer.control", { animation: { frame: 1, playing: false } })
    assert.deepEqual([state(second).animation.frame, state(second).animation.playing], [1, false])
    const hop = await s.viewer("viewer.control", { animation: { clip: "hop", playing: false } })
    assert.deepEqual([state(hop).animation.clip, state(hop).sheet.frames], ["hop", 1])
    const missing = await s.viewer("viewer.control", { animation: { clip: "fly" } }).then(() => null, (e: Any) => e)
    assert.match(String(missing?.message), /no clip "fly"; clips: hop, idle, All frames/)
    const shot = await s.viewer("viewer.capture", {})
    assert.match(shot.renderer, /^catalog Aseprite player/)
    await s.viewer("viewer.close", {})

    await page.goto(`${s.url}#/main/u/creature%2Fslime`)
    await page.getByRole("combobox", { name: "Animation" }).waitFor()
    assert.deepEqual(await page.getByRole("combobox", { name: "Animation" }).locator("option").allInnerTexts(), ["hop", "idle", "All frames"])
    await page.screenshot({ path: `${OUT}/player.png` })
    assert.deepEqual(errors, [])
    await page.close()
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})

test("a link's excludeLayers leaves out the project's backdrop layers; a tag covering every frame needs no All frames; mixed frame lengths read in ms", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  const sprite = aseprite({ frames: [[0, 0, 255, 255], [0, 0, 200, 255]], durations: [100, 250], tags: [{ name: "idle", from: 0, to: 1 }], second: { name: "_bg", visible: true } })
  const dir = await makeProject({
    assets: { "art/bat.aseprite": sprite },
    extra: { types },
    units: [{ id: "creature/bat", type: "creature", name: "Bat", links: [{ role: "art", asset: "art/bat.aseprite", meta: { excludeLayers: "^_" } }] }]
  })
  const s = await startServer(dir)
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    await page.goto(s.url)
    const card = page.getByRole("listitem").filter({ hasText: "Bat" }).locator("canvas")
    await card.waitFor()
    await page.waitForFunction(() => { const c = document.querySelector("[role=listitem] canvas") as HTMLCanvasElement | null; return !!c && c.width > 0 })
    const center = await card.evaluate((c) => { const k = c as HTMLCanvasElement; return [...k.getContext("2d")!.getImageData(k.width >> 1, k.height >> 1, 1, 1).data] })
    assert.deepEqual(center, [0, 0, 255, 255], "the green _bg layer is left out of the card")
    const opened = await s.viewer("viewer.open", { target: { kind: "unit", id: "creature/bat" } })
    assert.deepEqual(opened.state.viewer.animation.clips, ["idle"], "idle already plays every frame")
    await page.goto(`${s.url}#/main/u/creature%2Fbat`)
    await page.locator(".sprite-bar").waitFor()
    assert.match(await page.locator(".sprite-bar .tool-readout").innerText(), /^\d \/ 2 · (100|250) ms$/)
    assert.equal(await page.locator(".strip").isVisible(), false, "one file needs no picker under the viewer")
    await page.close()
  } finally {
    await browser.close()
    await s.close()
    cleanup(dir)
  }
})
