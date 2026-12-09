// The decide command of Jam's overmaind review kinds. overmaind draws the review and passes the
// person's verdicts here on stdin; Jam records them in the catalog against each published record,
// brings them into the run, and names the visit's outcome.
//   jam/catalog  each item approved, needing changes or rejected
//   jam/pick     exactly one item chosen: its record is accepted, any other record rejected;
//                or chosen with changes: its record goes back with the changes asked for, any
//                other record rejected; or none chosen with the person's words: every record
//                goes back for a new round
// A person answering in the viewer decides as this checkout's person; an answer an agent relayed
// from elsewhere (answeredIn "relay") is recorded as that relay, with where it was given.
import { readFileSync } from "node:fs"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import { Output } from "../../kernel/cli.ts"
import { attempt, fail } from "../../kernel/errors.ts"
import { isRecord } from "../../kernel/hash.ts"
import { described } from "../cliSupport.ts"
import { stepOf } from "../recipes/resolve.ts"
import { requestReview, reviewedStatus } from "./review.ts"
import { ReviewDesk, type Judged } from "./ReviewDesk.ts"
import { Runs } from "./Runs.ts"
import { isAttemptKey, latestRecord } from "./schema.ts"

type Verdict = Judged["verdict"]
const VERDICTS: ReadonlyArray<Verdict> = ["approved", "changes", "rejected"]
const WORDS: Record<Verdict, string> = { approved: "Approve", changes: "Needs changes", rejected: "Reject" }
const DECISION = { approved: "accept", changes: "revise", rejected: "reject" } as const

const WITH_CHANGES = "chosen-with-changes"
const KINDS: Record<string, ReadonlyArray<string>> = { "jam/catalog": VERDICTS, "jam/pick": ["chosen", WITH_CHANGES, "not-chosen"] }

interface Item { readonly id: string; readonly record: string; readonly slot: string | null; readonly label: string; readonly verdict: string; readonly comment: string | null }

/** A publication's record key is `<subject:attempt>/<step>/<record id>`, with `/visuals-v1` for stage visuals. */
export const parseRecordKey = (key: string) => {
  const parts = key.split("/")
  if (parts.at(-1) === "visuals-v1") parts.pop()
  const [run, step, record, ...rest] = parts
  return run && step && record && rest.length === 0 && isAttemptKey(run) ? { run, step, record } : null
}

// A step's outcomes, as authored workflows name them, in the order each verdict prefers them.
const PREFERRED: Record<Verdict, ReadonlyArray<string>> = {
  approved: ["accepted", "accept", "approved", "approve", "pass", "passed"],
  changes: ["revise", "changes", "rework", "redo", "rejected", "reject"],
  rejected: ["rejected", "reject", "revise", "changes", "rework", "redo"]
}
export const outcomeFor = (outcomes: ReadonlyArray<string>, verdict: Verdict): string | undefined =>
  outcomes.length === 1 ? outcomes[0] : PREFERRED[verdict].find((name) => outcomes.includes(name))

/** One verdict for a record: approved when every item is, rejected when every item is, else changes. */
export const overall = (items: ReadonlyArray<{ readonly verdict: Verdict }>): Verdict =>
  items.every((item) => item.verdict === "approved") ? "approved" : items.every((item) => item.verdict === "rejected") ? "rejected" : "changes"

/**
 * The person's words, then what they said about each item whose verdict differs from the whole or carries a comment.
 * An item that is the whole record (overmaind judging each publication once) needs no label: its comment is about the record.
 */
const commentOf = (words: string | null, items: ReadonlyArray<Item>, verdict: Verdict): string =>
  [
    ...(words ? [words] : []),
    ...items.flatMap((item) =>
      item.slot === null && items.length === 1 ? (item.comment ? [item.comment] : []) :
      item.comment ? [`${item.label}${item.verdict === verdict ? "" : ` (${WORDS[item.verdict as Verdict]})`}: ${item.comment}`]
      : item.verdict === verdict ? [] : [`${item.label}: ${WORDS[item.verdict as Verdict]}`])
  ].join("\n")

