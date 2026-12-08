// Captures: pictures rendered outside the catalog (a game engine's screenshot, a recorded clip, a
// model as it was at a commit), frozen with one submission item. A capture is a file in the
// checkout, a before/after pair of files, or a file at a commit; its bytes say what media it is.
// A capture is a way of showing the item (an angle, a comparison, a sheet), never something to
// decide: it is stored as `capture:<n>` and names the part it `shows`, or null for the whole item.
// It is never content of the catalog: it has no current version, so it cannot change after submission.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { optional, Text } from "../action.ts"
import { fail, type ToolError } from "../../kernel/errors.ts"
import { digest, extensionOf, isNonEmpty, portableProblem, sha256 } from "../../kernel/hash.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { type Committed, Snapshots } from "../Snapshots.ts"
import { sniffWith } from "../MediaKinds.ts"
import * as nodePath from "node:path"
import { mediaDigest } from "../model/sheet.ts"
import type { CompanionSnapshot, FrozenPart, LeafSnapshot, SnapshotRef } from "../model/types.ts"
import type { Companion, MediaKind } from "../plugin.ts"
import { ensureLocal } from "../records/files.ts"
import { LOCAL_DIR } from "../records/layout.ts"
import { fromPlugin } from "../support.ts"
import type { FreezeEnv } from "./freeze.ts"

const MAX_CAPTURES = 100
const MAX_BYTES = 100 << 20

const CaptureFile = Schema.Union([
  Schema.String.annotate({ description: "A file in the checkout, project-relative" }),
  Schema.Struct({
    revision: Text.annotate({ description: "A commit id, branch or tag" }),
    path: Text.annotate({ description: "The file's path in that commit" })
  }).annotate({ description: "A file as committed; frozen as a reference to its Git blob" })
])

export const CaptureInput = Schema.Struct({
  label: Schema.String.annotate({ description: "What the capture shows (at most 300 characters)" }),
  caption: optional(Schema.String).annotate({ description: "Caption of its view (default: the label)" }),
  group: optional(Schema.String).annotate({ description: "The heading its view is shown under, with other views of the same thing (a place, an angle, a lighting): at most 120 characters" }),
  renderer: optional(Schema.String).annotate({ description: "Who rendered it, shown as a badge (for example a game engine)" }),
  shows: optional(Schema.String).annotate({ description: "The part this capture shows: a part id of the item's target, or the id of one of the item's decide entries. Default: the item's only part, or the whole item when it has several" }),
  file: optional(CaptureFile),
  sha256: optional(Text).annotate({ description: "For a single file, require the frozen bytes to match this SHA-256 digest" }),
  before: optional(CaptureFile),
  after: optional(CaptureFile),
  labels: optional(Schema.Array(Schema.String)).annotate({ description: "Names of the before and after sides (default Before, After)" })
})
type CaptureSpec = typeof CaptureInput.Type
type FileSpec = typeof CaptureFile.Type

/** One file of a capture, read and checked; nothing is written yet. */
interface CaptureSource {
  readonly name: string
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly kind: string
  readonly mime: string
  /** A file of the checkout (frozen like any media file), or a committed one (referenced as its blob). */
  readonly checkout?: { readonly path: string; readonly full: string }
  readonly committed?: Extract<SnapshotRef, { git: unknown }>
  /** Files it needs beside it (a model's buffers and textures), read from the same place. */
  readonly companions: ReadonlyArray<CaptureCompanion>
}

interface CaptureCompanion {
  readonly name: string
  readonly path: string
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly checkout?: { readonly full: string }
  readonly committed?: Extract<SnapshotRef, { git: unknown }>
}

export interface PlannedCapture {
  readonly id: string
  readonly label: string
  readonly caption: string | null
  readonly group: string | null
  readonly renderer: string | null
  /** The part named by the request, resolved against the item's parts when the item is planned. */
  readonly shows: string | null
  readonly file?: CaptureSource
  readonly pair?: { readonly before: CaptureSource; readonly after: CaptureSource; readonly labels: readonly [string, string] }
}

