// Freezing what a submission shows: the exact bytes and attributes a reviewer will judge, so a
// verdict always refers to something that can be read again later.
import * as Effect from "effect/Effect"
import type { WriteEnv } from "../action.ts"
import { type AssetFiles } from "../assetFiles.ts"
import { Evidence } from "../Evidence.ts"
import { MediaKinds } from "../MediaKinds.ts"
import { fail, type ToolError } from "../../kernel/errors.ts"
import { digest, extensionOf } from "../../kernel/hash.ts"
import { reviewAttrs, unitParts } from "../model/parts.ts"
import type { CompanionEvidence, DefinitionEvidence, LeafEvidence, MediaFacts, Unit } from "../model/types.ts"
import { imagePresentation, type ImagePresentation } from "../model/image.ts"
import { companionDigests, mediaDigest } from "../model/sheet.ts"
import { factsOf, typeOf } from "../Projection.ts"

export interface FreezeEnv extends WriteEnv {
  /** Confinement to the asset roots, shared by every file frozen in this action. */
  readonly within: AssetFiles
}

/** Freeze a media file whose facts are known. `asset` is what the evidence says it shows. */
export const freezeFile = (env: FreezeEnv, asset: string, path: string, kind: string | null, facts: MediaFacts): Effect.Effect<LeafEvidence, ToolError, Evidence | MediaKinds> =>
  Effect.gen(function*() {
    const { mime, size } = facts
    if (facts.state !== "ok") return yield* fail("invalid", `cannot submit ${path}: ${facts.error ?? facts.state}`)
    // Frozen evidence is named by its digest; this is where a file that was only listed gets hashed.
    const sha256 = facts.sha256 ?? (yield* (yield* MediaKinds).hash(path, env.within))
    if (sha256 === null) return yield* fail("invalid", `cannot submit ${path}: the file could not be read`)
    const located = yield* Effect.promise(() => env.within.locate(path))
    if ("code" in located) return yield* Effect.fail(located)
    const ref = yield* (yield* Evidence).freezeFile(path, located.full, sha256, extensionOf(path), env.checkout)
    if (ref === null) return yield* fail("conflict", `${path} changed while it was being captured; submit again`)
    const companions = yield* freezeCompanions(env, path, facts)
    const digests = Object.fromEntries(companions.map((companion) => [companion.name, companion.sha256]))
    return {
      digest: mediaDigest(sha256, undefined, undefined, digests), asset, path, kind: kind ?? facts.kind ?? "", ...(mime === undefined ? {} : { mime }), size: size ?? 0, sha256, ref,
      ...(companions.length > 0 ? { companions } : {})
    }
  })

/** The files a media file needs beside it, frozen with it: a reviewer sees the textures it had. */
const freezeCompanions = (env: FreezeEnv, of: string, facts: MediaFacts): Effect.Effect<ReadonlyArray<CompanionEvidence>, ToolError, Evidence | MediaKinds> =>
  Effect.forEach(facts.companions ?? [], (companion) =>
    Effect.gen(function*() {
      const sha256 = companion.sha256 ?? (yield* (yield* MediaKinds).hash(companion.path, env.within))
      if (sha256 === null) return yield* fail("invalid", `cannot submit ${of}: ${companion.path}, which it needs, could not be read`)
      const located = yield* Effect.promise(() => env.within.locate(companion.path))
      if ("code" in located) return yield* Effect.fail(located)
      const ref = yield* (yield* Evidence).freezeFile(companion.path, located.full, sha256, extensionOf(companion.path), env.checkout)
      if (ref === null) return yield* fail("conflict", `${companion.path} changed while it was being captured; submit again`)
      return { name: companion.name, path: companion.path, size: companion.size, sha256, ref }
    }))

/** Freeze how the asset is presented along with its original bytes. */
export const withPresentation = (leaf: LeafEvidence, view: ImagePresentation): LeafEvidence =>
  leaf.sha256 === undefined ? leaf : { ...leaf, ...imagePresentation(view), digest: mediaDigest(leaf.sha256, view.sheet, view.crop, companionDigests(leaf.companions) ?? undefined) }

export const freezeAsset = (env: FreezeEnv, assetId: string): Effect.Effect<LeafEvidence, ToolError, Evidence | MediaKinds> => {
  const asset = env.projection.snapshot.assetsById.get(assetId)
  return asset ? freezeFile(env, asset.id, asset.path, asset.kind, factsOf(env.projection, asset.id)) : fail("not_found", `asset ${assetId} is not in this checkout`)
}

export const attributesEvidence = (env: WriteEnv, unit: Unit): LeafEvidence => {
  const attrs = reviewAttrs(unit, typeOf(env.projection, unit))
  return { kind: "attributes", attrs, digest: digest(attrs) }
}

export const freezeDefinition = (env: WriteEnv, unit: Unit): Effect.Effect<DefinitionEvidence, ToolError, Evidence> =>
  Effect.flatMap(Evidence, (evidence) =>
    evidence.freezeJson({
      id: unit.id,
      type: unit.type,
      name: unit.name,
      attrs: reviewAttrs(unit, typeOf(env.projection, unit)),
      links: unit.links.map((link) => ({ ...link, path: env.projection.snapshot.assetsById.get(link.asset)?.path })),
      sources: unit.sources
    }))

/** Only the named parts' own dependencies are frozen; unrelated media cannot block a review. */
export const freezeUnitParts = (env: FreezeEnv, unit: Unit, partIds: ReadonlyArray<string>): Effect.Effect<Record<string, LeafEvidence>, ToolError, Evidence | MediaKinds> =>
  Effect.gen(function*() {
    const frozen: Record<string, LeafEvidence> = {}
    for (const part of unitParts(unit, typeOf(env.projection, unit))) {
      if (!partIds.includes(part.id)) continue
      frozen[part.id] = part.asset === undefined ? attributesEvidence(env, unit) : withPresentation(yield* freezeAsset(env, part.asset), part)
    }
    return frozen
  })
