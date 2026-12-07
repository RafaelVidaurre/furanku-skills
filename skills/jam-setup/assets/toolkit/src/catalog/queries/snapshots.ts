// Reading snapshots out of submissions: the leaves of a part, their verified status, and their
// bytes. A submitted side is never replaced by current content.
import { imagePresentation } from "../model/image.ts"
import * as Effect from "effect/Effect"
import { fail, type ToolError } from "../../kernel/errors.ts"
import type { Snapshots } from "../Snapshots.ts"
import { sniffWith } from "../MediaKinds.ts"
import type { FrozenPart, FrozenView, LeafSnapshot, PartSnapshot, SubmissionItem } from "../model/types.ts"
import type { ItemRef, Projection } from "../Projection.ts"
import { roleLabel, snapshotUrl } from "./summaries.ts"

export interface Leaf {
  /** Empty for a part with one byte stream; `<unit>/<part>` or `base` inside a member or preview. */
  readonly key: string
  readonly label: string
  readonly snapshot: LeafSnapshot
  readonly unit?: string
  readonly part?: string
}

export interface Media {
  readonly bytes: Uint8Array
  readonly mime: string | undefined
  readonly sha256: string
}

type SnapshotService = Snapshots["Service"]

/** The leaves of a part's snapshot; member parts expand to the member's own parts. */
export const leaves = (p: Projection, snapshot: PartSnapshot | undefined, label: string): ReadonlyArray<Leaf> => {
  if (!snapshot) return []
  const ofUnit = (unit: string, parts: Readonly<Record<string, LeafSnapshot>>): Array<Leaf> =>
    Object.entries(parts).map(([part, leaf]) => ({
      key: `${unit}/${part}`,
      label: `${p.snapshot.unitsById.get(unit)?.name ?? unit} · ${part === "attributes" ? "Attributes" : roleLabel(p, part.split(":")[0] ?? part)}`,
      snapshot: leaf,
      unit,
      part
    }))
  if (snapshot.parts && snapshot.unit !== undefined) return ofUnit(snapshot.unit, snapshot.parts)
  if (snapshot.members) {
    return [...Object.entries(snapshot.members).flatMap(([unit, parts]) => ofUnit(unit, parts)), ...(snapshot.base ? [{ key: "base", label: "Base", snapshot: snapshot.base }] : [])]
  }
  // A before/after capture: its two files, labelled as the submitter named them.
  if (snapshot.pair) {
    const [before = "Before", after = "After"] = snapshot.labels ?? []
    return [{ key: "before", label: `${label} · ${before}`, snapshot: snapshot.pair.before }, { key: "after", label: `${label} · ${after}`, snapshot: snapshot.pair.after }]
  }
  return [{ key: "", label, snapshot }]
}

export const findItem = (p: Projection, submission: string, item: string): Effect.Effect<ItemRef, ToolError> => {
  const found = p.items.get(item)
  return found && found.submission.id === submission ? Effect.succeed(found) : fail("not_found", `item ${item} is not in submission ${submission}`)
}

export const frozenPart = (p: Projection, submission: string, item: string, part: string): Effect.Effect<{ readonly item: SubmissionItem; readonly part: FrozenPart }, ToolError> =>
  Effect.flatMap(findItem(p, submission, item), (found) => {
    const frozen = found.item.parts.find((candidate) => candidate.id === part)
    return frozen ? Effect.succeed({ item: found.item, part: frozen }) : fail("not_found", `part ${part} is not part of item ${item}`)
  })

export const publicSnapshot = (snapshot: PartSnapshot) => ({
  digest: snapshot.digest,
  asset: snapshot.asset ?? null,
  path: snapshot.path ?? null,
  kind: snapshot.kind ?? null,
  mime: snapshot.mime ?? null,
  size: snapshot.size ?? null,
  sha256: snapshot.sha256 ?? null,
  storage: storageOf(snapshot),
  unit: snapshot.unit ?? null,
  ...imagePresentation(snapshot)
})

/** Where the bytes are kept: a Git blob, or a copy on the machine it was submitted on. */
const storageOf = (snapshot: LeafSnapshot): "git" | "local" | null =>
  snapshot.ref ? ("git" in snapshot.ref ? "git" : "snapshot" in snapshot.ref ? "local" : null) : null

