// The page is never left blank: while it starts it says it is loading, and when its code cannot
// load, the server does not answer or the application crashes, it says so and offers a reload.
import assert from "node:assert/strict"
import test from "node:test"
import { cleanup, standardProject } from "./helpers.ts"
import { browserOrSkip, newPage, screenshots, startServer, type TestServer } from "./server.ts"

const { shot } = screenshots(import.meta.url)

test("a page that cannot start shows why and a Reload button instead of a blank screen", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const { browser } = found
  let server: TestServer | undefined
  let dir: string | undefined
  try {
    dir = await standardProject()
    server = await startServer(dir)

    // One of the page's modules fails to load (a dropped connection on a slow link).
    const lost = await newPage(browser)
    await lost.route("**/vendor/marked/**", (route) => route.abort())
    await lost.goto(server.url)
    const lostAlert = lost.getByRole("alert")
    await lostAlert.waitFor()
    assert.match(await lostAlert.innerText(), /could not load/i)
    assert.equal(await lost.getByRole("button", { name: "Reload" }).count(), 1)
    await shot(lost, "module-failed")
    await lost.close()

    // The server has not answered yet: the page says it is loading.
    const slow = await newPage(browser)
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await slow.route("**/api/run/summary", async (route) => { await held; await route.continue() })
    await slow.goto(server.url)
    const starting = slow.getByRole("status").filter({ hasText: "Loading the catalog" })
    await starting.waitFor()
    release()
    await slow.locator(".app").waitFor()
    assert.equal(await starting.count(), 0)
    assert.deepEqual(slow.errors, [])
    await slow.close()

    // The navigation, outside any view, fails to render.
    const crashed = await newPage(browser)
    await crashed.route("**/api/run/summary", async (route) => {
      const response = await route.fetch()
      const { counts: _counts, ...summary } = await response.json()
      await route.fulfill({ response, json: summary })
    })
    await crashed.goto(server.url)
    const crashAlert = crashed.getByRole("alert")
    await crashAlert.waitFor()
    assert.match(await crashAlert.innerText(), /stopped/i)
    assert.equal(await crashed.getByRole("button", { name: "Reload" }).count(), 1)
    await shot(crashed, "render-crashed")
    await crashed.close()
  } finally {
    await browser.close()
    await server?.close()
    if (dir) cleanup(dir)
  }
})

test("reviews open without 3D dependencies and survive a dropped startup read", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const dir = await standardProject()
  const server = await startServer(dir)
  try {
    const page = await newPage(found.browser, { viewport: { width: 400, height: 800 } })
    const calls: string[] = []
    page.on("request", (req) => calls.push(new URL(req.url()).pathname))
    await page.route("**/vendor/three*/**", (route) => route.abort())
    await page.route("**/api/run/summary", (route) => route.abort(), { times: 1 })
    await page.goto(server.url + "#/reviews")
    await page.locator(".app, .boot [role=alert]").first().waitFor()
    assert.deepEqual(calls.filter((path) => path.startsWith("/vendor/three")), [])
    await page.locator(".app").waitFor({ timeout: 3000 })
    assert.equal(calls.filter((path) => path.endsWith("/summary")).length, 2)
    assert.deepEqual(page.errors, [])
  } finally {
    await found.browser.close()
    await server.close()
    cleanup(dir)
  }
})

test("a hung summary poll is bounded and polling can resume", async (t) => {
  const found = await browserOrSkip()
  if ("skip" in found) return t.skip(found.skip)
  const dir = await standardProject()
  const server = await startServer(dir)
  try {
    const page = await newPage(found.browser)
    await page.goto(server.url + "#/reviews")
    await page.locator(".app").waitFor()
    // Shorten the next deadline and stall that request until the browser aborts it.
    const count = await page.evaluate(async () => {
      const timeout = AbortSignal.timeout
      const fetch = window.fetch
      let polls = 0
      AbortSignal.timeout = () => timeout(50)
      window.fetch = (url, init) => {
        if (!String(url).endsWith("/summary")) return fetch(url, init)
        polls++
        return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timeout"))))
      }
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
      window.fetch = fetch
      AbortSignal.timeout = timeout
      return polls
    })
    assert.equal(count, 1)
    const offline = page.getByText("The catalog server is not responding.", { exact: false })
    await offline.waitFor({ timeout: 3000 })
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
    await offline.waitFor({ state: "hidden", timeout: 5000 })
  } finally {
    await found.browser.close()
    await server.close()
    cleanup(dir)
  }
})