/** The changes a person asked for in the one they chose: what they said about it, then their words. */
const changesOf = (words: string | null, chosen: Item): string => [...(chosen.comment ? [chosen.comment] : []), ...(words ? [words] : [])].join("\n")

/** A pick: which one the person chose, and what they said about it or the others. */
const pickComment = (words: string | null, items: ReadonlyArray<Item>, chosen: Item | null): string =>
  [
    ...(words ? [words] : []),
    chosen === null ? "None chosen"
    : items.includes(chosen) ? `Chose ${chosen.label}${chosen.verdict === WITH_CHANGES ? ", with changes" : ""}${chosen.comment ? `: ${chosen.comment}` : ""}`
    : `Not chosen; the person chose ${chosen.label} (${chosen.record})`,
    ...items.flatMap((item) => (item !== chosen && item.comment ? [`${item.label}: ${item.comment}`] : []))
  ].join("\n")

const readPayload = Effect.gen(function*() {
  const input: unknown = yield* attempt("read the review", () => JSON.parse(readFileSync(0, "utf8")), "invalid")
  if (!isRecord(input) || typeof input.visit !== "string" || typeof input.asked !== "string" || !Array.isArray(input.outcomes)
    || typeof input.kind !== "string" || !Object.hasOwn(KINDS, input.kind)
    || !input.outcomes.every((o) => typeof o === "string") || !Array.isArray(input.items) || input.items.length === 0
    || (input.words !== null && input.words !== undefined && typeof input.words !== "string")
    || (input.answeredIn !== undefined && input.answeredIn !== "viewer" && input.answeredIn !== "relay")
    || (input.answeredIn === "relay" && (typeof input.relay !== "string" || !input.relay.trim()))) {
    return yield* fail("invalid", `Expected an overmaind review of kind ${Object.keys(KINDS).join(" or ")}: visit, asked, outcomes, the judged items and, for a relayed answer, where it was given`)
  }
  const kind = input.kind as string
  const verdicts = KINDS[kind]!
  const items: Item[] = []
  for (const item of input.items as unknown[]) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.record !== "string" || typeof item.verdict !== "string" || !verdicts.includes(item.verdict)) {
      return yield* fail("invalid", `Each item needs an id, a Jam record and one of the verdicts ${verdicts.join(", ")}`)
    }
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : typeof item.slot === "string" ? item.slot : "Item"
    const comment = typeof item.comment === "string" && item.comment.trim() ? item.comment.trim() : null
    items.push({ id: item.id, record: item.record, slot: typeof item.slot === "string" ? item.slot : null, label, verdict: item.verdict, comment })
  }
  // overmaind before 0.17.1 sends no answeredIn: every answer then came from the viewer.
  const relay = input.answeredIn === "relay" ? (input.relay as string).trim() : null
  return { kind, visit: input.visit, asked: input.asked, outcomes: input.outcomes as string[], words: typeof input.words === "string" && input.words.trim() ? input.words.trim() : null, items, relay }
})