const text = (value: string | null | undefined, max: number, what: string): Effect.Effect<string | null, ToolError> =>
  value == null ? Effect.succeed(null) : isNonEmpty(value) && value.length <= max ? Effect.succeed(value.trim()) : fail("invalid", `${what} must be text of at most ${max} characters`)

const METADATA = /(^|\/)\.git(\/|$)/

/** The media kind of a capture, from its bytes and the kind's own check. */
const kindOf = (env: FreezeEnv, bytes: Uint8Array, name: string, validateAt: (kind: MediaKind) => Effect.Effect<string | null, ToolError>, what: string) =>
  Effect.gen(function*() {
    const kinds = env.projection.plugins.mediaKinds
    const sniffed = sniffWith(kinds, bytes, bytes.length)
    if (sniffed === null) return yield* fail("invalid", `${what}: ${name} is not ${kinds.map((kind) => kind.label.toLowerCase()).join(", ")} media (checked from its bytes)`)
    if (bytes.length > MAX_BYTES) return yield* fail("invalid", `${what}: ${name} is larger than ${MAX_BYTES >> 20} MiB`)
    const kind = kinds.find((candidate) => candidate.id === sniffed.kind)!
    const refused = kind.validate ? yield* validateAt(kind) : null
    if (refused !== null) return yield* fail("unsupported", `${what}: ${name} cannot be shown: ${refused}`)
    return { ...sniffed, mediaKind: kind }
  })

/** What a kind says a file needs beside it; a kind that cannot say needs nothing. */
const companionsOf = (kind: MediaKind, path: string, full: string, size: number): Effect.Effect<ReadonlyArray<Companion>> =>
  kind.companions
    ? fromPlugin(`companions of ${path}`, () => kind.companions!({ path, absolutePath: full, size })).pipe(
      Effect.map((found) => (Array.isArray(found) ? found.filter((entry) => typeof entry?.name === "string" && Array.isArray(entry.paths)) : [])),
      Effect.catch(() => Effect.succeed([])))
    : Effect.succeed([])

/** The first place of each companion that holds a file; one that is nowhere is left out and the file is shown without it. */
const findCompanions = <A>(path: string, wanted: ReadonlyArray<Companion>, read: (path: string) => Effect.Effect<A | null, ToolError>) =>
  Effect.gen(function*() {
    const folder = nodePath.posix.dirname(path)
    const found: Array<{ readonly name: string; readonly path: string; readonly value: A }> = []
    for (const companion of wanted) {
      for (const place of companion.paths) {
        const candidate = nodePath.posix.normalize(nodePath.posix.join(folder, place.replace(/\\/g, "/")))
        if (candidate.startsWith("../") || nodePath.posix.isAbsolute(candidate) || portableProblem(candidate) !== null || METADATA.test(candidate)) continue
        const value = yield* read(candidate)
        if (value !== null) {
          found.push({ name: companion.name, path: candidate, value })
          break
        }
      }
    }
    return found
  })

const validateFile = (kind: MediaKind, path: string, full: string, size: number): Effect.Effect<string | null, ToolError> =>
  fromPlugin(`validate ${path}`, () => kind.validate!({ path, absolutePath: full, size })).pipe(Effect.catch((error) => Effect.succeed(error.message)))

