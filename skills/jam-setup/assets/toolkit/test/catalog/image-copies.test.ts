// Large images travel as smaller copies: `?w=` on a media address answers with a copy that wide,
// made once and kept, carrying the original's size; anything that has no copy is answered as it
// is. Text answers travel gzipped to a client that takes it.
import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { gunzipSync } from "node:zlib"
import jpeg from "jpeg-js"
import { PNG } from "pngjs"
import { cleanup, makeProject, png, W } from "./helpers.ts"
import { post, raw, startServer } from "./server.ts"

const asset = (id: string, w?: number): string => `/media/asset/${encodeURIComponent(id)}${w ? `?w=${w}` : ""}`

test("a media address with ?w= answers with a copy that wide, kept for the next request; anything without one is answered as it is", async () => {
  // A ramp from black to red, so the copy's colours can be checked where they should land.
  const wide = png(3000, 40, (x) => [Math.round((x / 2999) * 255), 0, 0, 255])
  // Left half fully transparent black, right half opaque white: the copy's edge must not turn grey.
  const glass = png(1200, 20, (x) => (x < 601 ? [0, 0, 0, 0] : [255, 255, 255, 255]))
  const small = png(100, 50, [10, 200, 10, 255])
  const dir = await makeProject({
    assets: { "art/wide.png": wide, "art/glass.png": glass, "art/small.png": small },
    units: ["wide", "glass", "small"].map((id) => ({ id, type: "still", name: id, links: [{ role: "art", asset: `art/${id}.png` }] })),
    extra: { types: { still: { label: "Still", fields: [], roles: [{ key: "art", label: "Art", mediaKinds: ["image"] }] } } }
  })
  const s = await startServer(dir)
  try {
    const copy = await raw(s.port, { path: asset("art/wide.png", 1024) })
    assert.equal(copy.status, 200)
    assert.equal(copy.headers["content-type"], "image/jpeg")
    assert.equal(copy.headers["x-source-size"], "3000x40")
    assert.match(String(copy.headers["content-security-policy"]), /sandbox/)
    const decoded = jpeg.decode(copy.body, { useTArray: true, formatAsRGBA: true })
    assert.deepEqual([decoded.width, decoded.height], [1024, 14])
    const red = (x: number) => decoded.data[(7 * 1024 + x) * 4]!
    assert.ok(red(0) < 12 && Math.abs(red(512) - 128) < 12 && red(1023) > 243, `${red(0)} ${red(512)} ${red(1023)}`)
    // Kept: the second answer is the same copy, read back rather than made again.
    const kept = join(dir, ".catalog", ".local", "media-copies")
    assert.ok(readdirSync(kept).some((name) => name.endsWith("-w1024.img")))
    assert.deepEqual((await raw(s.port, { path: asset("art/wide.png", 1024) })).body, copy.body)

    // With transparency the copy stays a PNG, and colour is weighted by opacity at the edge.
    const clear = await raw(s.port, { path: asset("art/glass.png", 256) })
    assert.equal(clear.headers["content-type"], "image/png")
    const image = PNG.sync.read(clear.body)
    assert.equal(image.width, 256)
    const pixel = (x: number) => Array.from(image.data.subarray((2 * 256 + x) * 4, (2 * 256 + x) * 4 + 4))
    assert.deepEqual([pixel(10)[3], pixel(250)], [0, [255, 255, 255, 255]])
    const edge = pixel(128)
    assert.ok(edge[3]! > 0 && edge[3]! < 255 && edge[0] === 255, `edge ${edge}`)

    // No copy: a width that is not offered, an image no wider than asked, or no width at all.
    for (const path of [asset("art/wide.png", 999), asset("art/small.png", 256), asset("art/wide.png")]) {
      const answer = await raw(s.port, { path })
      assert.equal(answer.headers["content-type"], "image/png", path)
      assert.equal(answer.headers["x-source-size"], undefined, path)
    }
    assert.deepEqual((await raw(s.port, { path: asset("art/small.png", 256) })).body, small)

    // A submitted image has copies too, and they may be kept for good like the original.
    const submitted = await W(s.app)("review.submit", { items: [{ target: { kind: "unit", id: "wide" }, views: [{ part: "art", caption: "Wide" }] }] })
    const leaf = (await s.app.run("review.get", { submission: submitted.submission.id })).items[0].parts[0].leaves[0]
    const frozen = await raw(s.port, { path: `${leaf.url}?w=256` })
    assert.deepEqual([frozen.status, frozen.headers["content-type"], frozen.headers["x-source-size"]], [200, "image/jpeg", "3000x40"])
    assert.match(String(frozen.headers["cache-control"]), /immutable/)
    assert.ok(existsSync(join(kept, `${leaf.sha256}-w256.img`)))
  } finally {
    await s.close()
    cleanup(dir)
  }
})

test("text answers travel gzipped to a client that takes it, and as they are to one that does not", async () => {
  const dir = await makeProject({ units: [] })
  const s = await startServer(dir)
  try {
    const plain = await post(s.port, "schema", { input: {} })
    const zipped = await post(s.port, "schema", { input: {} }, { "accept-encoding": "gzip, br" })
    assert.equal(plain.headers["content-encoding"], undefined)
    assert.equal(zipped.headers["content-encoding"], "gzip")
    assert.equal(zipped.headers.vary, "accept-encoding")
    assert.ok(zipped.body.length < plain.body.length / 2)
    assert.deepEqual(JSON.parse(gunzipSync(zipped.body).toString()), JSON.parse(plain.body.toString()))
    // Small answers are not worth it.
    assert.equal((await raw(s.port, { path: "/api/health", headers: { "accept-encoding": "gzip" } })).headers["content-encoding"], undefined)
  } finally {
    await s.close()
    cleanup(dir)
  }
})
