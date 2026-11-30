// Reading 3D model files: which format their first bytes are, the files they refer to (a glTF's
// buffers and images, an OBJ's material libraries and their textures, an FBX's unembedded
// textures) and the names of their animation clips. Only formats a browser viewer can read are
// recognised; a format that needs its authoring application is not a model here.
import * as fsp from "node:fs/promises"
import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"
import * as nodePath from "node:path"

export const MODEL_MIMES = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  fbx: "model/x-fbx",
  obj: "model/obj",
  stl: "model/stl",
  ply: "model/x-ply"
} as const
export type ModelFormat = keyof typeof MODEL_MIMES

/** What a model needs beside it: the name its viewer asks for, and where it may be, relative to the model's folder. */
export interface ModelReference {
  readonly name: string
  readonly paths: ReadonlyArray<string>
}

const MAX_JSON = 64 << 20
const MAX_FBX = 512 << 20
const MAX_REFERENCES = 256
const FBX_MAGIC = "Kaydara FBX Binary"

const latin1 = (head: Uint8Array, from: number, to: number): string => Buffer.from(head.subarray(from, Math.min(to, head.length))).toString("latin1")

/** Text, not binary: no control bytes other than whitespace. */
const isText = (head: Uint8Array): boolean => head.length > 0 && head.every((byte) => byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d)

/** The lines of a text head, without the last one when it may be cut off. */
const headLines = (head: Uint8Array, size: number): ReadonlyArray<string> => {
  const lines = Buffer.from(head).toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/)
  return head.length < size ? lines.slice(0, -1) : lines
}

const OBJ_STATEMENT = /^(?:v|vn|vt|vp|f|l|p|o|g|s|mtllib|usemtl)\s/

/**
 * The model format of a file from its first bytes and its size. Binary STL has no signature: its
 * size must be exactly its 84-byte header plus 50 bytes per triangle it declares.
 */
export const modelFormat = (head: Uint8Array, size: number): ModelFormat | null => {
  if (head.length >= 12 && latin1(head, 0, 4) === "glTF") return "glb"
  if (latin1(head, 0, FBX_MAGIC.length) === FBX_MAGIC) return "fbx"
  if (head.length >= 84 && size >= 84 && Buffer.from(head).readUInt32LE(80) * 50 + 84 === size) return "stl"
  if (!isText(head.filter((byte) => byte < 0x80))) return null
  const text = Buffer.from(head).toString("utf8").replace(/^\uFEFF/, "")
  if (/^ply\r?\nformat /.test(text)) return "ply"
  if (/^\s*\{/.test(text) && /"asset"\s*:\s*\{[^{}]*"version"\s*:\s*"2(?:\.\d+)?"/.test(text)) return "gltf"
  if (/^\s*solid\b/.test(text) && /\bfacet\s+normal\b|\bendsolid\b/.test(text)) return "stl"
  const lines = headLines(head, size).map((line) => line.trim()).filter((line) => line !== "")
  const first = lines.find((line) => !line.startsWith(";"))
  if (lines[0]?.startsWith("; FBX ") || first?.startsWith("FBXHeaderExtension:")) return "fbx"
  const statement = lines.find((line) => !line.startsWith("#"))
  return statement !== undefined && OBJ_STATEMENT.test(statement) ? "obj" : null
}

const readHead = async (path: string, bytes: number): Promise<{ readonly head: Buffer; readonly size: number }> => {
  const handle = await fsp.open(path, "r")
  try {
    const { size } = await handle.stat()
    const head = Buffer.alloc(Math.min(bytes, size))
    await handle.read(head, 0, head.length, 0)
    return { head, size }
  } finally {
    await handle.close()
  }
}

/** The format of a model file on disk, or null when it is not one. */
export const modelFormatOf = async (path: string): Promise<ModelFormat | null> => {
  const { head, size } = await readHead(path, 512)
  return modelFormat(head, size)
}

// ---------- glTF

interface GltfDoc {
  readonly buffers?: ReadonlyArray<{ readonly uri?: unknown }>
  readonly images?: ReadonlyArray<{ readonly uri?: unknown }>
  readonly animations?: ReadonlyArray<{ readonly name?: unknown }>
}

/** The JSON of a GLB (its first chunk) or of a .gltf file. */
const gltfJson = async (path: string, format: "glb" | "gltf"): Promise<GltfDoc> => {
  if (format === "gltf") {
    const { size } = await fsp.stat(path)
    if (size > MAX_JSON) throw new Error(`glTF JSON is larger than ${MAX_JSON >> 20} MiB`)
    return JSON.parse((await fsp.readFile(path, "utf8")).replace(/^\uFEFF/, "")) as GltfDoc
  }
  const handle = await fsp.open(path, "r")
  try {
    const head = Buffer.alloc(20)
    await handle.read(head, 0, 20, 0)
    const length = head.readUInt32LE(12)
    if (head.readUInt32LE(16) !== 0x4e4f534a || length > MAX_JSON) throw new Error("unreadable JSON chunk")
    const json = Buffer.alloc(length)
    await handle.read(json, 0, length, 20)
    return JSON.parse(json.toString("utf8")) as GltfDoc
  } finally {
    await handle.close()
  }
}

const decoded = (uri: string): string => {
  try {
    return decodeURIComponent(uri)
  } catch {
    return uri
  }
}

/** A glTF's buffers and images that live in other files: the viewer asks for each URI as written. */
const gltfReferences = (doc: GltfDoc): Array<ModelReference> =>
  [...(doc.buffers ?? []), ...(doc.images ?? [])]
    .map((entry) => entry.uri)
    .filter((uri): uri is string => typeof uri === "string" && uri !== "" && !/^(?:data|blob):/i.test(uri))
    .map((uri) => ({ name: uri, paths: [decoded(uri)] }))

// ---------- OBJ and MTL

/** A material library's texture maps, as three's material loader reads them: options it knows are dropped. */
const MTL_MAPS = new Set(["map_kd", "map_ks", "map_ke", "norm", "map_bump", "bump", "map_d"])
const MTL_OPTIONS: Record<string, number> = { "-bm": 1, "-s": 3, "-o": 3 }

const mapFile = (value: string): string => {
  const items = value.split(/\s+/)
  for (const [option, count] of Object.entries(MTL_OPTIONS)) {
    const at = items.indexOf(option)
    if (at >= 0) items.splice(at, count + 1)
  }
  return items.join(" ").trim()
}

const lines = async function*(path: string): AsyncGenerator<string> {
  const reader = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity })
  try {
    for await (const line of reader) yield line
  } finally {
    reader.close()
  }
}

