// Review snapshots: where a submitted file's bytes live when Git does not hold them, how a copy
// this machine lacks reads, and when a copy is let go. Every test runs against a real temporary
// Git repository; the store is inside its common directory, never under .catalog.
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { test } from "node:test"
import { cleanup, git, open, png, read, snapshotFile, standardProject, storedSnapshots, tmp, W, write } from "./helpers.ts"
import { startServer } from "./server.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const helm = { kind: "unit", id: "armor/helm" }
const DAY = 24 * 60 * 60 * 1000
const ABSENT = "the submitted file is not on this machine"

/** A project whose helm icon has uncommitted bytes, optionally with `review.keepSnapshotsDays`. */
const project = async (keepSnapshotsDays?: number): Promise<string> => {
  const dir = await standardProject()
  if (keepSnapshotsDays !== undefined) {
    write(dir, "catalog.config.json", { version: 3, plugins: ["manifest"], review: { resolver: "latest", keepSnapshotsDays } })
    git(dir, "commit", "-qam", "keep snapshots")
  }
  write(dir, "art/helm.png", png(4, 4, [1, 2, 3, 255]))
  return dir
}

/** Submit the helm's icon; its stored name and the review. */
const submitIcon = async (app: Any, extra: Record<string, unknown> = {}) => {
  const { submission } = await W(app)("review.submit", { ...extra, items: [{ target: helm, parts: ["icon"] }] })
  const review = await app.run("review.get", { submission: submission.id })
  const leaf = review.items[0].parts[0].leaves[0]
  return { id: submission.id as string, item: review.items[0].id as string, leaf, name: `${leaf.sha256}.png` }
}
const iconOf = async (app: Any, id: string) => (await app.run("review.get", { submission: id })).items[0].parts[0].leaves[0]
const releaseRecord = (dir: string, sha256: string): string => join(dirname(dirname(snapshotFile(dir, "00"))), "released", `${sha256}.json`)
const files = (dir: string): Array<string> => readdirSync(dir, { recursive: true }).map(String)
/** Move a submission's decisions (or its withdrawal) back in time, as if made `days` ago. */
const age = (dir: string, submission: string, days: number): void => {
  const at = new Date(Date.now() - days * DAY).toISOString()
  const folder = join(dir, ".catalog/reviews", submission)
  const record = read(dir, `.catalog/reviews/${submission}/submission.json`)
  if (record.withdrawn) write(dir, `.catalog/reviews/${submission}/submission.json`, { ...record, withdrawn: { ...record.withdrawn, at } })
  if (!existsSync(join(folder, "decisions"))) return
  for (const name of readdirSync(join(folder, "decisions"))) {
    const decision = read(dir, `.catalog/reviews/${submission}/decisions/${name}`)
    write(dir, `.catalog/reviews/${submission}/decisions/${name}`, { ...decision, at })
  }
}

test("a stored snapshot lives in the clone's Git directory, outside .catalog, and every worktree of the clone reads it", async () => {
  const dir = await project()
  const app = await open(dir)
  const icon = await submitIcon(app)
  assert.equal(icon.leaf.storage, "local")
  assert.ok(snapshotFile(dir, icon.name).startsWith(join(dir, ".git", "jam", "catalog-snapshots")))
  assert.deepEqual(storedSnapshots(dir), [icon.name])
  assert.deepEqual(files(join(dir, ".catalog")).filter((path) => path.endsWith(".png")), [], "nothing under .catalog holds a submitted file")
  const record = read(dir, `.catalog/reviews/${icon.id}/submission.json`)
  assert.deepEqual(record.items[0].parts[0].snapshot.ref, { snapshot: icon.name })
  assert.equal(typeof record.items[0].definition.value, "object", "the definition is inline")

  // Another worktree gets the records through Git and reads the bytes from the shared store.
  git(dir, "add", ".catalog")
  git(dir, "commit", "-qm", "submit")
  const other = join(tmp("cc-worktree-"), "wt")
  git(dir, "worktree", "add", "-q", "-b", "other", other)
  const otherApp = await open(other)
  const there = await iconOf(otherApp, icon.id)
  assert.deepEqual([there.status, there.sha256], ["ok", icon.leaf.sha256])
  assert.equal((await otherApp.snapshotMedia(icon.id, icon.item, "icon", "")).sha256, icon.leaf.sha256)
  assert.notEqual(readFileSync(join(other, "art/helm.png")).toString("hex"), Buffer.from(png(4, 4, [1, 2, 3, 255])).toString("hex"), "that worktree's own file is the committed one")
  git(dir, "worktree", "remove", "--force", other)
  cleanup(dir)
})

