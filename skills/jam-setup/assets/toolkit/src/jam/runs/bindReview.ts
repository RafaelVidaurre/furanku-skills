import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as Effect from "effect/Effect"
import { Output } from "../../kernel/cli.ts"
import { attempt, attemptPromise, fail } from "../../kernel/errors.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { jam, registerWait } from "./handoff.ts"
import { register, stateDirectory, visitProgress } from "./handoffStore.ts"
import { described } from "../cliSupport.ts"
import { Runs } from "./Runs.ts"
import { latestRecord } from "./schema.ts"
import { requestReview } from "./review.ts"

type Assignment = {
  visit: string
  inputs?: { run: string; evidence?: { record: string; action: string; step?: { id: string; gate?: { required?: string } } } }
}
export const bindReview = Command.make(
  "await-review",
  {
    run: Argument.String("workflow-run"),
    visit: Argument.String("visit"),
    claim: Flag.String("claim")
  },
  ({ run, visit, claim }) =>
    Effect.gen(function* () {
      const files = yield* ProjectFiles
      const root = files.root
      const stateDir = stateDirectory()
      const held = yield* attemptPromise("check workflow ownership", () =>
        jam<Assignment>(root, ["pipeline", "resume", run, "--visit", visit, "--claim", claim], stateDir)
      )
      const evidence = held.inputs?.evidence
      const attemptKey = held.inputs?.run
      const step = evidence?.step?.id
      if (
        held.visit !== visit ||
        !attemptKey ||
        !/^[a-z0-9-]+:[1-9][0-9]*$/.test(attemptKey) ||
        !step ||
        evidence?.action !== "review" ||
        evidence.step?.gate?.required !== "human"
      ) {
        return yield* fail("invalid", "This assignment is not a Jam human review. Follow the workflow's current instructions.")
      }
      const context = yield* (yield* Runs).open(attemptKey)
      const record = latestRecord(context.ref.run, step)
      if (!record || record.id !== evidence.record)
        return yield* fail("conflict", "The candidate changed. Report that change to the workflow before opening a review.")
      // Reuse a recorded submission even when its verdict arrived before this owner bound it.
      const submission = record.submission ?? (yield* requestReview({ run: attemptKey, step }))
      const submissionId = "id" in submission && !("submission" in submission) ? submission.id : submission.submission
      const { ServerState } = yield* Effect.promise(() => import("../../catalog/ServerState.ts"))
      const current = yield* Effect.flatMap(ServerState, (state) => state.recorded).pipe(Effect.provide(ServerState.layerNoDeps))
      const opened = yield* attemptPromise("open the review catalog", () =>
        jam<{ url: string; allowOrigins: string[] }>(root, [
          "catalog",
          "open",
          ...(current?.allowOrigins ?? []).flatMap((o) => ["--allow-origin", o])
        ])
      )
      const origin = opened.allowOrigins[0] ?? new URL(opened.url).origin
      const url = new URL(submission.route, origin).href
      yield* attemptPromise("initialize workflow settings", () => jam(root, ["pipeline", "init"]))
      const config = ".overmaind/extensions.local.json"
      // The chosen origin comes from this checkout's catalog server configuration.
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* files.lock(".overmaind/extensions.local.lock")
          const prior = (yield* files.exists(config)) ? yield* files.readJson(config, { noFollow: true }) : { version: 1 }
          if (!prior || typeof prior !== "object" || !("version" in prior) || prior.version !== 1)
            return yield* fail("invalid", "Invalid local extension settings")
          const origins = "toolOrigins" in prior ? prior.toolOrigins : []
          if (!Array.isArray(origins) || !origins.every((o) => typeof o === "string"))
            return yield* fail("invalid", "Invalid local tool origins")
          if (!origins.includes(origin))
            yield* files.writeJson(config, { ...prior, toolOrigins: [...origins, origin] }, { noFollow: true })
        })
      )
      const staged = yield* Effect.result(
        attemptPromise("stage the review candidate", () =>
          jam<{ receipt: string | null }>(root, ["run", "publish", attemptKey, step, "--record", record.id], stateDir)
        )
      )
      const receipt = staged._tag === "Success" ? staged.success.receipt : null
      const warning =
        staged._tag === "Failure"
          ? "The workflow preview is unavailable. The exact candidate is available in the catalog review."
          : undefined
      const binding = yield* attempt("save workflow handoff", () =>
        register(root, {
          rootRun: run,
          visit,
          claim,
          attempt: attemptKey,
          step,
          record: record.id,
          submission: submissionId,
          url,
          stateDir,
          publication: receipt,
          phase: "registering",
          message: "Connecting this review to the workflow…",
          result: null
        })
      )
      if (binding.phase === "registering") yield* attemptPromise("put workflow on review", () => registerWait(root, binding))
      yield* (yield* Output).emit(
        { url, submission: submissionId, visit, run, warning, next: ["pipeline", "review-watch", run, visit] },
        `Open review: ${url}\nThe catalog continues this workflow when the decision is recorded.${warning ? "\n" + warning : ""}`
      )
    })
).pipe(
  described(
    "Bind the claimed human-review visit to its catalog submission. The catalog continues the workflow after the verdict.",
    "jam run await-review <workflow-run> <visit> --claim <claim>"
  )
)

export const watchReview = Command.make(
  "watch-review",
  {
    run: Argument.String("workflow-run"),
    visit: Argument.String("visit"),
    seconds: Flag.Int("seconds").pipe(Flag.withDefault(60))
  },
  ({ run, visit, seconds }) =>
    Effect.gen(function* () {
      if (seconds < 0 || seconds > 600) return yield* fail("invalid", "Choose --seconds between 0 and 600.")
      const root = (yield* ProjectFiles).root
      const until = Date.now() + 1000 * seconds
      const output = yield* Output
      for (;;) {
        const current = yield* attempt("read review handoff", () => visitProgress(root, run, visit))
        if (!current) return yield* fail("not_found", "This visit has no registered review handoff.")
        if (current.state === "advanced") {
          const assignment = yield* attemptPromise("resume workflow", () => jam(root, ["pipeline", "resume", run]))
          return yield* output.emit(assignment)
        }
        if (current.state === "stopped") return yield* fail("conflict", current.message)
        const remaining = until - Date.now()
        if (remaining <= 0)
          return yield* output.emit(
            { status: "waiting", run, visit, next: ["pipeline", "review-watch", run, visit] },
            current.message
          )
        yield* Effect.sleep(Math.min(remaining, 1500))
      }
    })
).pipe(
  described(
    "Wait for the catalog handoff, then resume the next authored step. On timeout, the same command can be called again.",
    "jam run watch-review <workflow-run> <visit> --seconds 60 --json"
  )
)