/** The folder part of a name as the viewer forms it ("materials/" for "materials/a.mtl"). */
export const folderOf = (name: string): string => name.slice(0, name.replace(/\\/g, "/").lastIndexOf("/") + 1)

const objReferences = async (path: string): Promise<Array<ModelReference>> => {
  const libraries: Array<string> = []
  for await (const line of lines(path)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("mtllib ")) libraries.push(trimmed.slice(7).trim())
  }
  const found: Array<ModelReference> = []
  const dir = nodePath.dirname(path)
  for (const library of libraries) {
    found.push({ name: library, paths: [library] })
    const file = nodePath.join(dir, library.replace(/\\/g, "/"))
    const text = await fsp.readFile(file, "utf8").catch(() => null)
    if (text === null) continue
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      const space = trimmed.search(/\s/)
      if (space < 0 || !MTL_MAPS.has(trimmed.slice(0, space).toLowerCase())) continue
      const texture = mapFile(trimmed.slice(space + 1).trim())
      if (texture === "" || /^(?:data|blob|https?):/i.test(texture)) continue
      // The viewer asks for the texture under the library's folder, as three's loader joins them.
      const name = `${folderOf(library)}${texture}`
      found.push({ name, paths: [...new Set([name.replace(/\\/g, "/"), `${folderOf(library)}${texture.replace(/\\/g, "/").split("/").pop()}`])] })
    }
  }
  return found
}

// ---------- FBX

interface FbxNode {
  readonly name: string
  readonly properties: ReadonlyArray<unknown>
  readonly children: ReadonlyArray<FbxNode>
}

