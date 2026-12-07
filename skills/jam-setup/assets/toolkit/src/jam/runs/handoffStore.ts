// Per-user, per-checkout delivery records. Only the authenticated workflow
// owner supplies a claim; it is erased once the verdict is delivered.
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

export interface Binding {
  routed?: number
  rootRun: string
  visit: string
  claim: string
  attempt: string
  step: string
  record: string
  submission: string
  url: string
  stateDir: string
  publication: string | null
  phase: string
  message: string
  result: string | null
}

function database(root: string, create: boolean, readOnly = false) {
  const identity = createHash("sha256").update(realpathSync(root)).digest("hex")
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "jam", "review-handoffs", identity)
  const path = join(dir, "handoffs.sqlite")
  if (!create && !existsSync(path)) return null
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path, { readOnly })
  db.exec("PRAGMA busy_timeout=5000")
  if (!create) return db
  chmodSync(path, 0o600)
  db.exec(`CREATE TABLE IF NOT EXISTS handoffs (
    rootRun TEXT NOT NULL, visit TEXT NOT NULL, claim TEXT NOT NULL, attempt TEXT NOT NULL,
    step TEXT NOT NULL, record TEXT NOT NULL, submission TEXT NOT NULL, url TEXT NOT NULL,
    stateDir TEXT NOT NULL, publication TEXT, phase TEXT NOT NULL, message TEXT NOT NULL, result TEXT,
    PRIMARY KEY (stateDir,rootRun,visit)
  ); CREATE INDEX IF NOT EXISTS by_submission ON handoffs(submission)`)
  db.exec("BEGIN IMMEDIATE")
  try {
    const columns = db.prepare("PRAGMA table_info(handoffs)").all()
    if (!columns.some(column => column.name === "routed")) db.exec("ALTER TABLE handoffs ADD COLUMN routed INTEGER NOT NULL DEFAULT 0")
    db.exec("COMMIT")
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

export const stateDirectory = () =>
  resolve(process.env.OVERMAIND_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "overmaind"))

export function register(root: string, b: Binding) {
  const db = database(root, true)!
  try {
    db.prepare(
      `INSERT INTO handoffs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(stateDir,rootRun,visit) DO UPDATE SET claim=excluded.claim, url=excluded.url,
      phase=CASE WHEN handoffs.phase='stopped' THEN 'registering' ELSE handoffs.phase END
      WHERE handoffs.attempt=excluded.attempt AND handoffs.step=excluded.step AND handoffs.submission=excluded.submission AND handoffs.record=excluded.record AND handoffs.phase!='advanced'`
    ).run(
      b.rootRun,
      b.visit,
      b.claim,
      b.attempt,
      b.step,
      b.record,
      b.submission,
      b.url,
      b.stateDir,
      b.publication,
      b.phase,
      b.message,
      b.result,
      b.routed ?? 0
    )
    const saved = db
      .prepare("SELECT * FROM handoffs WHERE stateDir=? AND rootRun=? AND visit=?")
      .get(b.stateDir, b.rootRun, b.visit) as unknown as Binding
    if (saved.attempt !== b.attempt || saved.step !== b.step || saved.record !== b.record || saved.submission !== b.submission)
      throw Error("This visit is already linked to a different record")
    return saved
  } finally {
    db.close()
  }
}

export function pending(root: string): Binding[] {
  const db = database(root, false, true)
  if (!db) return []
  try {
    return db
      .prepare("SELECT * FROM handoffs WHERE phase IN ('registering','waiting','delivering')")
      .all() as unknown as Binding[]
  } finally {
    db.close()
  }
}

export function progress(root: string, submission: string) {
  const db = database(root, false, true)
  if (!db) return []
  try {
    const rows = db.prepare("SELECT rootRun,phase AS state,message FROM handoffs WHERE submission=?").all(submission) as {
      rootRun: string
      state: string
      message: string
    }[]
    const setting = process.env.OVERMAIND_VIEWER_ORIGIN
    const origin = setting && URL.canParse(setting) ? new URL(setting) : null
    const usable = origin && ["https:", "http:"].includes(origin.protocol) && setting?.replace(/\/$/, "") === origin.origin
    return rows.map(({ rootRun, ...progress }) => ({
      ...progress,
      ...(usable ? { url: new URL("/#/run/" + encodeURIComponent(rootRun), origin).href } : {})
    }))
  } finally {
    db.close()
  }
}

export function visitProgress(root: string, rootRun: string, visit: string) {
  const db = database(root, false, true)
  if (!db) return undefined
  try {
    return db
      .prepare("SELECT phase AS state, message FROM handoffs WHERE stateDir=? AND rootRun=? AND visit=?")
      .get(stateDirectory(), rootRun, visit) as { state: string; message: string } | undefined
  } finally {
    db.close()
  }
}

export function update(root: string, b: Binding, phase: string, message: string, result = b.result) {
  const db = database(root, false)!
  try {
    return (
      db
        .prepare(
          `UPDATE handoffs SET phase=?,message=?,result=?,claim=CASE WHEN ? IN ('advanced','stopped') THEN '' ELSE claim END
      WHERE stateDir=? AND rootRun=? AND visit=? AND claim=? AND phase=?`
        )
        .run(phase, message, result, phase, b.stateDir, b.rootRun, b.visit, b.claim, b.phase).changes > 0
    )
  } finally {
    db.close()
  }
}
