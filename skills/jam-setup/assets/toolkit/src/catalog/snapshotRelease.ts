// Which stored snapshots a checkout's submissions still need. A snapshot is what a person was
// shown when they decided; once nothing waits on it, the copy can go. These rules are pure: they
// read one projection and never touch a file (see `Snapshots.release`, which acts on them).
import { isRecord } from "../kernel/hash.ts"
import type { SubmissionRecord } from "./model/types.ts"
import type { Projection } from "./Projection.ts"
import { itemState } from "./queries/review.ts"
import { replacedBy } from "./queries/reviews.ts"
import { SNAPSHOT_NAME } from "./records/layout.ts"

const DAY_MS = 24 * 60 * 60 * 1000

/** Every stored snapshot a record names, with the project paths it was frozen from. */
export const storedSnapshots = (value: unknown, into: Map<string, Set<string>> = new Map()): Map<string, Set<string>> => {
  if (Array.isArray(value)) {
    for (const entry of value) storedSnapshots(entry, into)
  } else if (isRecord(value)) {
    const ref = value["ref"]
    const name = isRecord(ref) ? ref["snapshot"] : undefined
    if (typeof name === "string" && SNAPSHOT_NAME.test(name)) {
      const paths = into.get(name) ?? new Set<string>()
      if (typeof value["path"] === "string") paths.add(value["path"])
      into.set(name, paths)
    }
    for (const entry of Object.values(value)) storedSnapshots(entry, into)
  }
  return into
}

/** Every item decided, as the review page presents the submission. */
const allDecided = (p: Projection, record: SubmissionRecord): boolean => {
  const submission = p.policy.presentSubmission(record)
  return submission.items.every((item) => itemState(p, submission, item).summary.undecided === 0)
}

/** Waiting on a person: not withdrawn, not replaced, and some item still undecided. */
export const isOpen = (p: Projection, submission: SubmissionRecord): boolean =>
  !submission.withdrawn && replacedBy(p, submission.id) === null && !allDecided(p, submission)

/** Replaced (directly or down its `supersedes` chain) by a submission whose every item is decided. */
const supersededByDecided = (p: Projection, submission: SubmissionRecord): boolean => {
  const byId = new Map(p.records.submission.map((record) => [record.id, record]))
  const seen = new Set<string>([submission.id])
  for (let next = replacedBy(p, submission.id); next !== null && !seen.has(next); next = replacedBy(p, next)) {
    seen.add(next)
    const later = byId.get(next)
    if (later && !later.withdrawn && allDecided(p, later)) return true
  }
  return false
}

/** When the submission stopped waiting: withdrawn, or its last decision once every item is decided. */
const settledAt = (p: Projection, submission: SubmissionRecord): number | null => {
  if (submission.withdrawn) return Date.parse(submission.withdrawn.at)
  if (!allDecided(p, submission)) return null
  const times = submission.items.flatMap((item) => (p.decisionsByItem.get(item.id) ?? []).map((decision) => Date.parse(decision.editedAt ?? decision.at)))
  return times.length === 0 ? Date.parse(submission.at) : Math.max(...times)
}

export type SettledBy = "superseded" | "decided"

export interface Candidate {
  readonly name: string
  readonly sha256: string
  /** The project paths it was frozen from: where Git may hold the same bytes. */
  readonly paths: ReadonlyArray<string>
  /** Why every submission using it is done with it, or null when only Git holding it can release it. */
  readonly settled: SettledBy | null
}

/** These submissions and every one they replaced, down their `supersedes` chains. */
const withReplaced = (p: Projection, scope: ReadonlySet<string>): ReadonlySet<string> => {
  const byId = new Map(p.records.submission.map((record) => [record.id, record]))
  const out = new Set<string>()
  for (const id of scope) {
    for (let next: string | null | undefined = id; next && !out.has(next); next = byId.get(next)?.supersedes) out.add(next)
  }
  return out
}

/**
 * The stored snapshots that no open submission uses, among those the `scope` submissions and the
 * ones they replaced use (all of them without a scope). A snapshot whose every user was replaced by a decided submission, or
 * stopped waiting more than `keepDays` days before `now`, is settled; any other candidate is
 * released only when Git holds its bytes.
 */
export const releaseCandidates = (p: Projection, now: number, keepDays: number, scope: ReadonlySet<string> | null): ReadonlyArray<Candidate> => {
  const users = new Map<string, Array<SubmissionRecord>>()
  const paths = new Map<string, Set<string>>()
  for (const submission of p.records.submission) {
    for (const [name, frozenFrom] of storedSnapshots(submission)) {
      users.set(name, [...(users.get(name) ?? []), submission])
      paths.set(name, new Set([...(paths.get(name) ?? []), ...frozenFrom]))
    }
  }
  const settledOf = (submission: SubmissionRecord): SettledBy | null => {
    if (supersededByDecided(p, submission)) return "superseded"
    const at = settledAt(p, submission)
    return at !== null && now - at >= keepDays * DAY_MS ? "decided" : null
  }
  const scoped = scope === null ? null : withReplaced(p, scope)
  const out: Array<Candidate> = []
  for (const [name, using] of users) {
    if (scoped !== null && !using.some((submission) => scoped.has(submission.id))) continue
    if (using.some((submission) => isOpen(p, submission))) continue
    const reasons = using.map(settledOf)
    const settled = reasons.every((reason) => reason !== null) ? (reasons.includes("decided") ? "decided" : "superseded") : null
    out.push({ name, sha256: SNAPSHOT_NAME.exec(name)![1]!, paths: [...(paths.get(name) ?? [])].sort(), settled })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1))
}