/** Binary FBX: node records with typed properties; arrays are skipped, strings and raw bytes kept. */
const binaryFbx = (bytes: Buffer): ReadonlyArray<FbxNode> => {
  const version = bytes.readUInt32LE(23)
  const wide = version >= 7500
  const recordSize = wide ? 25 : 13
  const properties = (from: number, count: number): Array<unknown> => {
    const out: Array<unknown> = []
    let at = from
    for (let i = 0; i < count; i++) {
      const type = String.fromCharCode(bytes[at]!)
      at += 1
      switch (type) {
        case "Y": out.push(bytes.readInt16LE(at)); at += 2; break
        case "C": out.push(bytes[at] !== 0); at += 1; break
        case "I": out.push(bytes.readInt32LE(at)); at += 4; break
        case "F": out.push(bytes.readFloatLE(at)); at += 4; break
        case "D": out.push(bytes.readDoubleLE(at)); at += 8; break
        // Object ids are 64-bit: kept as text so none is rounded.
        case "L": out.push(String(bytes.readBigInt64LE(at))); at += 8; break
        case "S": case "R": {
          const length = bytes.readUInt32LE(at)
          const data = bytes.subarray(at + 4, at + 4 + length)
          out.push(type === "S" ? data.toString("utf8") : data)
          at += 4 + length
          break
        }
        case "f": case "d": case "l": case "i": case "b": {
          const length = bytes.readUInt32LE(at)
          const encoding = bytes.readUInt32LE(at + 4)
          const compressed = bytes.readUInt32LE(at + 8)
          const width = type === "b" ? 1 : type === "f" || type === "i" ? 4 : 8
          at += 12 + (encoding === 1 ? compressed : length * width)
          out.push(null)
          break
        }
        default: throw new Error(`unknown FBX property type ${JSON.stringify(type)}`)
      }
    }
    return out
  }
  const node = (at: number): { readonly node: FbxNode | null; readonly next: number } => {
    const end = wide ? Number(bytes.readBigUInt64LE(at)) : bytes.readUInt32LE(at)
    if (end === 0) return { node: null, next: at + recordSize }
    const count = wide ? Number(bytes.readBigUInt64LE(at + 8)) : bytes.readUInt32LE(at + 4)
    const listLength = wide ? Number(bytes.readBigUInt64LE(at + 16)) : bytes.readUInt32LE(at + 8)
    const nameLength = bytes[at + recordSize - 1]!
    const name = bytes.toString("latin1", at + recordSize, at + recordSize + nameLength)
    const propsAt = at + recordSize + nameLength
    // Only the nodes this reader looks into have their properties read.
    const props = /^(?:Video|AnimationStack|AnimationLayer|AnimationCurveNode|RelativeFilename|Filename|FileName|Content|C)$/.test(name) ? properties(propsAt, count) : []
    const children: Array<FbxNode> = []
    let child = propsAt + listLength
    while (child < end) {
      const next = node(child)
      child = next.next
      if (next.node === null) break
      children.push(next.node)
    }
    return { node: { name, properties: props, children }, next: end }
  }
  const nodes: Array<FbxNode> = []
  let at = 27
  while (at + recordSize <= bytes.length) {
    const next = node(at)
    if (next.node === null) break
    nodes.push(next.node)
    at = next.next
  }
  return nodes
}

/** ASCII FBX: the objects and connections that say which textures it needs and which clips it has. */
const asciiFbx = (text: string): ReadonlyArray<FbxNode> => {
  const objects: Array<FbxNode> = []
  const header = /^\s*(Video|AnimationStack|AnimationLayer|AnimationCurveNode):\s*(-?\d+)\s*,([^{\n]*)\{/gm
  for (let match = header.exec(text); match !== null; match = header.exec(text)) {
    let depth = 1
    let at = match.index + match[0].length
    const start = at
    while (at < text.length && depth > 0) {
      const char = text[at]
      if (char === '"') at = text.indexOf('"', at + 1)
      else if (char === "{") depth++
      else if (char === "}") depth--
      if (at < 0) break
      at++
    }
    const body = text.slice(start, Math.max(start, at - 1))
    const strings = [...match[3]!.matchAll(/"([^"]*)"/g)].map((found) => found[1]!)
    const children: Array<FbxNode> = []
    for (const key of ["RelativeFilename", "Filename", "FileName"]) {
      const value = new RegExp(`^\\s*${key}:\\s*"([^"]*)"`, "m").exec(body)
      if (value) children.push({ name: key, properties: [value[1]], children: [] })
    }
    const content = /^\s*Content:\s*,?\s*"([^"]*)"/m.exec(body)
    if (content && content[1] !== "") children.push({ name: "Content", properties: [content[1]], children: [] })
    objects.push({ name: match[1]!, properties: [match[2]!, ...strings], children })
  }
  const connections = [...text.matchAll(/^\s*C:\s*"(O[OP])"\s*,\s*(-?\d+)\s*,\s*(-?\d+)/gm)].map((found): FbxNode => ({ name: "C", properties: [found[1], found[2], found[3]], children: [] }))
  return [{ name: "Objects", properties: [], children: objects }, { name: "Connections", properties: [], children: connections }]
}

const fbxTree = async (path: string): Promise<ReadonlyArray<FbxNode>> => {
  const { size } = await fsp.stat(path)
  if (size > MAX_FBX) throw new Error(`FBX file is larger than ${MAX_FBX >> 20} MiB`)
  const bytes = await fsp.readFile(path)
  return latin1(bytes, 0, FBX_MAGIC.length) === FBX_MAGIC ? binaryFbx(bytes) : asciiFbx(bytes.toString("utf8"))
}

