// Before/after views. A submission view may show what it shows against a "before" side: a project
// file under the asset roots, or a file an earlier submission froze. Both sides are the same kind
// of media. The before side is frozen like a part but is never a reviewable part: it only changes
// how the view is shown.
import * as Effect from "effect/Effect"
import { fail, type ToolError } from "../../kernel/errors.ts"
import { isNonEmpty } from "../../kernel/hash.ts"
import { Snapshots } from "../Snapshots.ts"
import { MediaKinds } from "../MediaKinds.ts"
import type { FrozenView, LeafSnapshot, MediaFacts, ViewBefore } from "../model/types.ts"
import { frozenPart, leaves } from "../queries/snapshots.ts"
import { isImageCrop, type ImagePresentation } from "../model/image.ts"
import { parseSheet } from "../model/sheet.ts"
import { type FreezeEnv, freezeFile, withPresentation } from "./freeze.ts"

export interface BeforeInput {
  readonly path?: string | null | undefined
  readonly submission?: string | null | undefined
  readonly item?: string | null | undefined
  readonly part?: string | null | undefined
  readonly leaf?: string | null | undefined
  readonly label?: string | null | undefined
  /** A file before side shown as an animation: the sheet that cuts it. */
  readonly sheet?: unknown
  readonly crop?: unknown
}

export interface BeforePlan {
  readonly label: string
  readonly afterLabel: string
  readonly file?: { readonly path: string; readonly facts: MediaFacts } & ImagePresentation
  readonly from?: NonNullable<ViewBefore["from"]>
  readonly snapshot?: LeafSnapshot
}

const LEAF_KEYS = ["digest", "asset", "path", "kind", "mime", "size", "sha256", "ref", "sheet", "crop"] as const

const label = (value: string | null | undefined, what: string, fallback: string): Effect.Effect<string, ToolError> =>
  value == null ? Effect.succeed(fallback) : isNonEmpty(value) && value.length <= 100 ? Effect.succeed(value.trim()) : fail("invalid", `${what} must be text (at most 100 characters)`)

/** Check one requested before side against the media kind its view shows. Writes nothing. */
export const planBefore = (
  env: FreezeEnv,
  view: { readonly part: string; readonly before: BeforeInput; readonly afterLabel?: string | null | undefined },
  shownKind: string | null
): Effect.Effect<BeforePlan, ToolError, Snapshots | MediaKinds> =>
  Effect.gen(function*() {
    const before = view.before
    if ((before.path != null) === (before.submission != null)) return yield* fail("invalid", "view before needs either a path or submission, item and part")
    const labels = { label: yield* label(before.label, "before label", "Before"), afterLabel: yield* label(view.afterLabel, "afterLabel", "After") }
    if (!shownKind) return yield* fail("invalid", `view of ${view.part} shows no single image, video or model to compare with`)
    const mismatch = (kind: string | undefined) => fail("invalid", `before is ${kind} but the view of ${view.part} shows ${shownKind}; compare like with like`)
    if (before.path != null) {
      const path = before.path
      if (!isNonEmpty(path)) return yield* fail("invalid", "before path must be a project file path")
      const kinds = env.projection.plugins.mediaKinds
      // Any file under the asset roots may be a before side; its kind is whatever its bytes are.
      const facts = yield* (yield* MediaKinds).facts({ path, kind: null }, kinds, env.within)
      if (facts.state !== "ok") return yield* fail(facts.state === "forbidden" ? "forbidden" : "invalid", `cannot use ${path} as before: ${facts.error ?? facts.state}`)
      if (facts.kind !== shownKind) return yield* mismatch(facts.kind)
      if (before.crop != null) {
        if (before.sheet != null) return yield* fail("invalid", "before can have either crop or sheet")
        if (!isImageCrop(before.crop)) return yield* fail("invalid", "before crop must be [x, y, width, height] in whole pixels")
        if (facts.kind !== "image") return yield* fail("invalid", `before crop: a crop cuts an image, and ${path} is ${facts.kind}`)
        return { ...labels, file: { path, facts, crop: before.crop } }
      }
      if (before.sheet == null) return { ...labels, file: { path, facts } }
      const sheet = parseSheet(before.sheet)
      if ("error" in sheet) return yield* fail("invalid", `before sheet: ${sheet.error}`)
      if (facts.kind !== "image") return yield* fail("invalid", `before sheet: a sheet cuts an image, and ${path} is ${facts.kind}`)
      return { ...labels, file: { path, facts, sheet: sheet.ok } }
    }
    if (before.sheet != null || before.crop != null) {
      const field = before.sheet != null ? "sheet" : "crop"
      return yield* fail("invalid", `before ${field} belongs to a file before side; an earlier submission's file keeps the ${field} it was reviewed with`)
    }
    if (!isNonEmpty(before.submission) || !isNonEmpty(before.item) || !isNonEmpty(before.part)) {
      return yield* fail("invalid", "view before needs submission, item and part (leaf is optional)")
    }
    const earlier = yield* frozenPart(env.projection, before.submission, before.item, before.part)
    const leaf = leaves(env.projection, earlier.part.snapshot, earlier.part.label).find((candidate) => candidate.key === (before.leaf ?? ""))?.snapshot
    if (!leaf?.ref) return yield* fail("invalid", `${before.part}${before.leaf ? ` leaf ${before.leaf}` : ""} in ${before.submission} has no single image, video or model`)
    const snapshots = yield* Snapshots
    const read = yield* snapshots.readRef(leaf.ref, leaf.sha256, leaf.path)
    if (read.status !== "ok") return yield* fail("invalid", `the earlier submission's file cannot be read: ${read.error}`)
    if (leaf.kind !== shownKind) return yield* mismatch(leaf.kind)
    // This submission uses the same copy: it is kept on this machine while the submission waits.
    yield* snapshots.retain(leaf.ref, read.bytes)
    const source = leaf as unknown as Record<string, unknown>
    return {
      ...labels,
      from: { submission: before.submission, item: before.item, part: before.part, ...(before.leaf ? { leaf: before.leaf } : {}) },
      snapshot: Object.fromEntries(LEAF_KEYS.filter((key) => source[key] != null).map((key) => [key, source[key]])) as unknown as LeafSnapshot
    }
  })

/** Attach planned before sides to built views (same order as requested). */
export const freezeBefores = (env: FreezeEnv, views: ReadonlyArray<FrozenView>, plans: ReadonlyArray<BeforePlan | null> | undefined): Effect.Effect<Array<FrozenView>, ToolError, Snapshots | MediaKinds> =>
  Effect.forEach(views, (view, index) =>
    Effect.gen(function*() {
      const plan = plans?.[index]
      if (!plan) return view
      const snapshot = plan.file ? withPresentation(yield* freezeFile(env, plan.file.path, plan.file.path, plan.file.facts.kind ?? null, plan.file.facts), plan.file) : plan.snapshot!
      return { ...view, before: { label: plan.label, snapshot, ...(plan.from ? { from: plan.from } : {}) }, afterLabel: plan.afterLabel }
    }))