export const leafView = (snapshots: SnapshotService, submission: string, item: string, part: string, leaf: Leaf) =>
  Effect.gen(function*() {
    const frozen = leaf.snapshot
    if (frozen.kind === "attributes") return { key: leaf.key, label: leaf.label, kind: "attributes", status: "ok", attrs: frozen.attrs }
    if (!frozen.ref) return { key: leaf.key, label: leaf.label, kind: frozen.kind ?? null, status: "missing", error: "no file was recorded" }
    const status = yield* leafStatus(snapshots, frozen)
    const url = snapshotUrl(submission, item, part, leaf.key)
    return {
      key: leaf.key,
      label: leaf.label,
      kind: frozen.kind,
      path: frozen.path,
      asset: frozen.asset,
      sha256: frozen.sha256,
      unit: leaf.unit ?? null,
      part: leaf.part ?? null,
      renderer: frozen.renderer ?? null,
      storage: storageOf(frozen) ?? "local",
      ...imagePresentation(frozen),
      ...status,
      url: status.status === "ok" ? url : null,
      ...filesOf(frozen, url)
    }
  })

/** A frozen leaf is readable when its own bytes and those of every companion are. */
const leafStatus = (snapshots: SnapshotService, frozen: LeafSnapshot) =>
  Effect.gen(function*() {
    const own = yield* snapshots.status(frozen)
    if (own.status !== "ok") return own
    for (const companion of frozen.companions ?? []) {
      const status = yield* snapshots.status({ digest: companion.sha256, sha256: companion.sha256, ref: companion.ref, path: companion.path })
      if (status.status !== "ok") return { status: status.status, error: `${companion.path}: ${status.error ?? status.status}` }
    }
    return own
  })

/** Where a viewer reads the files a leaf needs beside it, by the name it asks for. */
export const filesOf = (leaf: { readonly companions?: ReadonlyArray<{ readonly name: string }> | undefined }, url: string): { readonly files?: Readonly<Record<string, string>> } =>
  leaf.companions !== undefined && leaf.companions.length > 0 ? { files: Object.fromEntries(leaf.companions.map((companion) => [companion.name, withFile(url, companion.name)])) } : {}
export const withFile = (url: string, name: string): string => `${url}${url.includes("?") ? "&" : "?"}file=${encodeURIComponent(name)}`

const mediaOf = (p: Projection, snapshots: SnapshotService, leaf: LeafSnapshot, file: string | null): Effect.Effect<Media, ToolError> =>
  Effect.gen(function*() {
    const companion = file === null ? null : leaf.companions?.find((candidate) => candidate.name === file)
    if (companion === undefined) return yield* fail("not_found", `no file ${JSON.stringify(file)} was submitted with this one`)
    const frozen = companion ?? leaf
    const read = yield* snapshots.readRef(frozen.ref, frozen.sha256, frozen.path)
    if (read.status !== "ok") return yield* fail(read.status === "corrupt" ? "malformed" : "unavailable", read.error)
    // The served type comes from the bytes, never from what the record claims.
    return { bytes: read.bytes, mime: sniffWith(p.plugins.mediaKinds, read.bytes, read.bytes.length)?.mime ?? (companion ? undefined : leaf.mime), sha256: read.sha256 }
  })

/** Bytes of a snapshot leaf, verified against its digest. */
export const snapshotMedia = (p: Projection, snapshots: SnapshotService, submission: string, item: string, part: string, leafKey: string, file: string | null = null): Effect.Effect<Media, ToolError> =>
  Effect.gen(function*() {
    const frozen = yield* frozenPart(p, submission, item, part)
    const leaf = leaves(p, frozen.part.snapshot, frozen.part.label).find((candidate) => candidate.key === leafKey)
    if (!leaf?.snapshot.ref) return yield* fail("not_found", "this part has no submitted file")
    return yield* mediaOf(p, snapshots, leaf.snapshot, file)
  })

/** The public form of a stored view: its before side's verified status and media URL. */
export const viewOf = (snapshots: SnapshotService, submission: string, item: string, view: FrozenView) =>
  Effect.gen(function*() {
    if (!view.before) return view
    const frozen = view.before.snapshot
    const status = yield* leafStatus(snapshots, frozen)
    const url = `/media/before/${encodeURIComponent(submission)}/${encodeURIComponent(item)}/${encodeURIComponent(view.id)}`
    return {
      ...view,
      before: {
        label: view.before.label,
        from: view.before.from ?? null,
        kind: frozen.kind,
        path: frozen.path,
        sha256: frozen.sha256,
        storage: storageOf(frozen) ?? "local",
        ...imagePresentation(frozen),
        ...status,
        url: status.status === "ok" ? url : null,
        ...filesOf(frozen, url)
      }
    }
  })

/** Bytes of a view's frozen before side. */
export const beforeMedia = (p: Projection, snapshots: SnapshotService, submission: string, item: string, viewId: string, file: string | null = null): Effect.Effect<Media, ToolError> =>
  Effect.gen(function*() {
    const found = yield* findItem(p, submission, item)
    const view = found.item.views.find((candidate) => candidate.id === viewId)
    if (!view?.before) return yield* fail("not_found", "this view has no before side")
    return yield* mediaOf(p, snapshots, view.before.snapshot, file)
  })
