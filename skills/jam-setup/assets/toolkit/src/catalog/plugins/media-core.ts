// The built-in media kinds: image, video, 3D model, audio and Aseprite sprite, recognised by their first bytes.
// A file's extension is never trusted; it only says which kind a file was meant to be.
import { definePlugin, type MediaKind } from "../plugin.ts"
import { MODEL_MIMES, modelFormat, modelProblem, modelReferences } from "./models.ts"

const ascii = (head: Uint8Array, from: number, to: number): string => Buffer.from(head.subarray(from, to)).toString("latin1")

const image: MediaKind = {
  id: "image",
  label: "Image",
  extensions: ["png", "jpg", "jpeg", "webp", "gif"],
  sniff: (head) => {
    if (head.length >= 8 && head[0] === 0x89 && ascii(head, 1, 4) === "PNG") return "image/png"
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg"
    // WebP and WAV share the RIFF container; the format tag tells them apart.
    if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image/webp"
    if (head.length >= 6 && (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a")) return "image/gif"
    return null
  }
}

/**
 * The codec of an Ogg file, from its first packet: an Ogg page's 27-byte header and segment table
 * come first, then the packet (Theora video `\x80theora`, Vorbis `\x01vorbis`, Opus `OpusHead`).
 */
const oggCodec = (head: Uint8Array): "theora" | "other" | null => {
  if (head.length < 28 || ascii(head, 0, 4) !== "OggS") return null
  const packet = 27 + (head[26] ?? 0)
  return head.length >= packet + 7 && head[packet] === 0x80 && ascii(head, packet + 1, packet + 7) === "theora" ? "theora" : "other"
}

const video: MediaKind = {
  id: "video",
  label: "Video",
  extensions: ["mp4", "m4v", "webm", "ogv"],
  sniff: (head) => {
    if (head.length >= 12 && ascii(head, 4, 8) === "ftyp") return "video/mp4"
    // Browsers differ on Ogg Theora (Chromium no longer plays it); it is video all the same.
    if (oggCodec(head) === "theora") return "video/ogg"
    if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "video/webm"
    return null
  }
}

// An MPEG audio frame header: sync bits set, and none of the reserved version, layer, bitrate or
// sample-rate values.
const mpegFrame = (head: Uint8Array): boolean => {
  const [b0 = 0, b1 = 0, b2 = 0] = head
  return head.length >= 4 && b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x18) !== 0x08 && (b1 & 0x06) !== 0 &&
    (b2 & 0xf0) !== 0xf0 && (b2 & 0x0c) !== 0x0c
}

const audio: MediaKind = {
  id: "audio",
  label: "Audio",
  extensions: ["wav", "ogg", "flac", "mp3"],
  sniff: (head) => {
    if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE") return "audio/wav"
    if (head.length >= 4 && ascii(head, 0, 4) === "OggS" && oggCodec(head) !== "theora") return "audio/ogg"
    if (head.length >= 4 && ascii(head, 0, 4) === "fLaC") return "audio/flac"
    if ((head.length >= 3 && ascii(head, 0, 3) === "ID3") || mpegFrame(head)) return "audio/mpeg"
    return null
  }
}

// A 3D model in any format the page's viewer reads: GLB and glTF, FBX, OBJ (with its material
// libraries), STL and PLY. Files a model refers to are its companions: found beside it, served
// and frozen with it.
const model: MediaKind = {
  id: "model",
  label: "3D model",
  extensions: ["glb", "gltf", "fbx", "obj", "stl", "ply"],
  sniff: (head, size) => {
    const format = modelFormat(head, size)
    return format === null ? null : MODEL_MIMES[format]
  },
  validate: (file) => modelProblem(file.absolutePath),
  companions: (file) => modelReferences(file.absolutePath)
}

// A sprite in Aseprite's own format: magic 0xA5E0 after the file size, then a frame count, a size
// and a color depth of 8, 16 or 32 bits. Optional: only projects that link such files use it; the
// page decodes and plays them.
const aseprite: MediaKind = {
  id: "aseprite",
  label: "Aseprite sprite",
  extensions: ["aseprite", "ase"],
  sniff: (head) => {
    if (head.length < 14 || head[4] !== 0xe0 || head[5] !== 0xa5) return null
    const word = (at: number) => head[at]! | (head[at + 1]! << 8)
    return word(8) > 0 && word(10) > 0 && [8, 16, 32].includes(word(12)) ? "application/x-aseprite" : null
  }
}

export const mediaCore = definePlugin({ name: "media-core", mediaKinds: [image, video, model, audio, aseprite] })