const objectsOf = (tree: ReadonlyArray<FbxNode>, name: string): ReadonlyArray<FbxNode> =>
  tree.find((node) => node.name === "Objects")?.children.filter((node) => node.name === name) ?? []
const childText = (node: FbxNode, name: string): string | null => {
  const value = node.children.find((child) => child.name === name)?.properties[0]
  return typeof value === "string" && value !== "" ? value : null
}

/** An object's name without its class ("AnimStack::Run" in text, "Run\0\x01AnimStack" in binary). */
const objectName = (raw: unknown): string =>
  typeof raw === "string" ? raw.replace(/\x00\x01.*$/s, "").replace(/^\w+::/, "") : ""

/** Animation stacks that animate something: a layer of theirs holds curves. An empty default take is no clip. */
const fbxClips = (tree: ReadonlyArray<FbxNode>): ReadonlyArray<string> => {
  const ids = (name: string) => new Set(objectsOf(tree, name).map((node) => String(node.properties[0])))
  const layers = ids("AnimationLayer")
  const curves = ids("AnimationCurveNode")
  const links = (tree.find((node) => node.name === "Connections")?.children ?? [])
    .filter((node) => node.name === "C")
    .map((node) => [String(node.properties[1]), String(node.properties[2])] as const)
  const animated = new Set(links.filter(([child, parent]) => curves.has(child) && layers.has(parent)).map(([, parent]) => parent))
  return objectsOf(tree, "AnimationStack")
    .filter((stack) => links.some(([child, parent]) => parent === String(stack.properties[0]) && animated.has(child)))
    .map((stack, index) => objectName(stack.properties[1]) || `clip ${index + 1}`)
}

const ABSOLUTE = /^(?:[a-z]:)?[\\/]/i

/** Textures an FBX does not embed. The viewer asks for a Windows path's last part, otherwise the path as written. */
const fbxReferences = (tree: ReadonlyArray<FbxNode>): Array<ModelReference> => {
  const found: Array<ModelReference> = []
  for (const video of objectsOf(tree, "Video")) {
    const content = video.children.find((child) => child.name === "Content")?.properties[0]
    if ((typeof content === "string" && content !== "") || (content instanceof Uint8Array && content.length > 0)) continue
    const raw = childText(video, "RelativeFilename") ?? childText(video, "Filename") ?? childText(video, "FileName")
    if (raw === null) continue
    const name = raw.split("\\").pop()!
    const relative = raw.replace(/\\/g, "/")
    const base = relative.split("/").pop()!
    found.push({ name, paths: [...(ABSOLUTE.test(relative) ? [] : [relative]), base] })
  }
  return found
}

// ---------- public

/** The files a model refers to, at most 256, each with the places it may be relative to the model's folder. */
export const modelReferences = async (path: string): Promise<ReadonlyArray<ModelReference>> => {
  const format = await modelFormatOf(path)
  const found = format === "glb" || format === "gltf"
    ? gltfReferences(await gltfJson(path, format))
    : format === "obj"
    ? await objReferences(path)
    : format === "fbx"
    ? fbxReferences(await fbxTree(path))
    : []
  const seen = new Set<string>()
  return found.filter((reference) => !seen.has(reference.name) && (seen.add(reference.name), true)).slice(0, MAX_REFERENCES)
}

/** Why a model cannot be shown although its bytes are a model format, else null. */
export const modelProblem = async (path: string): Promise<string | null> => {
  const format = await modelFormatOf(path)
  try {
    if (format === "glb" || format === "gltf") await gltfJson(path, format)
    if (format === "fbx") await fbxTree(path)
    return null
  } catch (error) {
    return `unreadable ${format === "glb" ? "GLB" : format === "gltf" ? "glTF" : "FBX"} file (${error instanceof Error ? error.message : String(error)})`
  }
}

/** The names of a model's animation clips; null when it cannot be read. */
export const modelClips = async (path: string): Promise<ReadonlyArray<string> | null> => {
  try {
    const format = await modelFormatOf(path)
    if (format === "glb" || format === "gltf") {
      const doc = await gltfJson(path, format)
      return (doc.animations ?? []).map((animation, index) => (typeof animation.name === "string" && animation.name !== "" ? animation.name : `clip ${index + 1}`))
    }
    if (format === "fbx") return fbxClips(await fbxTree(path))
    return format === null ? null : []
  } catch {
    return null
  }
}