export const decide = Command.make("decide", {}, () => Effect.gen(function*() {
  const review = yield* readPayload
  const runs = yield* Runs
  const picked = review.items.filter((item) => item.verdict === "chosen" || item.verdict === WITH_CHANGES)
  const pickKind = review.kind === "jam/pick"
  if (pickKind && picked.length > 1) return yield* fail("invalid", `Choose exactly one; ${picked.length} are chosen`)
  if (pickKind && picked.length === 0 && !review.words) return yield* fail("invalid", "Choose exactly one, or say what a new round needs")
  const chosen = pickKind ? picked[0] ?? null : null
  // Chosen with changes: the chosen record goes back with the changes; nothing is accepted.
  const changes = chosen?.verdict === WITH_CHANGES ? changesOf(review.words, chosen) : null
  if (changes === "") return yield* fail("invalid", `Say what to change in ${chosen!.label}, in its comment or your words`)
  const chosenVerdict: Verdict = changes === null ? "approved" : "changes"
  // Everything is checked before anything is written: an unknown item or outcome records nothing.
  const groups = new Map<string, Item[]>()
  for (const item of review.items) groups.set(item.record, [...(groups.get(item.record) ?? []), item])
  const targets = []
  for (const [key, items] of groups) {
    const ref = parseRecordKey(key)
    if (!ref) return yield* fail("not_found", `${key} is not a Jam record`)
    const context = yield* runs.open(ref.run)
    yield* Effect.try({ try: () => stepOf(context.recipe, ref.step), catch: (cause) => cause as never })
    const record = latestRecord(context.ref.run, ref.step)
    if (record?.id !== ref.record) {
      return yield* fail("conflict", `${ref.run} ${ref.step} has a newer candidate than the reviewed record ${ref.record}`, { fix: "publish the current candidate and ask for its review again" })
    }
    const verdict: Verdict = pickKind ? (chosen === null ? "changes" : items.includes(chosen) ? chosenVerdict : "rejected") : overall(items as ReadonlyArray<{ verdict: Verdict }>)
    targets.push({ ...ref, items, verdict, submission: record.submission?.id })
  }
  const verdict: Verdict = pickKind ? (chosen ? chosenVerdict : "changes") : overall(targets.map((target) => ({ verdict: target.verdict })))
  const outcome = outcomeFor(review.outcomes, verdict)
  if (outcome === undefined) {
    return yield* fail("invalid", `No outcome of this step fits ${verdict}: ${review.outcomes.join(", ")}`, { fix: "name the step's outcomes accepted and revise" })
  }
  const desk = yield* ReviewDesk
  // Keyed on the visit and when it asked: the same answer arriving twice is recorded once.
  const request = `overmaind:${review.visit}:${review.asked}`
  const decided = []
  for (const target of targets) {
    const submission = target.submission ?? (yield* requestReview({ run: target.run, step: target.step, record: target.record })).submission
    const comment = pickKind ? pickComment(review.words, target.items, chosen) : commentOf(review.words, target.items, target.verdict)
    // A relay keeps what the person said; with no words, the verdict they gave is what was said.
    const relay = review.relay === null ? {} : { relay: { channel: review.relay, words: comment || WORDS[target.verdict] } }
    yield* desk.record(submission, { verdict: target.verdict, comment, request, ...relay })
    const { status } = yield* reviewedStatus(yield* runs.open(target.run))
    const step = status.steps.find((candidate) => candidate.step === target.step)
    decided.push({ run: target.run, step: target.step, record: target.record, submission, decision: DECISION[target.verdict], state: step?.state ?? null, ...(step?.reason ? { reason: step.reason } : {}) })
  }
  // One reviewed record reads as before: its run, record, submission, decision and the person's reason.
  // Every item travels with the result: the next step sees only the result, not overmaind's stored answer.
  const items = review.items.map(({ id, record, slot, label, verdict: given, comment }) => ({ id, record, slot, label, verdict: given, comment }))
  // A pick names the one chosen and, when chosen with changes, the changes asked for: a refine round builds on it.
  const pick = pickKind ? { chosen: chosen && { id: chosen.id, record: chosen.record, slot: chosen.slot, label: chosen.label, comment: chosen.comment }, changes } : {}
  const relayed = review.relay === null ? {} : { relay: review.relay }
  const result = decided.length === 1 ? { ...decided[0]!, verdict, items, ...pick, ...relayed } : { verdict, decision: DECISION[verdict], records: decided, items, ...pick, ...relayed }
  yield* (yield* Output).emit({ outcome, result }, `${outcome}: ${decided.map((d) => `${d.run} ${d.step} ${d.decision}`).join(", ")}`)
})).pipe(described(
  "Record a person's overmaind review of published Jam records in the catalog and name the visit's outcome. overmaind runs it with the review on stdin; an answer an agent relayed is recorded as a relay.",
  "jam run decide --json < review.json"
))