/** Read and check one file of a capture. */
const readSource = (env: FreezeEnv, spec: FileSpec, what: string): Effect.Effect<CaptureSource, ToolError, ProjectFiles | Snapshots> =>
  Effect.gen(function*() {
    const files = yield* ProjectFiles
    if (typeof spec !== "string") {
      const snapshots = yield* Snapshots
      const committed = yield* snapshots.committed(spec.revision, spec.path)
      const name = `${spec.path} at ${committed.ref.git.commit.slice(0, 12)}`
      // A kind reads a file, so a committed one is checked and asked for its companions from a machine-local copy.
      const local = <A>(use: (copy: string, full: string) => Effect.Effect<A, ToolError>): Effect.Effect<A, ToolError> =>
        Effect.gen(function*() {
          yield* ensureLocal(files)
          const copy = `${LOCAL_DIR}/tmp/capture-${committed.sha256.slice(0, 16)}.${extensionOf(spec.path) || "bin"}`
          yield* files.writeBytes(copy, committed.bytes, { noFollow: true })
          const full = yield* files.resolve(copy, { noFollow: true })
          return yield* use(copy, full).pipe(Effect.ensuring(files.remove(copy, { noFollow: true }).pipe(Effect.catch(() => Effect.void))))
        })
      const sniffed = yield* kindOf(env, committed.bytes, name, (kind) => local((copy, full) => validateFile(kind, copy, full, committed.bytes.length)), what)
      const wanted = yield* local((copy, full) => companionsOf(sniffed.mediaKind, copy, full, committed.bytes.length))
      const companions = yield* findCompanions<Committed>(spec.path, wanted, (path) =>
        snapshots.committed(committed.ref.git.commit, path).pipe(Effect.map((found): Committed | null => found), Effect.catch(() => Effect.succeed(null))))
      return {
        name: spec.path.split("/").pop()!, bytes: committed.bytes, sha256: committed.sha256, kind: sniffed.kind, mime: sniffed.mime, committed: committed.ref,
        companions: companions.map(({ name: companion, path, value }) => ({ name: companion, path, bytes: value.bytes, sha256: value.sha256, committed: value.ref }))
      }
    }
    const path = spec
    const problem = portableProblem(path)
    if (problem !== null) return yield* fail("invalid", `${what}: ${path} is not a file of this checkout (${problem})`)
    if (METADATA.test(path)) return yield* fail("forbidden", `${what}: repository metadata cannot be submitted`)
    // The catalog's own folder (where viewer captures are saved) is read without following links.
    const access = { noFollow: path.startsWith(".catalog/") }
    const stat = yield* files.stat(path, access)
    if (stat === null || stat.kind !== "file") return yield* fail("invalid", `${what}: ${path} is not a file of this checkout; paths are relative to its root`)
    const bytes = yield* files.readBytes(path, access)
    const full = yield* files.resolve(path, access)
    const sniffed = yield* kindOf(env, bytes, path, (kind) => validateFile(kind, path, full, bytes.length), what)
    const wanted = yield* companionsOf(sniffed.mediaKind, path, full, bytes.length)
    const companions = yield* findCompanions(path, wanted, (candidate) =>
      Effect.gen(function*() {
        const found = yield* files.stat(candidate, access)
        if (found === null || found.kind !== "file") return null
        return { bytes: yield* files.readBytes(candidate, access), full: yield* files.resolve(candidate, access) }
      }).pipe(Effect.catch(() => Effect.succeed(null))))
    return {
      name: path.split("/").pop()!, bytes, sha256: sha256(bytes), kind: sniffed.kind, mime: sniffed.mime, checkout: { path, full },
      companions: companions.map(({ name: companion, path: at, value }) => ({ name: companion, path: at, bytes: value.bytes, sha256: sha256(value.bytes), checkout: { full: value.full } }))
    }
  })

