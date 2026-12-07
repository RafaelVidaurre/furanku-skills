import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import type { Catalog } from "../../catalog/Catalog.ts"
import type { Binding } from "./handoffStore.ts"
import { pending, update } from "./handoffStore.ts"

const launcher = fileURLToPath(new URL("../../../jam.mjs", import.meta.url))
class WorkflowError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Fixed local executable and argv only. execFile errors include the actual claim, so never rethrow them. */
export function jam<A>(root: string, args: string[], stateDir?: string): Promise<A> {
  return new Promise((ok, no) => {
    execFile(
      process.execPath,
      [launcher, "--root", root, ...args, "--json"],
      {
        cwd: root,
        env: { ...process.env, ...(stateDir ? { OVERMAIND_STATE_DIR: stateDir } : {}) },
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (!error) {
          try {
            ok(JSON.parse(stdout))
          } catch {
            no(new WorkflowError("BAD_RESPONSE", "The CLI returned an unreadable response"))
          }
        } else {
          for (const stream of [stdout, stderr]) {
            try {
              const answer = JSON.parse(stream)
              if (typeof answer.error === "string") {
                no(new WorkflowError(answer.error, String(answer.message || answer.error)))
                return
              }
            } catch {
              /* the other stream may hold the structured error */
            }
          }
          no(new WorkflowError("UNAVAILABLE", "The project CLI could not complete the request"))
        }
      }
    )
  })
}

export async function registerWait(root: string, b: Binding) {
  await jam(
    root,
    [
      "pipeline",
      "wait",
      b.rootRun,
      b.visit,
      "--claim",
      b.claim,
      "--approval",
      "--reason",
      "Waiting for a catalog decision",
      "--action-url",
      b.url,
      "--action-label",
      "Open review",
      ...(b.publication ? ["--publication", b.publication, "--relation", "reviewed"] : [])
    ],
    b.stateDir
  )
  update(root, b, "waiting", "Your decision will continue the workflow.")
}

async function deliver(root: string, b: Binding) {
  const next = await jam<{ status?: string; title?: string; inputs?: {evidence?: {action?: string; step?: {title?: string; state?: string}}} }>(
    root,
    [
      "pipeline",
      "done",
      b.rootRun,
      b.visit,
      "--claim",
      b.claim,
      "--result",
      b.result!,
      ...(b.routed ? ["--outcome", JSON.parse(b.result!).decision === "accept" ? "accepted" : "revise"] : []),
      "--leave-unclaimed",
      ...(b.publication ? ["--publication", b.publication, "--relation", "reviewed"] : [])
    ],
    b.stateDir
  )
  const evidence = next.inputs?.evidence
  const step = evidence?.step
  const revision = evidence?.action === "work" && (step?.state === "rejected" || step?.state === "revise")
  const title = step?.title || next.title
  const message = next.status === "finished" ? "Workflow finished."
    : title ? `Workflow continued to ${revision ? "revision of " : ""}${title}.` : "Workflow continued."
  update(root, b, "advanced", message)
}

type LedgerStatus = {
  steps: {
    step: string
    state: string
    reason?: string
    record?: string
    review?: { submission: string }
    decidedReason?: string
    decidedSubmission?: string
    decided?: { actor: string; decision: string }
  }[]
}

export const reconcileReview = (root: string, b: Binding, catalog: Catalog["Service"]) =>
  Effect.gen(function* () {
    if (b.phase === "registering") {
      yield* Effect.tryPromise(() => registerWait(root, b))
      return
    }
    if (b.phase === "delivering") {
      yield* Effect.tryPromise(() => deliver(root, b))
      return
    }
    // An untouched submission is inexpensive to look up, with no ledger process to launch.
    const list = yield* catalog.run("review.list", { q: b.submission.slice(-6), pageSize: 200 })
    const found = list.submissions.find((s) => s.id === b.submission)
    if (!found) return
    if (found.withdrawn || found.replacedBy) {
      update(root, b, "stopped", "Review withdrawn or replaced. The workflow owner must link the current review.")
      return
    }
    if (!found.items.some((i) => i.summary.approved + i.summary.rejected + i.summary.changes > 0)) return
    const status = yield* Effect.tryPromise(() => jam<LedgerStatus>(root, ["run", "status", b.attempt]))
    const step = status.steps.find((s) => s.step === b.step)
    if (step?.record !== b.record || step.review?.submission !== b.submission) {
      update(root, b, "stopped", "Candidate changed. The workflow owner must link the current review.")
      return
    }
    if (step.decided?.actor !== "human" || step.decidedSubmission !== b.submission) return
    const decision = step.decided.decision
    if (!["accepted", "rejected", "revise"].includes(step.state)) {
      update(root, b, "stopped", "The reviewed record is no longer current. Check the Jam evidence before continuing.")
      return
    }
    const result = JSON.stringify({ run: b.attempt, record: b.record, submission: b.submission, decision, ...(step.decidedReason || step.reason ? {reason: step.decidedReason ?? step.reason} : {}) })
    if (update(root, b, "delivering", "Decision recorded. Continuing the workflow…", result)) {
      yield* Effect.tryPromise(() => deliver(root, { ...b, phase: "delivering", result }))
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.sync(() => {
        const error = "cause" in cause ? cause.cause : cause
        if (
          error instanceof WorkflowError &&
          ["STALE_VISIT", "CLAIM_REQUIRED", "STALE_CLAIM", "STALE_OWNER"].includes(error.code)
        ) {
          update(root, b, "stopped", "Ownership changed. The current workflow owner can reconnect this review.")
        } else {
          // Delivery may already have committed; replay the same immutable result on the next pass.
          update(root, b, b.phase, "The catalog is retrying the workflow handoff.")
        }
      })
    )
  )

export const followReviews = (root: string, catalog: Catalog["Service"]) =>
  Effect.forever(
    Effect.gen(function* () {
      const active = yield* Effect.try(() => pending(root))
      yield* Effect.forEach(active, (b) => reconcileReview(root, b, catalog), { concurrency: 2 })
    }).pipe(Effect.ignore, Effect.andThen(Effect.sleep("3 seconds")))
  )
