// What a submission leaves on the table: ways of showing its work that the review page offers and
// the submission did not use. Advice is returned with the created submission, never a refusal, so
// a submitter sees it while the review is still theirs to correct (review.update, or a new
// submission with supersedes).
import { join } from "node:path"
import { isRecord } from "../../kernel/hash.ts"
import { modelClips } from "../plugins/models.ts"

const BEFORE_AFTER = /\bbefore\b.*\bafter\b|\bafter\b.*\bbefore\b|\bold\b.*\bnew\b|\bvs\.?\b|\bversus\b|\bcompared? (?:with|to)\b/i
const ANGLE = /\b(?:yaw|pitch|front|back|side|left|right|top|three[- ]quarter|3\/4|turntable|orbit|angle|view from)\b|-?\d+\s*°/i

interface PartLike { readonly id: string; readonly label?: string; readonly snapshot?: unknown }
interface ViewLike { readonly part?: string; readonly state?: unknown; readonly before?: unknown }
interface ItemLike { readonly title?: string; readonly target?: { readonly kind: string; readonly id: string } | null; readonly parts?: ReadonlyArray<PartLike>; readonly views?: ReadonlyArray<ViewLike> }

const kindOf = (snapshot: unknown): string | null =>
  isRecord(snapshot) ? (typeof snapshot["kind"] === "string" ? snapshot["kind"] : isRecord(snapshot["pair"]) ? "pair" : null) : null
const pathOf = (snapshot: unknown): string | null => (isRecord(snapshot) && typeof snapshot["path"] === "string" ? snapshot["path"] : null)

/** The animation clip names of a model in the checkout, or null when it cannot be read. */
const clipsOf = (root: string, path: string): Promise<ReadonlyArray<string> | null> => modelClips(join(root, path))

/**
 * Advice for the items of a created submission. `unitLinks(id)` gives a target unit's linked media
 * kinds by role, to notice a model the submission left out.
 */
export const submissionAdvice = async (
  root: string,
  items: ReadonlyArray<ItemLike>,
  unitModels: (id: string) => ReadonlyArray<string>
): Promise<ReadonlyArray<string>> => {
  const advice: Array<string> = []
  for (const item of items) {
    const name = item.title ?? item.target?.id ?? "an item"
    const parts = item.parts ?? []
    const views = item.views ?? []
    const images = parts.filter((part) => kindOf(part.snapshot) === "image")
    const models = parts.filter((part) => kindOf(part.snapshot) === "model")
    // One picture holding both sides: the page has a before/after comparison for this.
    for (const part of images) {
      if (part.label && BEFORE_AFTER.test(part.label)) {
        advice.push(`${name}: "${part.label}" is one picture showing a before and an after. Give it as a capture pair {label, before, after} (or a view's before) so the page shows both sides with side by side, divider and toggle.`)
      }
    }
    // A unit's model left out while pictures of it are shown.
    if (item.target?.kind === "unit" && models.length === 0 && images.length > 0) {
      const left = unitModels(item.target.id)
      if (left.length > 0) advice.push(`${name}: the unit has a model (${left.join(", ")}) that the submission does not show; include its model part so the person can orbit it, switch to clay or wireframe and play its clips in the viewer.`)
    }
    // Several renders of one thing from different angles: the viewer shows every angle.
    if (models.length === 0 && images.filter((part) => part.label && ANGLE.test(part.label)).length >= 2) {
      advice.push(`${name}: several pictures from different angles. When they show one model, show the model itself in the 3D viewer instead (its content part, or a capture {label, file} of the model file) and keep an angle worth pointing out as a view with a camera; renders stay for what the viewer cannot show, such as in-engine lighting.`)
    }
    // A model with clips whose animations no view shows.
    for (const part of models) {
      const path = pathOf(part.snapshot)
      const clips = path === null ? null : await clipsOf(root, path)
      if (clips === null || clips.length === 0) continue
      const shown = views.some((view) => view.part === part.id && isRecord(view.state) && isRecord(view.state["animation"]))
      if (!shown) advice.push(`${name}: ${part.label ?? part.id} has ${clips.length} animation clip${clips.length === 1 ? "" : "s"} (${clips.slice(0, 5).join(", ")}${clips.length > 5 ? ", …" : ""}) and no view plays one; add a view with state.animation {clip} for each clip the change touches.`)
    }
  }
  return advice
}

const CAPTURE = /^capture:\d+$/
const WORK_ITEM = "item"
const quoted = (titles: ReadonlyArray<string>): string => titles.map((title) => `"${title}"`).join(", ")
const SPLIT_FIX = "if they show one thing, submit one item and put every view of it in that item, grouped with group (a place, an angle, a lighting)"

interface SplitItem {
  readonly title: string
  readonly target: { readonly kind: string; readonly id: string } | null
  readonly parts: ReadonlyArray<{ readonly id: string; readonly snapshot: { readonly sha256?: string; readonly pair?: { readonly after: { readonly sha256?: string } } } }>
}

/**
 * Advice when a submission looks like one thing split into several decisions. The tool cannot know
 * what the items mean, so it names only what it can see: one target or one file in several items,
 * and several items that do not say what each decides, or what is asked. It never refuses.
 */
export const splitAdvice = (submission: { readonly ask?: string | null; readonly items: ReadonlyArray<SplitItem> }): ReadonlyArray<string> => {
  const { items } = submission
  if (items.length < 2) return []
  const advice: Array<string> = []
  const byTarget = new Map<string, Array<string>>()
  for (const item of items) if (item.target) byTarget.set(item.target.id, [...(byTarget.get(item.target.id) ?? []), item.title])
  for (const [target, titles] of byTarget) if (titles.length > 1) advice.push(`${quoted(titles)} all show ${target}, so the person decides it ${titles.length} times: ${SPLIT_FIX}.`)
  // The file each capture shows: the after side of a pair, as a before side is often a shared baseline.
  const byFile = new Map<string, Set<string>>()
  for (const item of items) for (const part of item.parts) {
    if (!CAPTURE.test(part.id)) continue
    const sha = part.snapshot.pair?.after.sha256 ?? part.snapshot.sha256
    if (sha) byFile.set(sha, new Set([...(byFile.get(sha) ?? []), item.title]))
  }
  for (const titles of new Set([...byFile.values()].filter((titles) => titles.size > 1).map((titles) => quoted([...titles])))) {
    advice.push(`${titles} show the same file: ${SPLIT_FIX}.`)
  }
  // Work that names no decision is decided as itself, so each such item is one more approval.
  const unnamed = items.filter((item) => item.target === null && item.parts.every((part) => CAPTURE.test(part.id) || part.id === WORK_ITEM)).map((item) => item.title)
  if (unnamed.length > 0) {
    advice.push(`Each item is a decision of its own, and ${quoted(unnamed)} ${unnamed.length === 1 ? "names" : "name"} no decision (no target, no decide). If they show one thing, submit one item with every view in it, grouped with group; if they are separate decisions, name each with decide ([{id, label}]).`)
  }
  if (!submission.ask?.trim()) advice.push("Several items and no ask: say in one sentence what the person decides; it is also the check that each item is a decision of its own.")
  return advice
}