test("a stored snapshot this machine lacks is absent, which is not a problem; when HEAD holds its bytes it reads from there", async () => {
  const dir = await project()
  const app = await open(dir)
  const icon = await submitIcon(app)
  unlinkSync(snapshotFile(dir, icon.name))
  const absent = await iconOf(app, icon.id)
  assert.deepEqual([absent.status, absent.error], ["absent", ABSENT])
  assert.deepEqual((await app.run("problems", {})).problems, [])
  const doctor = await app.run("doctor", {})
  assert.ok(!JSON.stringify(doctor).includes(ABSENT), "doctor does not list an absent snapshot")
  await assert.rejects(app.snapshotMedia(icon.id, icon.item, "icon", ""))
  // The same bytes committed at the file's path: read from HEAD, verified.
  git(dir, "add", "art/helm.png")
  git(dir, "commit", "-qm", "the submitted icon")
  const fromHead = await iconOf(app, icon.id)
  assert.equal(fromHead.status, "ok")
  assert.equal((await app.snapshotMedia(icon.id, icon.item, "icon", "")).sha256, icon.leaf.sha256)
  // Other bytes at HEAD are never taken for it.
  write(dir, "art/helm.png", png(4, 4, [9, 9, 9, 255]))
  git(dir, "commit", "-qam", "recolour")
  assert.equal((await iconOf(app, icon.id)).status, "absent")
  cleanup(dir)
})

test("release (a): once no open review uses a copy and HEAD holds its bytes, the copy goes and a release record keeps it readable", async () => {
  const dir = await project()
  const app = await open(dir)
  const icon = await submitIcon(app)
  git(dir, "add", "art/helm.png")
  git(dir, "commit", "-qm", "the submitted icon")
  const blob = git(dir, "rev-parse", "HEAD:art/helm.png").trim()
  const head = git(dir, "rev-parse", "HEAD").trim()
  // Open: committed bytes alone do not let it go.
  assert.equal((await W(app)("doctor.fix", {})).summary.fixed, 0)
  assert.deepEqual(storedSnapshots(dir), [icon.name], "an open review keeps its copy")
  await W(app)("review.decide", { submission: icon.id, item: icon.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [], "deciding it lets the copy go")
  assert.deepEqual(JSON.parse(readFileSync(releaseRecord(dir, icon.leaf.sha256), "utf8")), { commit: head, path: "art/helm.png", blob })
  // The file changes at HEAD; the release record still names the blob with the submitted bytes.
  write(dir, "art/helm.png", png(4, 4, [9, 9, 9, 255]))
  git(dir, "commit", "-qam", "recolour")
  const later = await iconOf(app, icon.id)
  assert.deepEqual([later.status, later.sha256], ["ok", icon.leaf.sha256])
  assert.equal((await app.snapshotMedia(icon.id, icon.item, "icon", "")).sha256, icon.leaf.sha256)
  cleanup(dir)
})

test("release (b): a copy goes once every submission using it is replaced by a later one that is all decided", async () => {
  const dir = await project()
  const app = await open(dir)
  const first = await submitIcon(app)
  write(dir, "art/helm.png", png(4, 4, [4, 5, 6, 255]))
  const second = await submitIcon(app, { supersedes: first.id })
  assert.deepEqual(storedSnapshots(dir), [first.name, second.name].sort(), "the replacement is undecided: both copies stay")
  await W(app)("review.decide", { submission: second.id, item: second.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [second.name], "the replaced submission's copy goes; the decided one is kept for now")
  assert.equal((await iconOf(app, first.id)).status, "absent")
  assert.equal(existsSync(releaseRecord(dir, first.leaf.sha256)), false, "Git never held it, so nothing records a release")
  cleanup(dir)
})

test("release (c): a copy goes once every submission using it was decided or withdrawn more than review.keepSnapshotsDays ago", async () => {
  const dir = await project(10)
  const app = await open(dir)
  const decided = await submitIcon(app)
  await W(app)("review.decide", { submission: decided.id, item: decided.item, whole: "changes" })
  write(dir, "art/helm.png", png(4, 4, [4, 5, 6, 255]))
  const withdrawn = await submitIcon(app)
  await W(app)("review.withdraw", { submission: withdrawn.id, reason: "wrong file" })
  assert.deepEqual(storedSnapshots(dir), [decided.name, withdrawn.name].sort(), "settled today: both are kept")
  // Doctor reports what it would let go, with the bytes, as information only.
  age(dir, decided.id, 11)
  age(dir, withdrawn.id, 9)
  const report = await app.run("doctor", {})
  const snapshots = report.checks.find((check: Any) => check.name === "snapshots").problems
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].severity, "info")
  assert.match(snapshots[0].message, /^1 copy of submitted files \(\d+ B\) on this machine can be released/)
  assert.deepEqual(storedSnapshots(dir), [decided.name, withdrawn.name].sort(), "doctor without --fix changes nothing")
  const fixed = await W(app)("doctor.fix", {})
  assert.equal(fixed.summary.fixed, 1)
  assert.deepEqual(storedSnapshots(dir), [withdrawn.name], "only the copy settled more than 10 days ago goes")
  assert.equal((await iconOf(app, decided.id)).status, "absent")
  assert.equal((await W(app)("doctor.fix", {})).summary.fixed, 0, "release is idempotent")
  age(dir, withdrawn.id, 11)
  await W(app)("doctor.fix", {})
  assert.deepEqual(storedSnapshots(dir), [])
  cleanup(dir)
})

