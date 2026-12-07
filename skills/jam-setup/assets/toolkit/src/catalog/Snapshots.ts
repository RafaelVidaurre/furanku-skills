// Review snapshots: the exact bytes a person was shown when asked to decide. Each byte stream is
// identified by its SHA-256 and kept either as a reference to its immutable Git blob (the file was
// committed and unmodified) or as a copy in this machine's snapshot store, outside the checkout.
// A read always verifies the digest and never falls back to what the working tree holds now; a
// copy this machine does not have is read from Git when Git holds exactly those bytes, and is
// otherwise reported absent, which is not a fault of the catalog.
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as fsp from "node:fs/promises"
import * as nodePath from "node:path"
import { asToolError, fail, type ToolError } from "../kernel/errors.ts"
import { type Checkout, Git } from "../kernel/Git.ts"
import { canonical, isRecord, portableProblem, sha256 } from "../kernel/hash.ts"
import { ProjectFiles } from "../kernel/ProjectFiles.ts"
import type { DefinitionSnapshot, LeafSnapshot, SnapshotRef, SubmissionRecord } from "./model/types.ts"
import type { Projection } from "./Projection.ts"
import { ensureLocal } from "./records/files.ts"
import { GIT_SNAPSHOT_STORE, LOCAL_SNAPSHOT_STORE, snapshotName } from "./records/layout.ts"
import { validRef } from "./records/schemas.ts"
import { type Candidate, releaseCandidates, type SettledBy, storedSnapshots } from "./snapshotRelease.ts"
import { openStore, type SnapshotStore } from "./snapshotStore.ts"

const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (\d+)\n?$/

/** The object id a Git LFS pointer file names, when these bytes are one. */
export const lfsPointer = (bytes: Uint8Array): string | null =>
  LFS_POINTER.exec(Buffer.from(bytes.subarray(0, 300)).toString("latin1"))?.[1] ?? null

/** A definition kept in the record: canonical JSON and its digest. */
export const definitionOf = (value: unknown): DefinitionSnapshot => {
  const text = canonical(value)
  return { sha256: sha256(text), value: JSON.parse(text) as unknown }
}

/** Not on this machine: submitted elsewhere, or released here. Not a fault. */
export const ABSENT = "the submitted file is not on this machine"

export type ReadResult =
  | { readonly status: "ok"; readonly bytes: Uint8Array; readonly sha256: string }
  | { readonly status: "absent" | "missing" | "corrupt" | "unavailable"; readonly error: string }

export interface SnapshotStatus {
  readonly status: ReadResult["status"]
  readonly error?: string
}

type GitRef = Extract<SnapshotRef, { git: unknown }>["git"]

/** A file as it was committed: the blob reference that stands for it, and its bytes. */
export interface Committed {
  readonly ref: { readonly git: GitRef }
  readonly bytes: Uint8Array
  readonly sha256: string
}

export interface Released {
  readonly name: string
  readonly size: number
  /** Why it could go: Git holds the bytes, its submissions were replaced by decided ones, or they were decided long enough ago. */
  readonly reason: "committed" | SettledBy
}

export interface ReleaseReport {
  readonly released: ReadonlyArray<Released>
  readonly bytes: number
}

