// Adapt Jam's current evidence to a named outcome for an overmAInd check.
// External work (generation, requests for review, delivery) stays in agent visits.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import { Output } from "../../kernel/cli.ts"
import { attempt, fail } from "../../kernel/errors.ts"
import { isRecord } from "../../kernel/hash.ts"
import { described } from "../cliSupport.ts"
import { describeNext } from "./next.ts"
import { reviewedStatus } from "./review.ts"
import { Runs } from "./Runs.ts"
import { isAttemptKey, latestRecord } from "./schema.ts"
import { isSettled, type Next } from "./status.ts"

export const observe = Command.make("observe", {}, () => Effect.gen(function*() {
  const input: unknown = yield* attempt("read workflow check input", () => JSON.parse(readFileSync(0, "utf8")), "invalid")
  if (!isRecord(input) || typeof input.run !== "string" || !isAttemptKey(input.run) || typeof input.recipe !== "string") {
    return yield* fail("invalid", "Pass a recipe and an exact Jam run as subject:attempt")
  }
  const opened = yield* (yield* Runs).open(input.run)
  if (opened.recipe.id !== input.recipe) return yield* fail("conflict", `Attempt ${input.run} belongs to recipe ${opened.recipe.id}; expected ${input.recipe}`)
  const { context, status } = yield* reviewedStatus(opened)
  const output = yield* Output
  // The outcome is repeated in the result so a calling workflow can route on it.
  const report = (outcome: string, result: object) => output.emit({ outcome, result: { ...result, outcome } })
  if (status.unsettledJobs.length) return yield* report("jobs", { run: input.run, jobs: status.unsettledJobs })
  if (input.step === undefined) {
    const ids = new Set(status.steps.map(step => step.step))
    if (!Array.isArray(input.steps) || input.steps.length !== ids.size || !input.steps.every(id => ids.delete(id))) {
      return yield* fail("conflict", "Recipe steps changed. Update the Markdown workflow to cover the current recipe before finishing.")
    }
    if (!status.settled) return yield* report("recheck", { unsettled: status.steps.filter(step => !isSettled(step.state)) })
    const complete = !context.recipe.deliverable || status.delivered || status.deliveredTo !== undefined
    return yield* report(complete ? "complete" : "deliver", { run: input.run, record: status.run, deliveredTo: status.deliveredTo ?? null })
  }
  const step = status.steps.find(candidate => candidate.step === input.step)
  if (!step) return yield* fail("conflict", `Recipe ${input.recipe} has no step ${String(input.step)}`)
  if (input.recoverImage === true) {
    const record = latestRecord(context.ref.run, step.step)
    if (record?.provenance?.kind === "imported" && !isSettled(step.state) && step.state !== "review") {
      return yield* report("restore", { ...step, files: record.files.map(file => file.path), source: record.provenance.source })
    }
    return yield* report("continue", step)
  }
  if (isSettled(step.state)) {
    // The settled record's files go with it, so the next step can name what it builds on.
    const record = opened.ref.run.steps[step.step]?.records.find(candidate => candidate.id === step.record)
    // Notify only the advancing Jam invocation. Standalone inspection has no post-commit work.
    const {JAM_SETTLED_VISITS: signals, OVERMAIND_RUN_ID: run, OVERMAIND_VISIT_ID: visit} = process.env
    if (record && signals && run && visit && /^[a-f0-9-]{36}$/.test(run) && /^[a-f0-9-]{36}$/.test(visit)) {
      yield* attempt("queue stage publication", () => writeFileSync(join(signals, run + "." + visit), process.cwd(), {mode: 0o600}))
    }
    return yield* report("settled", { ...step, files: (record?.files ?? []).map(({ role, key, path }) => ({ role, ...(key === undefined ? {} : { key }), path })) })
  }
  if (step.state === "waiting" || step.state === "blocked") return yield* report("recheck", step)
  const action: Next = step.state === "review"
    ? { action: "review", step: step.step, gate: step.gate.required }
    : { action: "work", step: step.step, why: step.reason ?? step.state }
  const details = yield* describeNext(context, { ...status, next: action }, input.run)
  const commands = action.action === "review" && step.gate.required === "human" ? [
    { when: "to publish the candidate and wait for the person's review in the overmaind viewer", command: "jam pipeline review <root-run> <visit> --claim <claim>" },
    { when: "after telling the person where to answer, to wait for the next assignment", command: "jam pipeline review-watch <run> <visit> --json" }
  ] : details.commands
  // Existing project graphs route both actions through their work branch.
  const outcome = input.separateReview === true && action.action === "review" ? "review" : "work"
  return yield* report(outcome, { ...details, commands, record: step.record, reason: step.reason })
})).pipe(described("Read legacy workflow inputs from stdin and report the Jam record, gate or pending jobs for this visit.", "jam run observe --json"))
