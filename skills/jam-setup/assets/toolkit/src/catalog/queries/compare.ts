// Comparing a part as submitted with current content or with another submitted part. Each side
// resolves on its own: a side that is absent, missing or corrupt says so and is never filled in
// from the other.
import * as Effect from "effect/Effect"
import { fail, type ToolError } from "../../kernel/errors.ts"
import { digest } from "../../kernel/hash.ts"
import type { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import type { Snapshots } from "../Snapshots.ts"
import { ensureHashed, targetAssets } from "../hashes.ts"
import type { MediaKinds } from "../MediaKinds.ts"
import { isItemOwnPart, reviewAttrs, unitParts } from "../model/parts.ts"
import { imagePresentation, type ImagePresentation } from "../model/image.ts"
import { companionDigests, mediaDigest } from "../model/sheet.ts"
import type { LeafSnapshot, MediaFacts } from "../model/types.ts"
import { factsOf, type Projection, typeOf } from "../Projection.ts"
import { filesOf, frozenPart, type Leaf, leaves } from "./snapshots.ts"
import { previewSpec } from "./review.ts"
import { assetUrl, snapshotUrl } from "./summaries.ts"

export interface FrozenRef {
  readonly submission: string
  readonly item: string
  readonly part: string
}

/** Current content standing in for one side: what the working tree holds for the same identity. */
type Current = { readonly current: true; readonly kind: string | null; readonly asset: string; readonly path: string; readonly sha256: string | null; readonly token: string | undefined; readonly size: number | undefined; readonly mime: string | undefined; readonly state: string; readonly error: string | undefined; readonly companions: MediaFacts["companions"] } & ImagePresentation
type Side = LeafSnapshot | Current | null

const MISSING = { status: "missing", error: "not present on this side" } as const

const currentAsset = (p: Projection, assetId: string, presentation: ImagePresentation = {}): Current | null => {
  const asset = p.snapshot.assetsById.get(assetId)
  if (!asset) return null
  const facts = factsOf(p, asset.id)
  return { current: true, kind: asset.kind, asset: asset.id, path: asset.path, sha256: facts.sha256 ?? null, token: facts.token, size: facts.size, mime: facts.mime, state: facts.state, error: facts.error, companions: facts.companions, ...imagePresentation(presentation) }
}

const currentLeaf = (p: Projection, unitId: string, partId: string): Side => {
  const unit = p.snapshot.unitsById.get(unitId)
  if (!unit) return null
  const type = typeOf(p, unit)
  if (partId === "attributes") {
    const attrs = reviewAttrs(unit, type)
    return { kind: "attributes", attrs, digest: digest(attrs) }
  }
  const part = unitParts(unit, type).find((candidate) => candidate.id === partId)
  return part?.asset === undefined ? null : currentAsset(p, part.asset, part)
}

const sideView = (snapshots: Snapshots["Service"], side: Side, url: string | null) =>
  Effect.gen(function*() {
    if (!side) return MISSING
    if ("current" in side) {
      const companions = companionDigests(side.companions)
      const current = side.token === undefined ? "" : assetUrl(side.asset, side.token)
      return side.state === "ok" && side.sha256 !== null && side.token !== undefined && companions !== null
        ? { status: "ok", kind: side.kind, sha256: side.sha256, digest: mediaDigest(side.sha256, side.sheet, side.crop, companions), mime: side.mime, size: side.size, asset: side.asset, path: side.path, url: current, ...filesOf(side, current), ...imagePresentation(side) }
        : { status: side.state, error: side.error, kind: side.kind, asset: side.asset, path: side.path }
    }
    if (side.attrs !== undefined || side.kind === "attributes") return { status: "ok", kind: "attributes", attrs: side.attrs }
    if (!side.ref) return { status: "ok", kind: "composite", digest: side.digest }
    const read = yield* snapshots.readRef(side.ref, side.sha256, side.path)
    return read.status === "ok"
      ? { status: "ok", kind: side.kind, mime: side.mime, sha256: side.sha256, digest: side.digest, size: side.size, path: side.path, asset: side.asset, url, ...(url === null ? {} : filesOf(side, url)), ...imagePresentation(side) }
      : { status: read.status, error: read.error, kind: side.kind, path: side.path, asset: side.asset, sha256: side.sha256 }
  })

export const compare = (p: Projection, snapshots: Snapshots["Service"], a: FrozenRef, b: FrozenRef | "current" | null | undefined): Effect.Effect<unknown, ToolError, MediaKinds | ProjectFiles> =>
  Effect.gen(function*() {
    const left = yield* frozenPart(p, a.submission, a.item, a.part)
    const right = b && b !== "current" ? yield* frozenPart(p, b.submission, b.item, b.part) : null
    const target = left.item.target
    // A capture or a work item's decision belongs to its submission: there is no current version of it.
    if (!right && (target === null || isItemOwnPart(a.part))) {
      return yield* fail("invalid", `${a.part} of item ${a.item} has no current version; compare it with another submitted part`)
    }
    // The current side is compared by digest, so its files are hashed now if they never were.
    if (!right) yield* ensureHashed(p, targetAssets(p, target!))
    const rows = new Map<string, { a?: Leaf; b?: { readonly label: string; readonly snapshot: Side } }>()
    for (const leaf of leaves(p, left.part.snapshot, left.part.label)) rows.set(leaf.key, { a: leaf })
    if (right) {
      for (const leaf of leaves(p, right.part.snapshot, right.part.label)) rows.set(leaf.key, { ...rows.get(leaf.key), b: leaf })
    } else {
      // The current side resolves the same identity (unit and part) from the working checkout.
      for (const [key, row] of rows) {
        const leaf = row.a!
        if (key === "base") {
          const collection = target?.kind === "collection" ? p.collectionsById.get(target.id) : undefined
          const spec = collection ? previewSpec(p, collection) : null
          row.b = { label: "Base", snapshot: spec?.base ? currentAsset(p, spec.base) : null }
          continue
        }
        const unitId = leaf.unit ?? (target?.kind === "unit" ? target.id : null)
        row.b = { label: leaf.label, snapshot: unitId === null ? null : currentLeaf(p, unitId, leaf.unit !== undefined ? leaf.part ?? "" : a.part) }
      }
    }
    const out = []
    for (const [key, row] of rows) {
      const sideA = row.a ? yield* sideView(snapshots, row.a.snapshot, snapshotUrl(a.submission, a.item, a.part, key)) : MISSING
      const sideB = row.b ? yield* sideView(snapshots, row.b.snapshot, right && b && b !== "current" ? snapshotUrl(b.submission, b.item, b.part, key) : null) : MISSING
      const bothOk = sideA.status === "ok" && sideB.status === "ok"
      const identical = bothOk && ("attrs" in sideA
        ? digest(sideA.attrs) === digest((sideB as { attrs?: unknown }).attrs)
        : "digest" in sideA && !!sideA.digest && sideA.digest === (sideB as { digest?: unknown }).digest)
      out.push({ key, label: (row.a ?? row.b)!.label, a: sideA, b: sideB, identical })
    }
    return {
      title: `${left.item.title} · ${left.part.label}`,
      a: { ...a, label: left.part.label },
      b: right ? { ...(b as FrozenRef), label: right.part.label } : "current",
      rows: out,
      identical: out.length > 0 && out.every((row) => row.identical)
    }
  })