export class Snapshots extends Context.Service<Snapshots, {
  /**
   * Freeze a file whose current SHA-256 is known. Null when its bytes changed while freezing.
   * `full` is the confined absolute path of the project-relative `path`.
   */
  freezeFile(path: string, full: string, expectedSha: string, extension: string, checkout: Checkout): Effect.Effect<SnapshotRef | null, ToolError>
  /**
   * A file as committed at a revision (a commit id, branch or tag), read through the local LFS
   * store for LFS files. Fails `not_found` when the commit or the file at it does not exist.
   */
  committed(revision: string, path: string): Effect.Effect<Committed, ToolError>
  /**
   * The referenced bytes, verified against the expected digest. `path` is where the snapshot was
   * frozen from: a stored copy this machine lacks is read from that file at HEAD when it holds the
   * same bytes. Never fails: a problem is a status.
   */
  readRef(ref: unknown, expectedSha: unknown, path?: unknown): Effect.Effect<ReadResult>
  /** Store verified bytes again under a stored reference this machine lacks (a new submission reuses it). */
  retain(ref: SnapshotRef, bytes: Uint8Array): Effect.Effect<void, ToolError>
  /** Whether a frozen leaf is readable; verified once per place its bytes live. */
  status(leaf: LeafSnapshot): Effect.Effect<SnapshotStatus>
  /**
   * Delete the stored copies no open submission needs any more (see `releaseCandidates`): those
   * Git holds at their path at HEAD, and those whose submissions are settled. `scope` limits it to
   * what these submissions use. The caller holds the reviews lock. `dryRun` deletes nothing.
   */
  release(projection: Effect.Effect<Projection, ToolError>, options?: { readonly scope?: ReadonlyArray<string>; readonly dryRun?: boolean }): Effect.Effect<ReleaseReport, ToolError>
  /** Delete these stored copies unless one of the `remaining` submissions, or an open one in another worktree, uses them. */
  discard(names: ReadonlyArray<string>, remaining: ReadonlyArray<SubmissionRecord>): Effect.Effect<ReadonlyArray<string>, ToolError>
}>()("jam/catalog/Snapshots") {
  static readonly layerNoDeps: Layer.Layer<Snapshots, never, Git | ProjectFiles> = Layer.effect(
    Snapshots,
    Effect.gen(function*() {
      const git = yield* Git
      const files = yield* ProjectFiles
      const verified = new Map<string, SnapshotStatus>()
      const pointers = new Map<string, string | null>()

      const commonDir = yield* Effect.cached(Effect.map(git.text(["rev-parse", "--git-common-dir"]), (dir) =>
        dir ? (nodePath.isAbsolute(dir) ? dir : nodePath.resolve(files.root, dir)) : null))
      // The store follows the checkout: Git's common directory, shared by every worktree of the
      // clone; a project outside Git keeps it under .catalog/.local.
      const storeOf = yield* Effect.cached(Effect.gen(function*() {
        const checkout = yield* git.checkout
        const common = checkout.git ? yield* commonDir : null
        return {
          store: common === null ? openStore(files.root, LOCAL_SNAPSHOT_STORE.split("/")) : openStore(common, GIT_SNAPSHOT_STORE.split("/")),
          local: common === null
        }
      }))
      const store: Effect.Effect<SnapshotStore> = Effect.map(storeOf, (found) => found.store)
      const inStore = <A>(what: string, run: (store: SnapshotStore) => Promise<A>): Effect.Effect<A, ToolError> =>
        Effect.flatMap(store, (found) => Effect.tryPromise({ try: () => run(found), catch: asToolError("unavailable", what) }))

      const lfsObject = (oid: string): Effect.Effect<string | null> =>
        Effect.map(commonDir, (common) => (common === null ? null : nodePath.join(common, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid)))
      const readFile = (path: string): Effect.Effect<Uint8Array | null> =>
        Effect.promise(() => fsp.readFile(path).then((bytes): Uint8Array | null => bytes, () => null))

      /** Committed and unmodified relative to HEAD: the immutable blob can stand for the file. */
      const committedBlob = (path: string, checkout: Checkout): Effect.Effect<GitRef | null> =>
        Effect.gen(function*() {
          if (!checkout.git || !checkout.head) return null
          if (!(yield* git.text(["ls-files", "--", path]))) return null
          if ((yield* git.bytes(["diff", "--quiet", "HEAD", "--", path])) === null) return null
          const blob = yield* git.text(["rev-parse", `HEAD:${path}`])
          return blob ? { commit: checkout.head, path, blob } : null
        })

      /** What HEAD holds at a project path, as a blob reference; null when it holds no file there. */
      const atHead = (path: string): Effect.Effect<GitRef | null> =>
        Effect.gen(function*() {
          if (portableProblem(path) !== null || /(^|\/)\.git(\/|$)/.test(path)) return null
          const commit = yield* git.text(["rev-parse", "--verify", "-q", "HEAD^{commit}"])
          if (!commit) return null
          const blob = yield* git.text(["rev-parse", "--verify", "-q", `${commit}:${path}`])
          if (!blob || (yield* git.text(["cat-file", "-t", blob])) !== "blob") return null
          return { commit, path, blob }
        })

      /** The bytes a blob stands for: its own, or those of the LFS object it points to. */
      const blobBytes = (ref: GitRef): Effect.Effect<{ readonly bytes: Uint8Array } | { readonly status: "missing" | "unavailable"; readonly error: string }> =>
        Effect.gen(function*() {
          if (!/^[0-9a-f]{40,64}$/.test(ref.blob)) return { status: "unavailable", error: "invalid Git reference" } as const
          let bytes = yield* git.bytes(["cat-file", "blob", ref.blob])
          if (bytes === null) {
            return { status: "missing", error: `Git object ${ref.blob.slice(0, 12)} (${ref.path} at ${ref.commit.slice(0, 12)}) is not available in this clone` } as const
          }
          const oid = lfsPointer(bytes)
          if (oid !== null) {
            const object = yield* lfsObject(oid)
            bytes = object === null ? null : yield* readFile(object)
            if (bytes === null) {
              return { status: "missing", error: `Git LFS object ${oid.slice(0, 12)} for ${ref.path} is not available locally; fetch LFS data for ${ref.commit.slice(0, 12)}` } as const
            }
          }
          return { bytes }
        })
      const verify = (bytes: Uint8Array, expectedSha: string): ReadResult => {
        const actual = sha256(bytes)
        return actual === expectedSha
          ? { status: "ok", bytes, sha256: actual }
          : { status: "corrupt", error: `the submitted file's bytes changed (expected ${expectedSha.slice(0, 12)}, found ${actual.slice(0, 12)})` }
      }
      const readGit = (ref: GitRef, expectedSha: string): Effect.Effect<ReadResult> =>
        Effect.map(blobBytes(ref), (read) => ("bytes" in read ? verify(read.bytes, expectedSha) : read))
      /** Git's copy when it holds exactly these bytes; null otherwise. */
      const sameInGit = (ref: GitRef | null, expectedSha: string): Effect.Effect<ReadResult | null> =>
        ref === null ? Effect.succeed(null) : Effect.map(readGit(ref, expectedSha), (read) => (read.status === "ok" ? read : null))

      const committed = (revision: string, path: string): Effect.Effect<Committed, ToolError> =>
        Effect.gen(function*() {
          // A revision is passed to Git as one argument; one that looks like an option is refused.
          if (revision === "" || revision.startsWith("-") || /\s/.test(revision)) return yield* fail("invalid", `revision ${JSON.stringify(revision)} is not a Git revision`)
          const problem = portableProblem(path)
          if (problem !== null || /(^|\/)\.git(\/|$)/.test(path)) return yield* fail("invalid", `${path} is not a repository path: ${problem ?? "repository metadata cannot be submitted"}`)
          const commit = yield* git.text(["rev-parse", "--verify", "-q", `${revision}^{commit}`])
          if (!commit) return yield* fail("not_found", `commit ${revision} is not in this repository`, { fix: "fetch it, or name a commit this clone has" })
          const blob = yield* git.text(["rev-parse", "--verify", "-q", `${commit}:${path}`])
          if (!blob || (yield* git.text(["cat-file", "-t", blob])) !== "blob") return yield* fail("not_found", `${path} is not a file in commit ${commit.slice(0, 12)}`)
          const ref = { commit, path, blob }
          const read = yield* blobBytes(ref)
          if (!("bytes" in read)) return yield* fail("unavailable", `${path} at ${commit.slice(0, 12)} cannot be read: ${read.error}`)
          return { ref: { git: ref }, bytes: read.bytes, sha256: sha256(read.bytes) }
        })

      /** A stored copy, then the Git blob it was released to, then the file at HEAD. */
      const readStored = (name: string, sha: string, path: unknown): Effect.Effect<ReadResult> =>
        Effect.gen(function*() {
          const bytes = yield* Effect.result(inStore(`read snapshot ${name}`, (found) => found.read(name)))
          if (bytes._tag === "Failure") return { status: "unavailable", error: bytes.failure.message } satisfies ReadResult
          if (bytes.success !== null) return verify(bytes.success, sha)
          const released = yield* Effect.orElseSucceed(inStore("read release record", (found) => found.released(sha)), () => null)
          const fromRelease = yield* sameInGit(released, sha)
          if (fromRelease) return fromRelease
          const fromHead = typeof path === "string" ? yield* sameInGit(yield* atHead(path), sha) : null
          return fromHead ?? ({ status: "absent", error: ABSENT } satisfies ReadResult)
        })

      const readRef = (ref: unknown, expectedSha: unknown, path?: unknown): Effect.Effect<ReadResult> =>
        Effect.gen(function*() {
          if (!validRef(ref, expectedSha)) return { status: "unavailable", error: "snapshot reference is incomplete or invalid" } satisfies ReadResult
          const valid = ref as SnapshotRef
          const sha = expectedSha as string
          return "git" in valid ? yield* readGit(valid.git, sha) : yield* readStored(valid.snapshot, sha, path)
        })

      const freezeFile = (path: string, full: string, expectedSha: string, extension: string, checkout: Checkout) =>
        Effect.gen(function*() {
          const blob = yield* committedBlob(path, checkout)
          // Use the Git object only when it really yields these bytes (directly or through LFS).
          if (blob && (yield* readGit(blob, expectedSha)).status === "ok") return { git: blob } satisfies SnapshotRef
          const bytes = yield* readFile(full)
          if (bytes === null || sha256(bytes) !== expectedSha) return null
          const name = snapshotName(expectedSha, extension)
          if ((yield* storeOf).local) yield* ensureLocal(files)
          yield* inStore(`store a snapshot of ${path}`, (found) => found.put(name, bytes))
          return { snapshot: name } satisfies SnapshotRef
        })

      const retain = (ref: SnapshotRef, bytes: Uint8Array): Effect.Effect<void, ToolError> =>
        Effect.gen(function*() {
          if (!("snapshot" in ref)) return
          if ((yield* storeOf).local) yield* ensureLocal(files)
          yield* inStore(`store snapshot ${ref.snapshot}`, (found) => found.put(ref.snapshot, bytes))
        })

      /** Where the bytes live right now; a change means they must be verified again. */
      const storageKey = (ref: SnapshotRef): Effect.Effect<string> =>
        Effect.gen(function*() {
          if ("snapshot" in ref) return `s:${ref.snapshot}:${yield* Effect.orElseSucceed(inStore("check a snapshot", (found) => found.state(ref.snapshot)), () => "forbidden")}`
          const blob = ref.git.blob
          if (!pointers.has(blob)) {
            // An absent object may arrive with a later fetch, so only a found one is remembered.
            const size = yield* git.text(["cat-file", "-s", blob])
            if (size === null) return `g:${blob}:absent`
            // A pointer file is a few lines; anything larger is the content itself.
            const small = Number(size) <= 1024 ? yield* git.bytes(["cat-file", "blob", blob]) : null
            pointers.set(blob, small === null ? null : lfsPointer(small))
          }
          const oid = pointers.get(blob) ?? null
          if (oid === null) return `g:${blob}`
          const object = yield* lfsObject(oid)
          const stat = object === null ? null : yield* Effect.promise(() => fsp.stat(object).catch(() => null))
          return `g:${blob}:lfs:${stat ? stat.mtimeMs : "absent"}`
        })

      const status = (leaf: LeafSnapshot): Effect.Effect<SnapshotStatus> =>
        Effect.gen(function*() {
          if (!validRef(leaf.ref, leaf.sha256)) return { status: "unavailable", error: "snapshot reference is incomplete or invalid" } satisfies SnapshotStatus
          const key = `${leaf.sha256}:${yield* storageKey(leaf.ref as SnapshotRef)}`
          const known = verified.get(key)
          if (known) return known
          const read = yield* readRef(leaf.ref, leaf.sha256, leaf.path)
          const value: SnapshotStatus = read.status === "ok" ? { status: "ok" } : { status: read.status, error: read.error }
          // What is not here may arrive (a fetch, a commit, another worktree's submission), so only
          // bytes that are present are settled, for as long as their storage key stays the same;
          // a stored copy that is absent depends on Git as well, so it is asked for again.
          if (!key.endsWith(":absent") && read.status !== "absent" && read.status !== "missing") verified.set(key, value)
          return value
        })

      /**
       * Stored snapshots that open submissions in the other worktrees of this clone use. Their
       * records are read as files; a submission counts as open there unless it is withdrawn,
       * replaced, or every item has a decision on the whole item.
       */
      const usedElsewhere: Effect.Effect<ReadonlySet<string>> = Effect.gen(function*() {
        if (!(yield* git.checkout).git) return new Set<string>()
        const listing = (yield* git.text(["worktree", "list", "--porcelain"])) ?? ""
        const used = new Set<string>()
        for (const line of listing.split("\n").filter((entry) => entry.startsWith("worktree "))) {
          const dir = yield* Effect.promise(() => fsp.realpath(line.slice("worktree ".length)).catch(() => null))
          if (dir === null || dir === files.root) continue
          const reviews = nodePath.join(dir, ".catalog", "reviews")
          const entries = yield* Effect.promise(() => fsp.readdir(reviews, { withFileTypes: true }).catch(() => []))
          const submissions: Array<Record<string, unknown>> = []
          for (const entry of entries.filter((candidate) => candidate.isDirectory())) {
            const text = yield* Effect.promise(() => fsp.readFile(nodePath.join(reviews, entry.name, "submission.json"), "utf8").catch(() => null))
            try {
              const value = text === null ? null : JSON.parse(text) as unknown
              if (isRecord(value)) submissions.push(value)
            } catch { /* an unreadable record protects nothing it cannot name */ }
          }
          const replaced = new Set<unknown>(submissions.map((submission) => submission["supersedes"]).filter((id) => typeof id === "string"))
          for (const submission of submissions) {
            if (submission["withdrawn"] !== undefined || replaced.has(submission["id"])) continue
            const decisions = yield* Effect.promise(() => fsp.readdir(nodePath.join(reviews, String(submission["id"]), "decisions")).catch(() => [] as Array<string>))
            const decided = new Set<string>()
            for (const file of decisions) {
              const text = yield* Effect.promise(() => fsp.readFile(nodePath.join(reviews, String(submission["id"]), "decisions", file), "utf8").catch(() => null))
              try {
                const value = text === null ? null : JSON.parse(text) as unknown
                // Without that worktree's projection, only a decision on the whole item settles it:
                // an item decided part by part stays open, so its copies are kept.
                const covers = isRecord(value) ? value["covers"] : undefined
                if (isRecord(value) && typeof value["item"] === "string" && isRecord(covers) && covers["kind"] === "whole") decided.add(value["item"])
              } catch { /* skipped */ }
            }
            const items = Array.isArray(submission["items"]) ? submission["items"] : []
            if (items.every((item) => isRecord(item) && decided.has(String(item["id"])))) continue
            for (const name of storedSnapshots(submission).keys()) used.add(name)
          }
        }
        return used
      })

      const release = (projection: Effect.Effect<Projection, ToolError>, options: { readonly scope?: ReadonlyArray<string>; readonly dryRun?: boolean } = {}): Effect.Effect<ReleaseReport, ToolError> =>
        Effect.gen(function*() {
          // An empty store has nothing to release: the projection is not even read.
          const stored = new Map((yield* inStore("list snapshots", (found) => found.list())).map((entry) => [entry.name, entry]))
          if (stored.size === 0) return { released: [], bytes: 0 }
          const p = yield* projection
          const now = yield* Clock.currentTimeMillis
          const keepDays = p.plugins.config.review.keepSnapshotsDays
          const candidates = releaseCandidates(p, now, keepDays, options.scope ? new Set(options.scope) : null).filter((candidate) => stored.has(candidate.name))
          if (candidates.length === 0) return { released: [], bytes: 0 }
          const elsewhere = yield* usedElsewhere
          const released: Array<Released> = []
          for (const candidate of candidates.filter((one) => !elsewhere.has(one.name))) {
            const reason = yield* releaseOne(candidate, options.dryRun === true)
            if (reason !== null) released.push({ name: candidate.name, size: stored.get(candidate.name)!.size, reason })
          }
          return { released, bytes: released.reduce((sum, entry) => sum + entry.size, 0) }
        })

      /** Release one candidate: through Git when Git holds its bytes at one of its paths, else when settled. */
      const releaseOne = (candidate: Candidate, dryRun: boolean): Effect.Effect<Released["reason"] | null, ToolError> =>
        Effect.gen(function*() {
          for (const path of candidate.paths) {
            const ref = yield* atHead(path)
            if (ref === null || (yield* sameInGit(ref, candidate.sha256)) === null) continue
            if (!dryRun) {
              // The record first: a copy is never gone without the way to read it again.
              yield* inStore("record a released snapshot", (found) => found.release(candidate.sha256, ref))
              yield* inStore(`release snapshot ${candidate.name}`, (found) => found.remove(candidate.name))
            }
            return "committed"
          }
          if (candidate.settled === null) return null
          if (!dryRun) yield* inStore(`release snapshot ${candidate.name}`, (found) => found.remove(candidate.name))
          return candidate.settled
        })

      const discard = (names: ReadonlyArray<string>, remaining: ReadonlyArray<SubmissionRecord>): Effect.Effect<ReadonlyArray<string>, ToolError> =>
        Effect.gen(function*() {
          const kept = storedSnapshots(remaining)
          const elsewhere = yield* usedElsewhere
          const removed: Array<string> = []
          for (const name of names) {
            if (kept.has(name) || elsewhere.has(name)) continue
            if (yield* inStore(`delete snapshot ${name}`, (found) => found.remove(name))) removed.push(name)
          }
          return removed
        })

      return { committed, freezeFile, readRef, retain, status, release, discard }
    })
  )
}
