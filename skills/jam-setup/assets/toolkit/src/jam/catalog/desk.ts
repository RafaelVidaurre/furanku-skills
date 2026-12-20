// The review desk backed by the catalog. A step that needs a person's acceptance becomes a
// catalog submission of the subject's unit, and the person's verdict there decides the gate:
// there is one place a person approves anything. An agent's verdict in the catalog decides
// nothing here.
//
// Each gate presents the outputs recorded for that step. Supporting files stay in the run ledger.
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { type ActionOutput, Catalog } from "../../catalog/Catalog.ts"
import type { Actor } from "../../catalog/plugin.ts"
import { PART_COMMENT_MAX } from "../../catalog/records/schemas.ts"
import { fail } from "../../kernel/errors.ts"
import { Git } from "../../kernel/Git.ts"
import { extensionOf, sha256 } from "../../kernel/hash.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { budgetOf } from "../checks/Checks.ts"
import { type Relayed, requestIdOf, ReviewDesk, type ReviewRequest, type Verdict } from "../runs/ReviewDesk.ts"
import { runKey } from "../runs/schema.ts"
import { reviewNote, words } from "./note.ts"
import { capturable, supportingRole } from "./units.ts"

interface Linked {
  readonly id: string
  readonly route: string
  readonly url?: string | undefined
}
type Decided = ActionOutput<"review.get">
type DecidingDecision = NonNullable<Decided["items"][number]["parts"][number]["decision"]>

/** Who decided, for an answer an agent relayed without naming the person. */
const SOMEONE = "a person"
const VIEW_MAX = 50
const CAPTION_MAX = 300
const LABEL_MAX = 300
const TEXT = new Set(["md", "txt"])

const unique = <A>(values: Iterable<A>): Array<A> => [...new Set(values)]
const stem = (path: string): string => (path.split("/").at(-1) ?? path).replace(/\.[^.]+$/, "")
const caption = (text: string): string => text.slice(0, CAPTION_MAX)
const names = (people: ReadonlyArray<string>): string => (people.length <= 1 ? people[0] ?? "" : `${people.slice(0, -1).join(", ")} and ${people.at(-1)}`)

const request = (submission: Linked, hint: string | undefined, reviewer: string | null): ReviewRequest => ({
  submission: submission.id,
  route: submission.route,
  ...(submission.url === undefined ? (hint === undefined ? {} : { hint }) : { url: submission.url }),
  ...(reviewer === null ? {} : { reviewer })
})

