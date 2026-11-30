// What kind of media a file is and whether it can be shown: decided from its first bytes by the
// registered media kinds. Opening a project reads 512 bytes of each file, never the whole file: the
// SHA-256 is computed when something needs it (a detail page, freezing, comparing) and both are
// remembered while the file's size and modification time are unchanged, in memory and in a
// machine-local file.
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import * as fsp from "node:fs/promises"
import { extensionOf, sha256 as digestOf } from "../kernel/hash.ts"
import { ProjectFiles } from "../kernel/ProjectFiles.ts"
import type { AssetFiles } from "./assetFiles.ts"
import * as nodePath from "node:path"
import type { CompanionFacts, MediaFacts } from "./model/types.ts"
import type { Companion, MediaKind } from "./plugin.ts"
import { ensureLocal } from "./records/files.ts"
import { fromPlugin, message } from "./support.ts"

const CACHE_FILE = ".catalog/.local/facts/media.json"
const CACHE_VERSION = 3
/** How many first bytes a media kind recognises a file by. */
export const HEAD_BYTES = 512

export interface Sniffed {
  readonly kind: string
  readonly mime: string
}

/** The first registered kind that recognises these bytes. */
export const sniffWith = (kinds: ReadonlyArray<MediaKind>, head: Uint8Array, size: number): Sniffed | null => {
  for (const kind of kinds) {
    const mime = kind.sniff(head.subarray(0, HEAD_BYTES), size)
    if (mime !== null) return { kind: kind.id, mime }
  }
  return null
}

/** The kind an extension names, before any bytes are read. */
export const kindByExtension = (kinds: ReadonlyArray<MediaKind>, path: string): string | null => {
  const extension = extensionOf(path)
  return kinds.find((kind) => kind.extensions.includes(extension))?.id ?? null
}

interface Remembered {
  readonly size: number
  readonly mtimeMs: number
  readonly facts: MediaFacts
  /** What the file's kind said it needs beside it. */
  readonly companions?: ReadonlyArray<Companion>
}

interface Hashed {
  readonly size: number
  readonly mtimeMs: number
  readonly sha256: string
}

/** A cheap stand-in for a digest: it changes whenever the file's size or modification time does. */
export const versionToken = (path: string, size: number, mtimeMs: number): string => digestOf(`${path}\0${size}\0${mtimeMs}`).slice(0, 16)

/** The first bytes of a file, as many as a media kind recognises it by. */
export const readHead = async (full: string): Promise<Buffer> => {
  const handle = await fsp.open(full, "r")
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0)
    return head.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

const hashFile = (full: string): Promise<string> =>
  new Promise((done, reject) => {
    const hash = createHash("sha256")
    createReadStream(full)
      .on("data", (chunk) => hash.update(chunk as Buffer))
      .on("error", reject)
      .on("end", () => done(hash.digest("hex")))
  })

const MAX_COMPANIONS = 256

/** What a kind said a file needs, kept only when it is well formed. */
const validCompanions = (value: unknown): ReadonlyArray<Companion> =>
  Array.isArray(value)
    ? value.filter((entry): entry is Companion =>
      typeof entry === "object" && entry !== null && typeof entry.name === "string" && entry.name !== "" &&
      Array.isArray(entry.paths) && entry.paths.every((path: unknown) => typeof path === "string" && path !== "")).slice(0, MAX_COMPANIONS)
    : []

export interface MediaFile {
  readonly path: string
  /** The kind the project declared or the extension names; bytes of another kind are invalid. */
  readonly kind: string | null
}