test("release (c) with keepSnapshotsDays 0: decided is released at once, while an open submission using the same bytes keeps them", async () => {
  const dir = await project(0)
  const app = await open(dir)
  const decided = await submitIcon(app)
  const open1 = await submitIcon(app)
  assert.equal(open1.name, decided.name, "both submissions use one stored copy")
  await W(app)("review.decide", { submission: decided.id, item: decided.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [decided.name], "an open submission uses it")
  await W(app)("review.decide", { submission: open1.id, item: open1.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [], "decided everywhere: released at once")
  cleanup(dir)
})

test("an open submission in another worktree keeps the copy it uses", async () => {
  const dir = await project(0)
  const other = join(tmp("cc-worktree-"), "wt")
  git(dir, "worktree", "add", "-q", "-b", "other", other)
  write(other, "art/helm.png", png(4, 4, [1, 2, 3, 255]))
  const otherApp = await open(other)
  const there = await submitIcon(otherApp)
  // Here, the same bytes are submitted and decided: the copy is shared, and the other worktree still waits on it.
  const app = await open(dir)
  const here = await submitIcon(app)
  assert.equal(here.name, there.name)
  await W(app)("review.decide", { submission: here.id, item: here.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [here.name])
  assert.equal((await iconOf(otherApp, there.id)).status, "ok")
  git(dir, "worktree", "remove", "--force", other)
  cleanup(dir)
})

test("an item another worktree decided only part by part still keeps its copy", async () => {
  const dir = await project(0)
  const other = join(tmp("cc-worktree-"), "wt")
  git(dir, "worktree", "add", "-q", "-b", "other", other)
  write(other, "art/helm.png", png(4, 4, [1, 2, 3, 255]))
  const otherApp = await open(other)
  const { submission } = await W(otherApp)("review.submit", { items: [{ target: helm, parts: ["icon", "attributes"] }] })
  const item = (await otherApp.run("review.get", { submission: submission.id })).items[0].id
  await W(otherApp)("review.decide", { submission: submission.id, item, verdicts: { attributes: "approved" } })
  const app = await open(dir)
  const here = await submitIcon(app)
  await W(app)("review.decide", { submission: here.id, item: here.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [here.name], "the icon there is still undecided")
  git(dir, "worktree", "remove", "--force", other)
  cleanup(dir)
})

test("the server lets settled copies go when it starts", async () => {
  const dir = await project(10)
  const app = await open(dir)
  const icon = await submitIcon(app)
  await W(app)("review.decide", { submission: icon.id, item: icon.item, whole: "approved" })
  assert.deepEqual(storedSnapshots(dir), [icon.name], "decided today: kept for 10 days")
  age(dir, icon.id, 11)
  const server = await startServer(dir)
  try {
    for (let i = 0; i < 100 && storedSnapshots(dir).length > 0; i++) await sleep(50)
    assert.deepEqual(storedSnapshots(dir), [])
  } finally {
    await server.close()
    cleanup(dir)
  }
})
