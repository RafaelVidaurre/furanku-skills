// What a submission leaves on the table: ways of showing its work that the review page offers and
// the submission did not use. Advice is returned with the created submission, never a refusal, so
// a submitter sees it while the review is still theirs to correct (review.update, or a new
// submission with supersedes).
import * as fsp from "node:fs/promises"
import { join } from "node:path"
import { isRecord } from "../../kernel/hash.ts"

const BEFORE_AFTER = /\bbefore\b.*\bafter\b|\bafter\b.*\bbefore\b|\bold\b.*\bnew\b|\bvs\.?\b|\bversus\b|\bcompared? (?:with|to)\b/i
const ANGLE = /\b(?:yaw|pitch|front|back|side|left|right|top|three[- ]quarter|3\/4|turntable|orbit|angle|view from)\b|-?\d+\s*°/i

interface PartLike { readonly id: string; readonly label?: string; readonly evidence?: unknown }
interface ViewLike { readonly part?: string; readonly state?: unknown; readonly before?: unknown }
interface ItemLike { readonly title?: string; readonly target?: { readonly kind: string; readonly id: string } | null; readonly parts?: ReadonlyArray<PartLike>; readonly views?: ReadonlyArray<ViewLike> }

const kindOf = (evidence: unknown): string | null =>
  isRecord(evidence) ? (typeof evidence["kind"] === "string" ? evidence["kind"] : isRecord(evidence["pair"]) ? "pair" : null) : null
const pathOf = (evidence: unknown): string | null => (isRecord(evidence) && typeof evidence["path"] === "string" ? evidence["path"] : null)

/** The animation clip names of a self-contained GLB in the checkout, or null when it cannot be read. */
const glbClips = async (root: string, path: string): Promise<ReadonlyArray<string> | null> => {
  let handle: fsp.FileHandle | undefined
  try {
    handle = await fsp.open(join(root, path), "r")
    const head = Buffer.alloc(20)
    await handle.read(head, 0, 20, 0)
    const length = head.readUInt32LE(12)
    if (head.toString("latin1", 0, 4) !== "glTF" || length > 64 << 20) return null
    const json = Buffer.alloc(length)
    await handle.read(json, 0, length, 20)
    const doc = JSON.parse(json.toString("utf8")) as { animations?: ReadonlyArray<{ name?: string }> }
    return (doc.animations ?? []).map((animation, index) => animation.name ?? `clip ${index + 1}`)
  } catch {
    return null
  } finally {
    await handle?.close()
  }
}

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
    const images = parts.filter((part) => kindOf(part.evidence) === "image")
    const models = parts.filter((part) => kindOf(part.evidence) === "model")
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
      advice.push(`${name}: several pictures from different angles. When they show one model, give its GLB instead (a content part, or a capture {label, file: "<file>.glb"}) and keep an angle worth pointing out as a view with a camera; renders stay for what the viewer cannot show, such as in-engine lighting.`)
    }
    // A model with clips whose animations no view shows.
    for (const part of models) {
      const path = pathOf(part.evidence)
      const clips = path === null ? null : await glbClips(root, path)
      if (clips === null || clips.length === 0) continue
      const shown = views.some((view) => view.part === part.id && isRecord(view.state) && isRecord(view.state["animation"]))
      if (!shown) advice.push(`${name}: ${part.label ?? part.id} has ${clips.length} animation clip${clips.length === 1 ? "" : "s"} (${clips.slice(0, 5).join(", ")}${clips.length > 5 ? ", …" : ""}) and no view plays one; add a view with state.animation {clip} for each clip the change touches.`)
    }
  }
  return advice
}
