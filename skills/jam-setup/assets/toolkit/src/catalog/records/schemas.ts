// The shape of every record under .catalog. A file that does not decode is excluded and listed as
// a problem; nothing is repaired or guessed. Structure is declared as schemas (also published as
// JSON Schema); rules that tie fields together are filters with a message naming what is wrong.
import * as Schema from "effect/Schema"
import { canonical, isRecord, sha256 } from "../../kernel/hash.ts"
import type { RecordKind } from "../model/types.ts"
import { CAPTURE_PART, ITEM_PART, WORK_PART } from "../model/parts.ts"
import { isImageCrop } from "../model/image.ts"
import { isSheet, mediaDigest } from "../model/sheet.ts"
import { VERDICTS } from "../model/verdicts.ts"
import { SNAPSHOT_NAME } from "./layout.ts"

export const TAG = /^[a-z0-9][a-z0-9:._/+-]{0,63}$/u
export const CATEGORY = /^[^/\s][^/]{0,63}(\/[^/\s][^/]{0,63}){0,7}$/u
export const PART_COMMENT_MAX = 5000
/** Longest text of each submission-wide field, in characters. */
export const SUBMISSION_TEXT = { ask: 300, brief: 5000, changes: 2000, limits: 2000 } as const
/** A view group of a submission item: its heading and its optional Markdown note. */
export const VIEW_GROUP = { title: 120, text: 1000, max: 50 } as const
export const isTag = (value: unknown): value is string => typeof value === "string" && TAG.test(value)
export const isCategory = (value: unknown): value is string => typeof value === "string" && CATEGORY.test(value)

const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max
const isHex = (value: unknown, length = 64): value is string => typeof value === "string" && new RegExp(`^[0-9a-f]{${length}}$`).test(value)
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isVec3 = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number" && Number.isFinite(n))
const optionalText = (value: unknown, max: number): boolean => value == null || isText(value, max)

const text = (max: number) =>
  Schema.String.check(Schema.makeFilter((value) => isText(value, max) || `expected non-empty text of at most ${max} characters`))
const nullable = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema))
const Iso = Schema.String.check(Schema.makeFilter((value) => (/Z$/.test(value) && !Number.isNaN(Date.parse(value))) || "expected a UTC ISO-8601 time"))
const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const Hex64 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
const Actor = Schema.Struct({ name: text(200), kind: Schema.Literals(["human", "agent"]) })
const Tags = Schema.Array(Schema.String.check(Schema.isPattern(TAG))).check(
  Schema.makeFilter((tags) => new Set(tags).size === tags.length || "a tag appears twice")
)
const Category = Schema.String.check(Schema.isPattern(CATEGORY))
const Binding = Schema.Struct({ action: text(100), digest: Hex64, checkout: text(1000) })
const VerdictValue = Schema.Literals(VERDICTS)

/** A request id and its binding come together or not at all. */
// A binding always belongs to a request id. An id without a binding was written before bindings
// were recorded: it still reads, and the id can never be reused, because nothing proves what it was
// bound to (see priorRequest). New writes always record both.
const requestPair = (id: unknown, binding: unknown): boolean => binding == null || id != null

// ---- Snapshots: references must be complete, so a read can always verify what it returns.

/** A stored snapshot named by the digest, or a Git blob with its commit and path. */
export const validRef = (ref: unknown, sha: unknown): boolean => {
  if (!isRecord(ref) || !isHex(sha)) return false
  if (ref["snapshot"] !== undefined) {
    const name = ref["snapshot"]
    return Object.keys(ref).length === 1 && typeof name === "string" && SNAPSHOT_NAME.exec(name)?.[1] === sha
  }
  const git = ref["git"]
  if (git !== undefined) {
    return Object.keys(ref).length === 1 && isRecord(git) && (isHex(git["commit"], 40) || isHex(git["commit"], 64)) &&
      (isHex(git["blob"], 40) || isHex(git["blob"], 64)) && isText(git["path"], 1000)
  }
  return false
}

