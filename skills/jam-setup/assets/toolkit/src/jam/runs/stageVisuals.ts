// Named visual products of Jam's model stages. Never publish unlabelled evidence or reports.
import { GLB_BUFFER, NodeIO } from "@gltf-transform/core"
import { isRecord } from "../../kernel/hash.ts"

export const stageViews = new Map<string, ReadonlyArray<readonly [string, string, ...string[]]>>([
  ["topology", [["wire", "Wireframe"]]],
  ["uv", [["uv-layout", "UV layout", "layout"], ["uv-checker", "UV checker", "checker"]]],
  ["texture", [["lit", "Lit surface"], ["unlit", "Unlit surface"]]]
])

const galleriesBySkill = new Map([
  ["jam-3d-retopo", "topology"],
  ["jam-3d-uv", "uv"],
  ["jam-3d-texture", "texture"]
])

/** Preserve standard stage presentations; custom stages opt into a gallery by selecting its craft skill. */
export function visualStage(step: { readonly id: string; readonly skill?: string }) {
  return stageViews.has(step.id) ? step.id : galleriesBySkill.get(step.skill ?? "") ?? step.id
}

export interface TextureMap {
  readonly slot: string
  readonly label: string
  readonly mediaType: string
  readonly bytes: Uint8Array
}

/** Read material bindings and embedded raster bytes from the verified GLB. binaryToJSON cannot fetch external resources. */
export async function embeddedTextureMaps(glb: Uint8Array): Promise<TextureMap[]> {
  const { json, resources } = await new NodeIO().binaryToJSON(glb)
  const channels = new Map<number, Set<string>>()
  function useTexture(texture: number | undefined, usage?: string) {
    if (texture === undefined) return
    const def = json.textures?.[texture]
    if (!def) return
    const webp = def.extensions?.EXT_texture_webp
    const image = def.source ?? (isRecord(webp) && typeof webp.source === "number" ? webp.source : undefined)
    if (image === undefined) return
    if (!channels.has(image)) channels.set(image, new Set())
    if (usage) channels.get(image)!.add(usage)
  }
  const materials = json.materials ?? []
  for (const material of materials) useTexture(material.pbrMetallicRoughness?.baseColorTexture?.index, "Base color")
  for (const material of materials) {
    useTexture(material.pbrMetallicRoughness?.metallicRoughnessTexture?.index, "Metallic / roughness")
    useTexture(material.normalTexture?.index, "Normal")
    useTexture(material.occlusionTexture?.index, "Occlusion")
    useTexture(material.emissiveTexture?.index, "Emissive")
    for (const extension of Object.values(material.extensions ?? {})) {
      if (!isRecord(extension)) continue
      for (const [key, binding] of Object.entries(extension)) {
        if (!key.endsWith("Texture") || !isRecord(binding) || typeof binding.index !== "number") continue
        const title = key.slice(0, -"Texture".length).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
        useTexture(binding.index, title.charAt(0).toUpperCase() + title.slice(1))
      }
    }
  }
  // An unrecognized extension can still supply an embedded map with its own image name.
  json.textures?.forEach((_, index) => useTexture(index))
  const maps: TextureMap[] = []
  for (const [imageIndex, usage] of channels) {
    const image = json.images?.[imageIndex]
    if (!image) continue
    const view = image.bufferView === undefined ? undefined : json.bufferViews?.[image.bufferView]
    const buffer = view && resources[json.buffers?.[view.buffer]?.uri ?? GLB_BUFFER]
    let bytes = image.uri === undefined ? undefined : resources[image.uri]
    if (view && buffer) {
      const start = view.byteOffset ?? 0
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(view.byteLength) || start < 0 || view.byteLength <= 0 || start + view.byteLength > buffer.length) {
        throw Error("Embedded texture exceeds its recorded GLB buffer")
      }
      bytes = buffer.subarray(start, start + view.byteLength)
    }
    if (!bytes) continue
    const mime = image.mimeType ?? (bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" :
      bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : undefined)
    if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp") continue
    const name = image.name?.split(/[\\/]/).pop()?.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 65)
    const channel = [...usage].join(" + ")
    const meaningfulName = name && !/^image[_ .-]*\d+$/i.test(name) && name.toLowerCase() !== channel.toLowerCase()
    const label = channel ? channel + (meaningfulName ? " · " + name : "") : name || "Texture map " + (imageIndex + 1)
    maps.push({ slot: "map." + imageIndex, label, mediaType: mime, bytes })
  }
  return maps
}
