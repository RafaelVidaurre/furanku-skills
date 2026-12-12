// Makes the smaller copy of one PNG or JPEG, off the server's thread (see imageCopies.ts). The
// picture is averaged over the area each copy pixel covers, with colour weighted by opacity so a
// transparent edge does not darken. An opaque picture becomes a JPEG; one with transparency stays a PNG.
import jpeg from "jpeg-js"
import { PNG } from "pngjs"
import { parentPort } from "node:worker_threads"

export interface CopyJob {
  readonly id: number
  readonly bytes: Uint8Array
  readonly mime: string
  readonly width: number
}

export type CopyReply =
  | { readonly id: number; readonly copy: { readonly bytes: Uint8Array; readonly mime: string; readonly source: readonly [number, number] } | null }
  | { readonly id: number; readonly error: string }

/** Pictures with more pixels than this are served as they are: decoding them would take too much memory. */
const MAX_PIXELS = 64 * 1024 * 1024
const JPEG_QUALITY = 82

/** Width and height from a PNG's header, or null when the bytes are not a PNG. */
const pngSize = (bytes: Uint8Array): readonly [number, number] | null => {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return [view.getUint32(16), view.getUint32(20)]
}

/** For each target pixel along one axis: the source pixels it covers and how much of each. */
const spans = (from: number, to: number): ReadonlyArray<{ readonly first: number; readonly weights: Float32Array }> => {
  const step = from / to
  return Array.from({ length: to }, (_, i) => {
    const start = i * step, end = (i + 1) * step
    const first = Math.floor(start), last = Math.min(from, Math.ceil(end))
    const weights = new Float32Array(last - first)
    for (let s = first; s < last; s++) weights[s - first] = (Math.min(end, s + 1) - Math.max(start, s)) / step
    return { first, weights }
  })
}

/** RGBA `sw`×`sh` averaged down to `dw`×`dh`. */
export const resample = (source: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array => {
  const across = spans(sw, dw), down = spans(sh, dh)
  // Across first: each source row becomes `dw` premultiplied pixels.
  const rows = new Float32Array(sh * dw * 4)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const { first, weights } = across[x]!
      let r = 0, g = 0, b = 0, a = 0
      for (let k = 0; k < weights.length; k++) {
        const i = (y * sw + first + k) * 4, w = weights[k]!, alpha = source[i + 3]! * w
        r += source[i]! * alpha; g += source[i + 1]! * alpha; b += source[i + 2]! * alpha; a += alpha
      }
      const o = (y * dw + x) * 4
      rows[o] = r; rows[o + 1] = g; rows[o + 2] = b; rows[o + 3] = a
    }
  }
  const out = new Uint8Array(dw * dh * 4)
  for (let y = 0; y < dh; y++) {
    const { first, weights } = down[y]!
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let k = 0; k < weights.length; k++) {
        const i = ((first + k) * dw + x) * 4, w = weights[k]!
        r += rows[i]! * w; g += rows[i + 1]! * w; b += rows[i + 2]! * w; a += rows[i + 3]! * w
      }
      const o = (y * dw + x) * 4
      out[o] = a > 0 ? Math.round(r / a) : 0
      out[o + 1] = a > 0 ? Math.round(g / a) : 0
      out[o + 2] = a > 0 ? Math.round(b / a) : 0
      out[o + 3] = Math.round(a)
    }
  }
  return out
}

const opaque = (rgba: Uint8Array): boolean => {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return false
  return true
}

/** The copy `width` pixels wide, or null when the picture is no wider or cannot be copied. */
export const makeCopy = (bytes: Uint8Array, mime: string, width: number): { readonly bytes: Uint8Array; readonly mime: string; readonly source: readonly [number, number] } | null => {
  let rgba: Uint8Array, sw: number, sh: number, alpha: boolean
  if (mime === "image/png") {
    const size = pngSize(bytes)
    if (size === null || size[0] <= width || size[0] * size[1] > MAX_PIXELS) return null
    const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    rgba = png.data; sw = png.width; sh = png.height
    alpha = !opaque(rgba)
  } else if (mime === "image/jpeg") {
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 1024 })
    if (image.width <= width) return null
    rgba = image.data; sw = image.width; sh = image.height
    alpha = false
  } else return null
  const dh = Math.max(1, Math.round((sh * width) / sw))
  const small = resample(rgba, sw, sh, width, dh)
  if (alpha) {
    const png = new PNG({ width, height: dh })
    png.data = Buffer.from(small.buffer, small.byteOffset, small.byteLength)
    return { bytes: PNG.sync.write(png), mime: "image/png", source: [sw, sh] }
  }
  return { bytes: jpeg.encode({ data: small, width, height: dh }, JPEG_QUALITY).data, mime: "image/jpeg", source: [sw, sh] }
}

parentPort?.on("message", (job: CopyJob) => {
  let reply: CopyReply
  try {
    const copy = makeCopy(job.bytes, job.mime, job.width)
    // The encoders answer with pooled Buffers, which cannot be handed over: the copy gets its own memory.
    reply = { id: job.id, copy: copy && { ...copy, bytes: new Uint8Array(copy.bytes) } }
  } catch (error) {
    reply = { id: job.id, error: error instanceof Error ? error.message : String(error) }
  }
  parentPort!.postMessage(reply, "copy" in reply && reply.copy ? [reply.copy.bytes.buffer as ArrayBuffer] : [])
})