/** Frozen attributes, or frozen media of any kind with its reference (and, for a capture, who rendered it). */
export const validLeaf = (leaf: unknown): boolean => {
  if (!isRecord(leaf)) return false
  if (leaf["kind"] === "attributes") return isRecord(leaf["attrs"]) && isHex(leaf["digest"])
  const sheet = leaf["sheet"]
  const crop = leaf["crop"]
  if (sheet !== undefined && !isSheet(sheet)) return false
  if (crop !== undefined && (leaf["kind"] !== "image" || sheet !== undefined || !isImageCrop(crop))) return false
  const companions = leaf["companions"]
  if (companions !== undefined && !(Array.isArray(companions) && companions.length <= 256 && companions.every(validCompanion))) return false
  const digests = companions === undefined ? undefined : Object.fromEntries((companions as ReadonlyArray<{ name: string; sha256: string }>).map((companion) => [companion.name, companion.sha256]))
  return isText(leaf["kind"], 100) && isHex(leaf["sha256"]) && leaf["digest"] === mediaDigest(leaf["sha256"], sheet, crop, digests) && isText(leaf["asset"], 500) &&
    isText(leaf["path"], 1000) && isCount(leaf["size"]) && optionalText(leaf["mime"], 100) && validRef(leaf["ref"], leaf["sha256"]) &&
    optionalText(leaf["renderer"], 100)
}

/** A file frozen beside a leaf because the leaf needs it to be shown. */
const validCompanion = (companion: unknown): boolean =>
  isRecord(companion) && isText(companion["name"], 1000) && isText(companion["path"], 1000) && isCount(companion["size"]) &&
  isHex(companion["sha256"]) && validRef(companion["ref"], companion["sha256"])

/** A capture: one frozen file, or a before/after pair with its two labels. */
const validCapture = (part: Record<string, unknown>, snapshot: Record<string, unknown>): boolean => {
  if (!optionalText(part["renderer"], 100) || !optionalText(snapshot["renderer"], 100)) return false
  if (snapshot["pair"] === undefined) return validLeaf(snapshot) && snapshot["kind"] !== "attributes"
  const pair = snapshot["pair"]
  const labels = snapshot["labels"]
  return isRecord(pair) && validLeaf(pair["before"]) && validLeaf(pair["after"]) &&
    Array.isArray(labels) && labels.length === 2 && labels.every((label) => isText(label, 100))
}

/** A definition kept inline: its canonical JSON hashes to the recorded digest. */
const validDefinition = (definition: unknown): boolean =>
  isRecord(definition) && isHex(definition["sha256"]) && Object.keys(definition).every((key) => key === "sha256" || key === "value") &&
  (definition["value"] === undefined || sha256(canonical(definition["value"])) === definition["sha256"])
const leafMap = (map: unknown): boolean => isRecord(map) && Object.entries(map).every(([key, leaf]) => isText(key, 600) && validLeaf(leaf))

const validPartSnapshot = (part: { readonly id: string; readonly snapshot: unknown }): boolean => {
  const snapshot = part.snapshot
  if (!isRecord(snapshot) || !isHex(snapshot["digest"])) return false
  if (CAPTURE_PART.test(part.id)) return validCapture(part as unknown as Record<string, unknown>, snapshot)
  if (part.id === "preview") {
    const roles = snapshot["roles"]
    return isRecord(snapshot["members"]) && Object.entries(snapshot["members"]).every(([unit, leaves]) => isText(unit, 500) && leafMap(leaves)) &&
      (snapshot["base"] == null || validLeaf(snapshot["base"])) && (snapshot["module"] == null || isText(snapshot["module"], 100)) &&
      (snapshot["config"] == null || isRecord(snapshot["config"])) && (roles == null || (Array.isArray(roles) && roles.every((role) => isText(role, 100))))
  }
  if (part.id.startsWith("member:")) return isText(snapshot["unit"], 500) && validDefinition(snapshot["definition"]) && leafMap(snapshot["parts"])
  return validLeaf(snapshot)
}

export const validCamera = (camera: unknown): boolean =>
  camera == null || (isRecord(camera) && (camera["position"] == null || isVec3(camera["position"])) && (camera["target"] == null || isVec3(camera["target"])))