/** The desk for one project. `agent` is the name submissions are made under. */
export const catalogDesk = (agent: string): Layer.Layer<ReviewDesk, never, Catalog | Git | ProjectFiles> =>
  Layer.effect(
    ReviewDesk,
    Effect.gen(function*() {
      const catalog = yield* Catalog
      const files = yield* ProjectFiles
      const actor: Actor = { name: agent, kind: "agent" }

      const submit: ReviewDesk["Service"]["submit"] = (context, step, record) =>
        Effect.gen(function*() {
          const { run } = context.ref
          const relay = `record the person's answer instead: jam run review ${run.workflow ? runKey(run) : run.id} ${step.id} --record ${record.id} --accept --relay "<where they answered>: <their words>"`
          // A subject the catalog does not list (work that is not content) is reviewed as work.
          const unit = run.workflow ? null : yield* catalog.run("unit.get", { id: run.id }).pipe(
            Effect.catch((error) => (error.code === "not_found" ? Effect.succeed(null) : Effect.fail(error)))
          )
          const detail = unit?.unit.attrs.attempt === run.n ? unit : null
          const links = new Map((detail?.links ?? []).map((link) => [link.part, link]))
          const targets = (detail?.review.parts ?? []).filter((part) => {
            const link = links.get(part.id)
            if (!part.reviewable || !link) return false
            return record.files.some((file) => file.role === part.role && file.path === link.asset.path)
          })
          const outputs = detail === null ? record.files.filter((file) => !supportingRole(step, file.role) && capturable(file.path)) : []
          // A role whose files are named views of one thing (a turnaround's front, side and back) is
          // one decision, each file a view of it; any other file is decided on its own.
          const viewRoles = new Set((step.produces ?? []).filter((output) => output.keys !== undefined).map((output) => output.role))
          const roleId = (role: string) => `role-${role.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 34) || "files"}`
          const captures = outputs.map((file, index) => ({
            file: file.path, sha256: file.sha256, label: `${words(file.role)} · ${stem(file.path)}`.slice(0, LABEL_MAX),
            shows: viewRoles.has(file.role) ? roleId(file.role) : `file-${index + 1}`
          }))
          let proposal: string | undefined
          if (run.workflow && targets.length + captures.length === 0 && record.files.length === 1) {
            const file = record.files[0]!
            if (!supportingRole(step, file.role) && ["json", "txt", "md"].includes(extensionOf(file.path))) {
              const bytes = yield* files.readBytes(file.path)
              if (sha256(bytes) !== file.sha256) return yield* fail("conflict", "The review file changed since it was recorded")
              const text = Buffer.from(bytes).toString("utf8")
              if (text.length <= 4000) proposal = text
            }
          }
          if (targets.length + captures.length === 0 && !proposal) {
            return yield* fail("unsupported", `nothing of step ${step.id} can be shown in the catalog: no recorded output can be displayed`, {
              fix: `record the review subject with --file <role>=<path> using a displayable recipe output, or ${relay}`
            })
          }
          // A recorded text file is the proposal the person adopts: named, never an unnamed note.
          const proposed = proposal ? [{ id: "file-1", label: `${words(record.files[0]!.role)} · ${stem(record.files[0]!.path)}`.slice(0, LABEL_MAX) }] : []
          const views = [
            ...targets.map((part) => ({ part: part.id, caption: caption(`${step.title}: ${part.label}`) })),
            ...captures.map((file, index) => ({ part: `capture:${index + 1}`, caption: caption(`${step.title}: ${file.label}`) }))
          ].slice(0, VIEW_MAX)
          const brief = TEXT.has(extensionOf(run.brief.path)) ? yield* files.readText(run.brief.path).pipe(Effect.catch(() => Effect.succeed(null))) : null
          const budget = budgetOf(context)
          const title = `${run.workflow ? runKey(run) : run.id} · ${step.title}`
          const decisions = new Map(captures.map((file) => [file.shows, file.shows.startsWith("role-") ? words(outputs.find((out) => roleId(out.role) === file.shows)!.role) : file.label]))
          const labels = [...targets.map((part) => part.label), ...decisions.values(), ...proposed.map((entry) => entry.label)]
          const { ask, brief: note } = reviewNote({
            run,
            recipeTitle: context.recipe.title,
            step,
            record,
            budget: budget.name === null || budget.budget === null ? null : { name: budget.name, budget: budget.budget },
            brief,
            parts: labels
          })
          const decide = [...[...decisions].map(([id, label]) => ({ id, label: label.slice(0, LABEL_MAX) })), ...proposed]
          const item = {
            ...(detail === null ? { title } : { target: { kind: "unit" as const, id: run.id }, parts: targets.map((part) => part.id) }),
            ...(decide.length ? { decide } : {}),
            ...(captures.length ? { captures } : {}),
            ...(views.length ? {views} : {}),
            ...(proposal ? {text: proposal} : {})
          }
          const result = yield* catalog.run(
            "review.submit",
            { title, ask, brief: note, items: [item] },
            // The record's id is the request: submitting it again returns the first submission.
            { actor, requestId: run.workflow ? `jam:${runKey(run)}:${step.id}:${record.id}` : requestIdOf(record) }
          )
          // Who the review waits for is what the recipe says (a person or a role); nothing is guessed.
          return request(result.submission, result.hint, step.reviewer ?? null)
        })

      const outcome = (review: Decided): Verdict | null => {
        const parts = review.items.flatMap((item) => item.parts).filter((part) => part.reviewable)
        // Only a person's verdict counts, for approval and for sending work back alike: given in the
        // catalog, or relayed by an agent with the person's own words (and recorded as a relay).
        const personOf = (decision: DecidingDecision): string | null =>
          decision.by.kind === "human" ? decision.by.name : decision.relay?.by ?? null
        const human = parts.flatMap((part) => (part.decision !== null && personOf(part.decision) !== null && part.verdict !== null ? [{ ...part, verdict: part.verdict, decision: part.decision }] : []))
        const relayOf = (decisions: ReadonlyArray<(typeof human)[number]["decision"]>): { relay?: Relayed } => {
          const relays = decisions.flatMap((decision) => (decision.relay === undefined ? [] : [decision.relay]))
          return relays.length === 0 ? {} : { relay: { channel: unique(relays.map((r) => r.channel)).join("; "), words: unique(relays.map((r) => r.words)).join(" ") } }
        }
        const back = human.filter((part) => part.verdict === "changes" || part.verdict === "rejected")
        if (back.length > 0) {
          const decisions = unique(back.map((part) => part.decision.id)).map((id) => back.find((part) => part.decision.id === id)!.decision)
          // Open notes on the items travel back too: a note on a view names the view it is about.
          const items = new Set(review.items.map((item) => item.id))
          const noted = review.observations.filter((note) => !note.resolved && note.target.item != null && items.has(note.target.item))
          const said = [
            ...unique(decisions.map((decision) => decision.comment.trim()).filter((comment) => comment !== "")),
            ...back.flatMap((part) => {
              const comment = part.decision.partComments[part.id]?.trim() ?? ""
              return comment === "" ? [] : [`${part.label}: ${comment}`]
            }),
            ...noted.map((note) => `${note.viewLabel ?? note.partLabel ?? "Note"}: ${note.body.trim()}`)
          ]
          return {
            state: "returned",
            by: names(unique(decisions.map((decision) => personOf(decision)!))),
            ...relayOf(decisions),
            reason: said.length > 0 ? said.join(" ") : `${back.some((part) => part.verdict === "rejected") ? "rejected" : "changes requested"}: ${back.map((part) => part.label).join(", ")}`,
            rejected: back.every((part) => part.verdict === "rejected")
          }
        }
        if (parts.length === 0 || human.length < parts.length || human.some((part) => part.verdict !== "approved")) return null
        const comments = unique(human.map((part) => part.decision.comment.trim()).filter((comment) => comment !== ""))
        return {
          state: "accepted",
          by: names(unique(human.map((part) => personOf(part.decision)!))),
          ...relayOf(human.map((part) => part.decision)),
          ...(comments.length > 0 ? { comment: comments.join(" ") } : {})
        }
      }

      // The list answers "has anyone decided anything" without reading the submitted files.
      const listed = (submission: string) =>
        Effect.gen(function*() {
          const list = yield* catalog.run("review.list", { q: submission.slice(-6), pageSize: 200 })
          const found = list.submissions.find((candidate) => candidate.id === submission)
          if (found === undefined) return yield* fail("not_found", `review ${submission} is not in this checkout's catalog`)
          return { found, hint: list.hint }
        })

      const verdict: ReviewDesk["Service"]["verdict"] = (submission) =>
        Effect.gen(function*() {
          const { found, hint } = yield* listed(submission)
          const touched = found.items.some((item) => item.summary.approved + item.summary.changes + item.summary.rejected > 0)
          const decided = touched && !found.withdrawn && !found.replacedBy ? outcome(yield* catalog.run("review.get", { submission })) : null
          return decided ?? { state: "pending", request: request(found, hint, null) }
        })

      // The person who answered at this checkout, as the catalog names a person deciding in it.
      const person = Effect.map((yield* Git).userName, (name): Actor => ({ name: name ?? "Local user", kind: "human" }))
      // An answer given elsewhere names no one: the agent that passed it on records it as a relay.
      const relayedBy = (relay: Relayed) => ({ actor, relay: { by: SOMEONE, channel: relay.channel.slice(0, 300), words: relay.words.slice(0, PART_COMMENT_MAX) } })

      const record: ReviewDesk["Service"]["record"] = (submission, judged) =>
        Effect.gen(function*() {
          const { found: review } = yield* listed(submission)
          if (review.withdrawn || review.replacedBy) return yield* fail("conflict", `review ${submission} was withdrawn or replaced`)
          const { actor: by, relay } = judged.relay ? relayedBy(judged.relay) : { actor: yield* person, relay: undefined }
          // A whole verdict per item; the person's words and per-item comments say what it covers.
          for (const item of review.items) {
            yield* catalog.run("review.decide", { submission, item: item.id, whole: judged.verdict, ...(judged.comment ? { comment: judged.comment } : {}), ...(relay ? { relay } : {}) },
              { actor: by, requestId: `${judged.request}:${item.id}`.slice(0, 200) })
          }
        })

      return { submit, verdict, record }
    })
  )