export class MediaKinds extends Context.Service<MediaKinds, {
  /**
   * Facts of one file under the asset roots, from its first bytes. Never fails: a problem is a
   * state. `sha256` is present only when it was already computed for this version of the file.
   */
  facts(file: MediaFile, kinds: ReadonlyArray<MediaKind>, within: AssetFiles): Effect.Effect<MediaFacts>
  /** The SHA-256 of a file under the asset roots, read once per version of the file; null when it cannot be read. */
  hash(path: string, within: AssetFiles): Effect.Effect<string | null>
  /** Write remembered facts and digests to the machine-local cache when any changed. */
  readonly persist: Effect.Effect<void>
  /** How many files were read in full (hashed) since this service started. */
  readonly hashed: Effect.Effect<number>
}>()("jam/catalog/MediaKinds") {
  static readonly layerNoDeps: Layer.Layer<MediaKinds, never, ProjectFiles> = Layer.effect(
    MediaKinds,
    Effect.gen(function*() {
      const files = yield* ProjectFiles
      const remembered = new Map<string, Remembered>()
      const hashes = new Map<string, Hashed>()
      let loaded = false
      let dirty = false
      let hashed = 0

      // The cache is an optimisation: an unreadable or linked file just means measuring again.
      const load = files.readJson(CACHE_FILE, { noFollow: true }).pipe(
        Effect.map((value) => {
          const cache = value as { version?: unknown; entries?: Record<string, Remembered>; hashes?: Record<string, Hashed> } | null
          if (cache?.version !== CACHE_VERSION) return
          for (const [key, entry] of Object.entries(cache.entries ?? {})) if (!remembered.has(key)) remembered.set(key, entry)
          for (const [path, entry] of Object.entries(cache.hashes ?? {})) if (!hashes.has(path)) hashes.set(path, entry)
        }),
        Effect.catch(() => Effect.void)
      )
      const ready = Effect.suspend(() => {
        if (loaded) return Effect.void
        loaded = true
        return load
      })

      const measure = (file: MediaFile, full: string, size: number, mtimeMs: number, kinds: ReadonlyArray<MediaKind>): Effect.Effect<Omit<Remembered, "size" | "mtimeMs">> =>
        Effect.gen(function*() {
          const read = yield* Effect.result(Effect.tryPromise({ try: () => readHead(full), catch: message }))
          if (read._tag === "Failure") return { facts: { state: "missing", error: `cannot read ${file.path}: ${read.failure}` } }
          const head = read.success
          const token = versionToken(file.path, size, mtimeMs)
          const sniffed = sniffWith(kinds, head, size)
          const named = kindByExtension(kinds, file.path)
          if (!sniffed) {
            return {
              facts: named
                ? { state: "invalid", error: `file bytes are not a supported media format (${kinds.map((kind) => kind.label.toLowerCase()).join(", ")})`, token, size }
                : { state: "unsupported", error: `unsupported format: .${extensionOf(file.path)}`, token, size }
            }
          }
          if (file.kind && sniffed.kind !== file.kind) {
            return { facts: { state: "invalid", error: `declared ${file.kind} but bytes are ${sniffed.mime}`, token, size } }
          }
          const kind = kinds.find((candidate) => candidate.id === sniffed.kind)
          const info = { path: file.path, absolutePath: full, size }
          if (kind?.validate) {
            const reason = yield* fromPlugin(`validate ${file.path}`, () => kind.validate!(info)).pipe(Effect.catch((error) => Effect.succeed(error.message)))
            if (reason !== null) return { facts: { state: "unsupported", error: reason, token, size } }
          }
          const companions = kind?.companions
            ? yield* fromPlugin(`companions of ${file.path}`, () => kind.companions!(info)).pipe(Effect.map(validCompanions), Effect.catch(() => Effect.succeed([])))
            : []
          return { facts: { state: "ok", token, size, mime: sniffed.mime, kind: sniffed.kind, mtime: mtimeMs }, ...(companions.length > 0 ? { companions } : {}) }
        })

      /** Where each companion is now: the first of its places that is a file under the asset roots. */
      const locateCompanions = (file: MediaFile, wanted: ReadonlyArray<Companion>, within: AssetFiles) =>
        Effect.promise(async () => {
          const folder = nodePath.posix.dirname(file.path)
          const found: Array<CompanionFacts & { readonly mtimeMs: number }> = []
          const missing: Array<string> = []
          const watch: Array<string> = []
          for (const companion of wanted) {
            let hit: (CompanionFacts & { readonly mtimeMs: number }) | null = null
            for (const place of companion.paths) {
              const path = nodePath.posix.normalize(nodePath.posix.join(folder, place.replace(/\\/g, "/")))
              if (path.startsWith("../") || nodePath.posix.isAbsolute(path)) continue
              watch.push(path)
              const located = await within.locate(path)
              if ("code" in located || located.stat === null || !located.stat.isFile) continue
              hit = { name: companion.name, path, size: located.stat.size, mtimeMs: located.stat.mtimeMs }
              break
            }
            if (hit === null) missing.push(companion.name)
            else found.push(hit)
          }
          return { found, missing, watch }
        })

      const facts = (file: MediaFile, kinds: ReadonlyArray<MediaKind>, within: AssetFiles): Effect.Effect<MediaFacts> =>
        Effect.gen(function*() {
          yield* ready
          const located = yield* Effect.promise(() => within.locate(file.path))
          if ("code" in located) return { state: "forbidden", error: located.message }
          if (located.stat === null) return { state: "missing", error: `file not found: ${file.path}` }
          if (!located.stat.isFile) return { state: "missing", error: `not a file: ${file.path}` }
          const { mtimeMs, size } = located.stat
          // The same file can be asked about with and without a declared kind; each answer is kept.
          const key = `${file.path}\0${file.kind ?? ""}`
          const hit = remembered.get(key)
          let entry = hit && hit.size === size && hit.mtimeMs === mtimeMs ? hit : null
          if (entry === null) {
            entry = { size, mtimeMs, ...(yield* measure(file, located.full, size, mtimeMs, kinds)) }
            remembered.set(key, entry)
            dirty = true
          }
          let value = entry.facts
          const known = hashes.get(file.path)
          if (known && known.size === size && known.mtimeMs === mtimeMs && value.token !== undefined) value = { ...value, sha256: known.sha256 }
          if (value.state !== "ok" || entry.companions === undefined || value.token === undefined) return value
          // Companions are looked for each time: one can change, appear or go without the file changing.
          const { found, missing, watch } = yield* locateCompanions(file, entry.companions, within)
          const companions = found.map(({ mtimeMs: changed, ...companion }) => {
            const digest = hashes.get(companion.path)
            return digest && digest.size === companion.size && digest.mtimeMs === changed ? { ...companion, sha256: digest.sha256 } : companion
          })
          const token = digestOf([value.token, ...found.map((companion) => `${companion.name}\0${companion.path}\0${companion.size}\0${companion.mtimeMs}`), ...missing.map((name) => `-${name}`)].join("\n")).slice(0, 16)
          return { ...value, token, companions, ...(missing.length > 0 ? { missing } : {}), watch }
        })

      const hash = (path: string, within: AssetFiles): Effect.Effect<string | null> =>
        Effect.gen(function*() {
          yield* ready
          const located = yield* Effect.promise(() => within.locate(path))
          if ("code" in located || located.stat === null || !located.stat.isFile) return null
          const { mtimeMs, size } = located.stat
          const known = hashes.get(path)
          if (known && known.size === size && known.mtimeMs === mtimeMs) return known.sha256
          const read = yield* Effect.result(Effect.tryPromise({ try: () => hashFile(located.full), catch: message }))
          if (read._tag === "Failure") return null
          hashed++
          hashes.set(path, { size, mtimeMs, sha256: read.success })
          dirty = true
          return read.success
        })

      const persist = Effect.suspend(() => {
        if (!dirty) return Effect.void
        dirty = false
        // The ignore rule is written first, so the cache never shows up as an untracked file.
        return ensureLocal(files).pipe(
          Effect.andThen(files.writeText(CACHE_FILE, JSON.stringify({ version: CACHE_VERSION, entries: Object.fromEntries(remembered), hashes: Object.fromEntries(hashes) }), { noFollow: true })),
          Effect.catch(() => Effect.void)
        )
      })

      return { facts, hash, persist, hashed: Effect.sync(() => hashed) }
    })
  )
}