const VIEW_STATE_KEYS = ["mode", "animation", "isolate", "texture"]
export const validViewState = (state: unknown): boolean => {
  if (state == null) return true
  if (!isRecord(state)) return false
  if (state["mode"] != null && !["textured", "clay", "wireframe"].includes(state["mode"] as string)) return false
  const animation = state["animation"]
  if (animation != null) {
    if (!isRecord(animation)) return false
    if (animation["clip"] != null && !isText(animation["clip"], 200)) return false
    if (animation["time"] != null && !(typeof animation["time"] === "number" && animation["time"] >= 0)) return false
    if (animation["playing"] != null && typeof animation["playing"] !== "boolean") return false
    // A sprite sheet starts on a frame rather than a clip.
    if (animation["frame"] != null && !isCount(animation["frame"])) return false
  }
  if (state["isolate"] != null && !(typeof state["isolate"] === "string" || isCount(state["isolate"]))) return false
  if (state["texture"] != null && !isText(state["texture"], 300)) return false
  return Object.keys(state).every((key) => VIEW_STATE_KEYS.includes(key))
}

/** A view's before side: frozen media, optionally naming the earlier submission it came from. */
const validBefore = (view: Record<string, unknown>): boolean => {
  const before = view["before"]
  if (before == null) return view["afterLabel"] == null
  if (!isRecord(before) || !isText(before["label"], 100) || !isText(view["afterLabel"], 100)) return false
  const snapshot = before["snapshot"]
  if (!validLeaf(snapshot) || (snapshot as { kind?: unknown }).kind === "attributes") return false
  const from = before["from"]
  return from == null || (isRecord(from) && /^sub_[a-z0-9]+$/.test(String(from["submission"] ?? "")) && /^it_[a-z0-9]+$/.test(String(from["item"] ?? "")) &&
    isText(from["part"], 600) && optionalText(from["leaf"], 1200))
}

// ---- Records

export const NoteRecord = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^nt_[a-z0-9]+$/u)),
  target: Schema.Struct({
    kind: Schema.Literals(["unit", "collection", "asset", "submission"]),
    id: text(500),
    item: nullable(text(200)),
    part: nullable(text(600)),
    view: nullable(text(200))
  }),
  body: text(20000),
  by: Actor,
  at: Iso,
  revision: Revision,
  editedAt: nullable(Iso),
  resolved: nullable(Schema.Struct({ by: Actor, at: Iso, explanation: nullable(Schema.String) })),
  requestId: nullable(text(300)),
  requestBinding: nullable(Binding),
  lastRequestId: nullable(text(300)),
  lastRequestBinding: nullable(Binding)
}).check(Schema.makeFilter((note) =>
  (requestPair(note.requestId, note.requestBinding) && requestPair(note.lastRequestId, note.lastRequestBinding)) || "request binding is invalid"
)).annotate({ identifier: "NoteRecord", description: "A standalone note on a unit, collection, asset or submission" })

export const OrganizationRecord = Schema.Struct({
  target: Schema.Struct({ kind: Schema.Literals(["unit", "asset", "collection"]), id: text(500) }),
  category: nullable(Category),
  tags: Tags,
  revision: Revision
}).annotate({ identifier: "OrganizationRecord", description: "Category and tags of one unit, asset or project-owned collection" })

const MemberValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
export const CollectionRecord = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9/_-]{0,119}$/u)),
  name: text(200),
  kind: nullable(text(100)),
  category: nullable(Category),
  tags: Tags,
  members: Schema.Array(Schema.Record(Schema.String, MemberValue).check(Schema.makeFilter((member) => isText(member["unit"], 500) || "members are invalid"))).check(
    Schema.makeFilter((members) => new Set(members.map((member) => member["unit"])).size === members.length || "a unit appears twice in members")
  ),
  revision: Revision,
  createdBy: nullable(Actor),
  createdAt: nullable(Schema.String),
  requestId: nullable(text(300)),
  requestBinding: nullable(Binding)
}).check(Schema.makeFilter((collection) => requestPair(collection.requestId, collection.requestBinding) || "request binding is invalid"))
  .annotate({ identifier: "CollectionRecord", description: "A catalog-owned collection: ordered references to units" })

export const CategoriesRecord = Schema.Struct({ categories: Schema.Array(Category), revision: Revision })
  .annotate({ identifier: "CategoriesRecord", description: "Registered category paths" })

