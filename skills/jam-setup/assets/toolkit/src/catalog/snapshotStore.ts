// The machine-local snapshot store: copies of submitted files that Git does not hold, named
// `<sha256>[.<ext>]` under `<aa>/`, and the release records of copies that were let go because Git
// holds the same bytes (`released/<sha256>.json`). Nothing here follows a symbolic link: every
// folder from the store's base down and every file is checked before it is read or written.
import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import * as fsp from "node:fs/promises"
import * as nodePath from "node:path"
import { SNAPSHOT_NAME } from "./records/layout.ts"

/** A Git blob that holds a released snapshot's bytes: where this machine reads it from now. */
export interface ReleasedTo {
  readonly commit: string
  readonly path: string
  readonly blob: string
}

export interface StoredSnapshot {
  readonly name: string
  readonly sha256: string
  readonly size: number
}

export interface SnapshotStore {
  /** Absolute path of the store. */
  readonly dir: string
  /** Store the bytes under `name` unless a copy is already there. */
  put(name: string, bytes: Uint8Array): Promise<void>
  /** The stored bytes, or null when this machine has no copy. Throws on a link or a non-file. */
  read(name: string): Promise<Uint8Array | null>
  /** A cheap fingerprint of the stored copy (size and modification time), or `absent`. */
  state(name: string): Promise<string>
  /** Delete the stored copy; false when there was none. */
  remove(name: string): Promise<boolean>
  /** Every stored copy with its size. */
  list(): Promise<ReadonlyArray<StoredSnapshot>>
  released(sha256: string): Promise<ReleasedTo | null>
  /** Record that the snapshot with this digest is read from a Git blob from now on. */
  release(sha256: string, to: ReleasedTo): Promise<void>
}

const absent = (cause: unknown): boolean => (cause as { code?: string } | null)?.code === "ENOENT"
const HEX = /^[0-9a-f]{64}$/

/**
 * The store at `base/<below…>`. `base` is trusted (the Git common directory, or the project root);
 * the folders below it are created on first write and must never be symbolic links.
 */
export const openStore = (base: string, below: ReadonlyArray<string>): SnapshotStore => {
  const dir = nodePath.join(base, ...below)

  /** Refuse when any folder from the base down to `segments` is a link; true when all exist. */
  const checked = async (segments: ReadonlyArray<string>): Promise<boolean> => {
    let current = base
    for (const segment of segments) {
      current = nodePath.join(current, segment)
      try {
        const stat = await fsp.lstat(current)
        if (stat.isSymbolicLink()) throw new Error(`${current} is a symbolic link; the snapshot store does not follow links`)
      } catch (cause) {
        if (absent(cause)) return false
        throw cause
      }
    }
    return true
  }
  const nameParts = (name: string): ReadonlyArray<string> => {
    const match = SNAPSHOT_NAME.exec(name)
    if (!match) throw new Error(`invalid snapshot name ${JSON.stringify(name)}`)
    return [...below, match[1]!.slice(0, 2), name]
  }
  const releaseParts = (sha256: string): ReadonlyArray<string> => {
    if (!HEX.test(sha256)) throw new Error("invalid snapshot digest")
    return [...below, "released", `${sha256}.json`]
  }

  const readFile = async (segments: ReadonlyArray<string>): Promise<Uint8Array | null> => {
    if (!(await checked(segments.slice(0, -1)))) return null
    let handle
    try {
      handle = await fsp.open(nodePath.join(base, ...segments), constants.O_RDONLY | constants.O_NOFOLLOW)
    } catch (cause) {
      if (absent(cause)) return null
      if ((cause as { code?: string }).code === "ELOOP") throw new Error(`${segments.join("/")} is a symbolic link; the snapshot store does not follow links`)
      throw cause
    }
    try {
      if (!(await handle.stat()).isFile()) throw new Error(`${segments.join("/")} is not a regular file`)
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  }

  /** Write beside the target, then move it into place, so a reader never sees half a file. */
  const writeFile = async (segments: ReadonlyArray<string>, bytes: Uint8Array): Promise<void> => {
    const folders = segments.slice(0, -1)
    let current = base
    for (const segment of folders) {
      current = nodePath.join(current, segment)
      const stat = await fsp.lstat(current).catch((cause) => (absent(cause) ? null : Promise.reject(cause)))
      if (stat === null) await fsp.mkdir(current).catch((cause: { code?: string }) => (cause.code === "EEXIST" ? undefined : Promise.reject(cause)))
      else if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${current} is not a folder; the snapshot store does not follow links`)
    }
    await checked(folders)
    const full = nodePath.join(base, ...segments)
    const temporary = `${full}.${randomUUID()}.tmp`
    try {
      const handle = await fsp.open(temporary, "wx")
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fsp.rename(temporary, full)
    } finally {
      await fsp.rm(temporary, { force: true })
    }
  }

  const lstatOf = async (segments: ReadonlyArray<string>) => {
    if (!(await checked(segments.slice(0, -1)))) return null
    return fsp.lstat(nodePath.join(base, ...segments)).catch((cause) => (absent(cause) ? null : Promise.reject(cause)))
  }

  return {
    dir,
    put: async (name, bytes) => {
      const segments = nameParts(name)
      if ((await lstatOf(segments))?.isFile()) return
      await writeFile(segments, bytes)
    },
    read: (name) => readFile(nameParts(name)),
    state: async (name) => {
      const stat = await lstatOf(nameParts(name)).catch(() => null)
      return stat === null ? "absent" : stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : "forbidden"
    },
    remove: async (name) => {
      const segments = nameParts(name)
      const stat = await lstatOf(segments)
      if (stat === null) return false
      await fsp.rm(nodePath.join(base, ...segments), { force: true })
      return true
    },
    list: async () => {
      if (!(await checked(below))) return []
      const out: Array<StoredSnapshot> = []
      for (const folder of (await fsp.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^[0-9a-f]{2}$/.test(entry.name))) {
        for (const entry of await fsp.readdir(nodePath.join(dir, folder.name), { withFileTypes: true })) {
          const match = SNAPSHOT_NAME.exec(entry.name)
          if (!entry.isFile() || !match || match[1]!.slice(0, 2) !== folder.name) continue
          const stat = await fsp.lstat(nodePath.join(dir, folder.name, entry.name)).catch(() => null)
          if (stat?.isFile()) out.push({ name: entry.name, sha256: match[1]!, size: stat.size })
        }
      }
      return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    },
    released: async (sha256) => {
      const bytes = await readFile(releaseParts(sha256)).catch(() => null)
      if (bytes === null) return null
      try {
        const value = JSON.parse(Buffer.from(bytes).toString("utf8")) as Partial<ReleasedTo>
        return typeof value.commit === "string" && typeof value.path === "string" && typeof value.blob === "string" ? { commit: value.commit, path: value.path, blob: value.blob } : null
      } catch {
        return null
      }
    },
    release: (sha256, to) => writeFile(releaseParts(sha256), Buffer.from(`${JSON.stringify({ commit: to.commit, path: to.path, blob: to.blob }, null, 2)}\n`))
  }
}
