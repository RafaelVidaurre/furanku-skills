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