const FrozenPart = Schema.Struct({ id: text(600), label: text(600), shows: nullable(text(600)), snapshot: Schema.Unknown })
const SubmissionItem = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^it_[a-z0-9]+$/u)),
  // Null for work that is not catalog content (lighting, tooling, a proposal).
  target: Schema.NullOr(Schema.Struct({ kind: Schema.Literals(["unit", "collection"]), id: text(500) })),
  title: text(300),
  text: nullable(text(4000)),
  kind: Schema.optionalKey(Schema.Literals(["unit", "collection", "work"])),
  definition: Schema.Unknown,
  parts: Schema.NonEmptyArray(FrozenPart),
  views: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  preview: nullable(Schema.Struct({ module: text(100) })),
  // The parts are options: the person picks one of them, or none.
  choose: Schema.optionalKey(Schema.Literal("one")),
  // Headings that group the item's views, in order, each with an optional note; never decided.
  groups: Schema.optionalKey(Schema.Array(Schema.Struct({ title: text(VIEW_GROUP.title), text: Schema.optionalKey(text(VIEW_GROUP.text)) })))
}).check(Schema.makeFilter((item) => {
  if (!validDefinition(item.definition)) return "item definition is invalid"
  if (!item.parts.every(validPartSnapshot)) return `item ${item.id} parts or their snapshots are invalid`
  // Work holds only what it shows itself: captures, or the one part `item` of a text-only item.
  if (item.target === null && !item.parts.every((part) => CAPTURE_PART.test(part.id) || WORK_PART.test(part.id))) return `item ${item.id} has no target, so it holds only captures and the parts ${ITEM_PART} or ${ITEM_PART}:<id>`
  // A capture shows one of the item's parts (or the whole item); only captures show anything.
  for (const part of item.parts) {
    if (part.shows === undefined) continue
    if (!CAPTURE_PART.test(part.id)) return `item ${item.id}: only a capture names the part it shows`
    if (part.shows !== null && !item.parts.some((other) => other.id === part.shows && !CAPTURE_PART.test(other.id))) return `item ${item.id}: ${part.id} shows ${part.shows}, which is not a part of the item`
  }
  if (new Set(item.parts.map((part) => part.id)).size !== item.parts.length) return "duplicate part ids"
  const groups = (item.groups ?? []).map((group) => group.title)
  if (new Set(groups).size !== groups.length) return `item ${item.id}: a view group appears twice`
  if (!item.views.every((view) => view["group"] == null || groups.includes(view["group"] as string))) return `item ${item.id}: a view names a group the item does not list`
  const viewsValid = item.views.every((view) =>
    /^vw_[a-z0-9]+$/.test(String(view["id"] ?? "")) && isText(view["caption"], 300) && item.parts.some((part) => part.id === view["part"]) &&
    (view["leaf"] == null || isText(view["leaf"], 1200)) && validCamera(view["camera"]) && validViewState(view["state"]) && validBefore(view)
  )
  return viewsValid || `item ${item.id} views are invalid`
}))

export const SubmissionRecord = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^sub_[a-z0-9]+$/u)),
  title: text(300),
  by: Actor,
  at: Iso,
  checkout: Schema.Struct({
    branch: nullable(text(300)),
    head: nullable(Schema.String.check(Schema.isPattern(/^([0-9a-f]{40}|[0-9a-f]{64})$/u))),
    dirty: nullable(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
  }),
  supersedes: nullable(Schema.String.check(Schema.isPattern(/^sub_[a-z0-9]+$/u))),
  // What the person decides, then Markdown that applies to every item. Each is optional, so
  // submissions recorded before ask, changes and limits existed read unchanged.
  ask: nullable(text(SUBMISSION_TEXT.ask)),
  brief: nullable(text(SUBMISSION_TEXT.brief)),
  changes: nullable(text(SUBMISSION_TEXT.changes)),
  limits: nullable(text(SUBMISSION_TEXT.limits)),
  items: Schema.NonEmptyArray(SubmissionItem),
  // Taken back by its submitter or a person: it waits on nobody and stays readable.
  withdrawn: Schema.optionalKey(Schema.Struct({ by: Actor, at: Iso, reason: text(2000) })),
  // Set once its words or framing are edited.
  revision: Schema.optionalKey(Revision),
  editedAt: Schema.optionalKey(Iso),
  editedBy: Schema.optionalKey(Actor),
  requestId: nullable(text(300)),
  requestBinding: nullable(Binding),
  lastRequestId: nullable(text(300)),
  lastRequestBinding: nullable(Binding)
}).check(Schema.makeFilter((submission) => (requestPair(submission.requestId, submission.requestBinding) && requestPair(submission.lastRequestId, submission.lastRequestBinding)) || "request binding is invalid"))
  .annotate({ identifier: "SubmissionRecord", description: "A review submission: items with their parts as submitted, and views" })

