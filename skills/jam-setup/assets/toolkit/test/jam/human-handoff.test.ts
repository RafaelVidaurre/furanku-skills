import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { browserOrSkip, newPage } from "../catalog/server.ts"
import { catalogProject } from "./catalog-support.ts"
import { png, TOOLKIT, write } from "./fixtures.ts"

test("a human decision in the catalog continues the exact visit across a catalog restart", { timeout: 180_000 }, async (t) => {
  const available = await browserOrSkip()
  if ("skip" in available) return t.skip(available.skip)
  const { browser } = available
  t.after(() => browser.close())
  const root = catalogProject()
  const executable = join(TOOLKIT, "jam.mjs")
  const launch = (...args: string[]) =>
    spawnSync(process.execPath, [executable, ...args, "--json"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        JAM_ROOT: root,
        JAM_NO_INSTALL: "1",
        XDG_STATE_HOME: join(root, "local-state"),
        OVERMAIND_STATE_DIR: join(root, "local-state", "runs"),
        OVERMAIND_VIEWER_ORIGIN: "https://workflow.example"
      }
    })
  const run = (...args: string[]) => {
    const reply = launch(...args)
    assert.equal(reply.status, 0, reply.stderr || reply.stdout)
    return JSON.parse(reply.stdout)
  }
  write(root, "tools/jam/jam.mjs", `await import(${JSON.stringify(pathToFileURL(executable).href)})\n`)
  for (const file of ["overmaind-extension.json", "workflows/perform-and-publish.md"])
    write(root, "tools/jam/" + file, readFileSync(join(TOOLKIT, file)))
  run("recipe", "workflow", "image")
  run("run", "start", "image", "sample", "--brief-text", "A concept to review", "--human", "concept")
  const first = run("pipeline", "start", "jam/image", "--input", JSON.stringify({ run: "sample:1" }))
  write(root, "work/.scratch/image.png", png(16, 16))
  run("run", "record", "sample:1", "concept", "--file", "work/.scratch/image.png", "--tool", "fixture", "--note", "Candidate")
  const visit = run("pipeline", "done", first.run, first.visit, "--claim", first.claim)
  assert.equal(visit.inputs.evidence.action, "review")
  assert.notEqual(launch("pipeline", "review", first.run, visit.visit, "--claim", "wrong").status, 0)
  t.after(() => {
    launch("catalog", "stop")
  })
  const bound = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  assert.ok(bound.url.includes(bound.submission))
  const again = run("pipeline", "review", first.run, visit.visit, "--claim", visit.claim)
  assert.equal(again.submission, bound.submission)
  assert.equal(run("pipeline", "review-watch", first.run, visit.visit, "--seconds", "0").status, "waiting")
  run("catalog", "stop")
  const restarted = run("catalog", "open")
  const page = await newPage(browser, { viewport: { width: 414, height: 896 } })
  await page.goto(new URL(new URL(bound.url).hash, restarted.url).href)
  await page.getByText("Your decision will continue the workflow.").waitFor()
  await page.getByRole("button", { name: "Reject", exact: true }).click()
  await page.getByRole("textbox", { name: "Comment", exact: true }).fill("Make the lid taller")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await page.getByText("Workflow continued to revision of Concept image.").waitFor({ timeout: 60_000 })
  assert.equal(
    await page.getByRole("link", { name: "Open workflow" }).getAttribute("href"),
    "https://workflow.example/#/run/" + first.run
  )
  const next = run("pipeline", "review-watch", first.run, visit.visit, "--seconds", "0")
  assert.equal(next.inputs.evidence.step.state, "rejected")
  assert.match(JSON.stringify(next.inputs.evidence), /Make the lid taller/)
  assert.notEqual(next.visit, visit.visit)
  assert.deepEqual(page.errors, [])
})
