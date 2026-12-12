// Smaller copies of large images, so a page on a phone or a slow link does not download a full
// render for a thumbnail or a screen-sized view. A media address with `?w=<width>` (one of
// COPY_WIDTHS) answers with the copy that wide, made once in a worker thread and kept under
// `.catalog/.local/media-copies`; an image no wider than that, or one that cannot be copied, is
// answered as it is. The copy carries the original's size in `x-source-size`.
import { createHash } from "node:crypto"
import * as fsp from "node:fs/promises"
import { availableParallelism } from "node:os"
import * as nodePath from "node:path"
import { Worker } from "node:worker_threads"
import type { CopyJob, CopyReply } from "./imageCopyWorker.ts"

/** The widths a copy may be asked for; the page picks the smallest that covers what it shows. */
export const COPY_WIDTHS: ReadonlyArray<number> = [256, 1024, 2048]
const COPYABLE = new Set(["image/png", "image/jpeg"])
const UNUSED_MS = 30 * 24 * 60 * 60 * 1000

export interface ImageCopy {
  readonly bytes: Uint8Array
  readonly mime: string
  /** The original's width and height. */
  readonly source: readonly [number, number]
}

export interface ImageCopies {
  /**
   * The copy `width` pixels wide of the image `key` names (its content hash, or anything that
   * changes when its content does), or null when the original should be served instead.
   */
  get(key: string, mime: string, width: number, read: () => Promise<Uint8Array>): Promise<ImageCopy | null>
}

/** The asked width when it is one a copy is made at, else null. */
export const copyWidth = (asked: string | null, mime: string): number | null => {
  const width = Number(asked)
  return COPYABLE.has(mime) && COPY_WIDTHS.includes(width) ? width : null
}

type Made = ImageCopy | null

/** Worker threads that make copies, one job each at a time; started when first needed. */
const pool = (size: number) => {
  const url = new URL("./imageCopyWorker.ts", import.meta.url)
  const idle: Array<Worker> = []
  const waiting: Array<{ readonly job: Omit<CopyJob, "id">; readonly done: (made: Made) => void; readonly failed: (error: Error) => void }> = []
  let started = 0, nextId = 0
  const run = (worker: Worker): void => {
    const next = waiting.shift()
    if (!next) { idle.push(worker); return }
    const id = ++nextId
    const settle = (reply: CopyReply) => {
      if (reply.id !== id) return
      worker.off("message", settle); worker.off("error", crashed)
      if ("error" in reply) next.failed(new Error(reply.error))
      else next.done(reply.copy && { ...reply.copy, bytes: new Uint8Array(reply.copy.bytes) })
      run(worker)
    }
    const crashed = (error: Error) => {
      worker.off("message", settle)
      started--
      next.failed(error)
      take()
    }
    worker.on("message", settle)
    worker.once("error", crashed)
    worker.postMessage({ id, ...next.job })
  }
  const take = (): void => {
    if (waiting.length === 0) return
    const worker = idle.pop()
    if (worker) return run(worker)
    if (started >= size) return
    started++
    const fresh = new Worker(url)
    // A server that is stopping does not wait for its copy makers.
    fresh.unref()
    run(fresh)
  }
  return (job: Omit<CopyJob, "id">): Promise<Made> =>
    new Promise((done, failed) => {
      waiting.push({ job, done, failed })
      take()
    })
}

/** Copies kept in `dir`. */
export const imageCopies = (dir: string): ImageCopies => {
  const make = pool(Math.max(1, Math.min(2, availableParallelism() - 1)))
  const pending = new Map<string, Promise<Made>>()
  // Copies are made again on demand: one unused for a month is let go when a server starts.
  void (async () => {
    const old = Date.now() - UNUSED_MS
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      const file = nodePath.join(dir, name)
      const stat = await fsp.stat(file).catch(() => null)
      if (stat && stat.mtimeMs < old) await fsp.rm(file, { force: true }).catch(() => undefined)
    }
  })()

  const files = (key: string, width: number) => {
    // The key becomes a file name: a content hash as it is, anything else hashed.
    const name = /^[a-f0-9]{16,128}$/.test(key) ? key : createHash("sha256").update(key).digest("hex")
    const base = nodePath.join(dir, `${name}-w${width}`)
    return { meta: `${base}.json`, image: `${base}.img` }
  }

  const stored = async (key: string, width: number): Promise<Made | undefined> => {
    const { meta, image } = files(key, width)
    try {
      const known = JSON.parse(await fsp.readFile(meta, "utf8")) as { readonly mime?: string; readonly source?: readonly [number, number] }
      // An image that has no copy is remembered too, so it is not decoded again.
      // Used now: the copy stays a month more.
      const now = new Date()
      void Promise.all([fsp.utimes(meta, now, now), known.mime ? fsp.utimes(image, now, now) : null]).catch(() => undefined)
      if (!known.mime || !known.source) return null
      return { bytes: new Uint8Array(await fsp.readFile(image)), mime: known.mime, source: known.source }
    } catch {
      return undefined
    }
  }

  const keep = async (key: string, width: number, made: Made): Promise<void> => {
    const { meta, image } = files(key, width)
    await fsp.mkdir(dir, { recursive: true })
    // The image goes first and each file appears whole: a description never points at a partial copy.
    const tmp = `.${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.tmp`
    if (made) {
      await fsp.writeFile(image + tmp, made.bytes)
      await fsp.rename(image + tmp, image)
    }
    await fsp.writeFile(meta + tmp, JSON.stringify(made ? { mime: made.mime, source: made.source } : {}))
    await fsp.rename(meta + tmp, meta)
  }

  return {
    get: (key, mime, width, read) => {
      const id = `${key}\n${width}`
      const known = pending.get(id)
      if (known) return known
      const job = (async (): Promise<Made> => {
        const found = await stored(key, width)
        if (found !== undefined) return found
        const made = await make({ bytes: await read(), mime, width })
        // A copy that cannot be kept is still served.
        await keep(key, width, made).catch(() => undefined)
        return made
      })().finally(() => pending.delete(id))
      pending.set(id, job)
      return job
    }
  }
}