export const DecisionRecord = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^dc_[a-z0-9]+$/u)),
  submission: Schema.String.check(Schema.isPattern(/^sub_[a-z0-9]+$/u)),
  item: Schema.String.check(Schema.isPattern(/^it_[a-z0-9]+$/u)),
  by: Actor,
  at: Iso,
  comment: nullable(Schema.String),
  covers: Schema.Struct({ kind: Schema.Literals(["whole", "parts"]), parts: Schema.NonEmptyArray(text(600)) }),
  verdict: Schema.optionalKey(VerdictValue),
  exceptions: Schema.optionalKey(Schema.Record(Schema.String, VerdictValue)),
  verdicts: Schema.optionalKey(Schema.Record(Schema.String, VerdictValue)),
  partComments: nullable(Schema.Record(Schema.String, text(PART_COMMENT_MAX))),
  // An agent recording what a person decided elsewhere. The agent stays the actor; the person's
  // words are kept verbatim, so nobody mistakes the record for the person's own click.
  relay: Schema.optionalKey(Schema.Struct({ by: text(200), channel: text(300), words: text(PART_COMMENT_MAX) })),
  // A pick among an item's options; its verdicts say the same: the picked option approved (or
  // approved with changes), every other option rejected; none picked rejects them all.
  pick: Schema.optionalKey(Schema.Struct({ option: Schema.NullOr(text(600)) })),
  // A decision changed after it was recorded: its revision, and who changed it when. It keeps its
  // place in the order (`at`), so an edited verdict still yields to later ones.
  revision: Schema.optionalKey(Revision),
  editedAt: Schema.optionalKey(Iso),
  editedBy: Schema.optionalKey(Actor),
  requestId: nullable(text(300)),
  requestBinding: nullable(Binding),
  lastRequestId: nullable(text(300)),
  lastRequestBinding: nullable(Binding)
}).check(Schema.makeFilter((decision) => {
  if (!requestPair(decision.requestId, decision.requestBinding) || !requestPair(decision.lastRequestId, decision.lastRequestBinding)) return "request binding is invalid"
  if (decision.relay !== undefined && decision.by.kind !== "agent") return "only an agent relays a person's verdict"
  const parts: ReadonlyArray<string> = decision.covers.parts
  let decided = parts
  if (decision.covers.kind === "whole") {
    if (decision.verdict === undefined) return "whole verdict is invalid"
    if (!decision.exceptions || !Object.entries(decision.exceptions).every(([part, verdict]) => parts.includes(part) && verdict !== decision.verdict)) return "exceptions are invalid"
  } else {
    if (!decision.verdicts || Object.keys(decision.verdicts).sort().join("\n") !== [...parts].sort().join("\n")) return "part verdicts are invalid"
    decided = Object.keys(decision.verdicts)
  }
  if (decision.pick !== undefined) {
    const verdicts = decision.verdicts ?? {}
    const option = decision.pick.option
    if (decision.covers.kind !== "parts" || (option !== null && !(option in verdicts))) return "pick is invalid"
    if (!Object.entries(verdicts).every(([part, verdict]) => (part === option ? verdict === "approved" || verdict === "changes" : verdict === "rejected"))) return "pick verdicts are invalid"
  }
  // Part comments may only address parts this decision decides.
  return !decision.partComments || Object.keys(decision.partComments).every((part) => decided.includes(part)) || "part comments are invalid"
})).annotate({ identifier: "DecisionRecord", description: "One reviewer's verdicts on a submission item" })

export const RECORD_SCHEMAS: Readonly<Record<RecordKind, Schema.Top>> = {
  note: NoteRecord,
  organization: OrganizationRecord,
  collection: CollectionRecord,
  categories: CategoriesRecord,
  submission: SubmissionRecord,
  decision: DecisionRecord
}