/** Check every capture of an item request completely; nothing is written. */
export const planCaptures = (env: FreezeEnv, specs: ReadonlyArray<CaptureSpec> | null | undefined): Effect.Effect<ReadonlyArray<PlannedCapture>, ToolError, ProjectFiles | Snapshots> =>
  Effect.gen(function*() {
    if (specs == null) return []
    if (specs.length > MAX_CAPTURES) return yield* fail("invalid", `an item holds at most ${MAX_CAPTURES} captures`)
    return yield* Effect.forEach(specs, (spec, index) =>
      Effect.gen(function*() {
        const what = `capture ${index + 1}`
        const label = yield* text(spec.label, 300, `${what} label`)
        if (label === null) return yield* fail("invalid", `${what} needs a label`)
        const base = { id: `capture:${index + 1}`, label, caption: yield* text(spec.caption, 300, `${what} caption`), group: yield* text(spec.group, 120, `${what} group`), renderer: yield* text(spec.renderer, 100, `${what} renderer`), shows: yield* text(spec.shows, 600, `${what} shows`) }
        const paired = spec.before != null || spec.after != null
        if ((spec.file != null) === paired) return yield* fail("invalid", `${what}: give either file, or before and after`)
        if (spec.file != null) {
          if (spec.labels != null) return yield* fail("invalid", `${what}: labels name the two sides of a before and after pair`)
          const file = yield* readSource(env, spec.file, what)
          if (spec.sha256 != null && spec.sha256 !== file.sha256) return yield* fail("conflict", `${what} changed since it was recorded`)
          return { ...base, file }
        }
        if (spec.sha256 != null) return yield* fail("invalid", `${what}: sha256 requires a single file`)
        if (spec.before == null || spec.after == null) return yield* fail("invalid", `${what}: a pair needs both before and after`)
        const labels = spec.labels ?? ["Before", "After"]
        if (labels.length !== 2 || !labels.every((name) => isNonEmpty(name) && name.length <= 100)) {
          return yield* fail("invalid", `${what}: labels are two short names, for example ["Before", "After"]`)
        }
        const before = yield* readSource(env, spec.before, `${what} before`)
        const after = yield* readSource(env, spec.after, `${what} after`)
        if (before.kind !== after.kind) return yield* fail("invalid", `${what}: before is ${before.kind} and after is ${after.kind}; compare like with like`)
        if (before.sha256 === after.sha256) return yield* fail("invalid", `${what}: before and after are the same bytes (${before.name}, ${after.name})`)
        return { ...base, pair: { before, after, labels: [labels[0]!.trim(), labels[1]!.trim()] as const } }
      }))
  })

/** The leaves a view of a capture may name: none for one file, `before` or `after` for a pair. */
export const captureLeaves = (capture: PlannedCapture): ReadonlyArray<string> => (capture.pair ? ["before", "after"] : [""])

/** The kind of media a view of a capture shows on its own, when it is one file. */
export const captureKind = (capture: PlannedCapture, leaf: string | null | undefined): string | null =>
  capture.file ? capture.file.kind : leaf === "before" || leaf === "after" ? capture.pair![leaf].kind : null

/** Freeze a planned capture: committed files by their blob, everything else by its bytes. */
export const freezeCapture = (env: FreezeEnv, capture: PlannedCapture, shows: string | null): Effect.Effect<FrozenPart, ToolError, Snapshots> =>
  Effect.gen(function*() {
    const snapshots = yield* Snapshots
    const renderer = capture.renderer === null ? {} : { renderer: capture.renderer }
    const leaf = (source: CaptureSource, asset: string): Effect.Effect<LeafSnapshot, ToolError> =>
      Effect.gen(function*() {
        let ref: SnapshotRef | null = source.committed ?? null
        if (ref === null) {
          const { full, path } = source.checkout!
          ref = yield* snapshots.freezeFile(path, full, source.sha256, extensionOf(path), env.checkout)
          if (ref === null) return yield* fail("conflict", `${path} changed while it was being captured; submit again`)
        }
        const companions: Array<CompanionSnapshot> = []
        for (const companion of source.companions) {
          const frozen = companion.committed ?? (yield* snapshots.freezeFile(companion.path, companion.checkout!.full, companion.sha256, extensionOf(companion.path), env.checkout))
          if (frozen === null) return yield* fail("conflict", `${companion.path} changed while it was being captured; submit again`)
          companions.push({ name: companion.name, path: companion.path, size: companion.bytes.length, sha256: companion.sha256, ref: frozen })
        }
        const digests = Object.fromEntries(companions.map((companion) => [companion.name, companion.sha256]))
        return {
          kind: source.kind, digest: mediaDigest(source.sha256, undefined, undefined, digests), sha256: source.sha256, size: source.bytes.length, mime: source.mime, asset,
          path: source.committed?.git.path ?? source.checkout!.path, ref, ...renderer, ...(companions.length > 0 ? { companions } : {})
        }
      })
    if (capture.file) return { id: capture.id, label: capture.label, shows, ...renderer, snapshot: yield* leaf(capture.file, capture.id) }
    const { after, before, labels } = capture.pair!
    const pair = { before: yield* leaf(before, `${capture.id}/before`), after: yield* leaf(after, `${capture.id}/after`) }
    return { id: capture.id, label: capture.label, shows, ...renderer, snapshot: { digest: digest({ before: pair.before.digest, after: pair.after.digest }), pair, labels, ...renderer } }
  })
