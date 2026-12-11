// A Jam human gate inside an overmaind workflow: the candidate is published on the claimed visit
// and the visit waits for overmaind's review of kind jam/catalog. overmaind draws the review; when
// the person answers, it runs `jam run decide`, which records the verdicts in the catalog and names
// the visit's outcome. Reviews outside overmaind still use the catalog (jam run request-review).
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as Effect from "effect/Effect"
import { Output } from "../../kernel/cli.ts"
import { attemptPromise, fail } from "../../kernel/errors.ts"
import { extensionOf, isRecord } from "../../kernel/hash.ts"
import { Process } from "../../kernel/Process.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { budgetOf } from "../checks/Checks.ts"
import { described } from "../cliSupport.ts"
import { stepOf } from "../recipes/resolve.ts"
import { Toolkit } from "../Toolkit.ts"
import { jam } from "./launch.ts"
import { requestReview } from "./review.ts"
import { Runs } from "./Runs.ts"
import { isAttemptKey, latestRecord } from "./schema.ts"

/** The overmaind review kinds Jam's extension manifest declares: judge each item, or choose one. */
const REVIEW_KIND = "jam/catalog"
const PICK_KIND = "jam/pick"

type Assignment = {
  visit: string
  outcomes?: string[]
  root: string
  activeRun: string
  inputs?: { run: string; step?: string; record?: string; evidence?: { record: string; action: string; step?: { id: string; gate?: { required?: string } } } }
}
type Visit = {
  id: string
  step: string
  ended?: string
  outcome?: string
  superseded?: string
  children?: string[]
  waits?: Array<{ review?: string; until?: string }>
}
type History = { run: string; parent?: string; visits: Visit[] }

const reviewArgs = {
  run: Argument.String("workflow-run"),
  visit: Argument.String("visit"),
  claim: Flag.String("claim"),
  pick: Flag.Boolean("pick").pipe(Flag.withDescription("The person chooses one of the published items"), Flag.withDefault(false))
}

const requireScopedReviews = (root: string) => Effect.gen(function* () {
  const toolkit = yield* Toolkit
  const processRunner = yield* Process
  const help = yield* processRunner.text(process.execPath, [toolkit.path("node_modules/overmaind/bin/overmaind"), "wait", "--help"], { cwd: root, timeoutMs: 10_000 })
  // The upstream development build and the last release can report the same version.
  if (!/^\s*--review-publication\s/m.test(help)) {
    const pkg = yield* toolkit.readJson("node_modules/overmaind/package.json")
    const installed = isRecord(pkg) && typeof pkg.version === "string" ? ` ${pkg.version}` : ""
    return yield* fail("unsupported", `Jam review replacement requires an overmAInd version with wait --review-publication. The installed overmAInd${installed} lacks it.`, {
      fix: "Upgrade the toolkit with jam-setup from a release that bundles scoped reviews. See docs/review.md before upgrading an active workflow."
    })
  }
})

const bindCandidate = ({ run, visit, claim, pick, replacement }: {
  run: string
  visit: string
  claim: string
  pick: boolean
  replacement?: string
}) =>
    Effect.gen(function* () {
      const files = yield* ProjectFiles
      const root = files.root
      if (replacement !== undefined) yield* requireScopedReviews(root)
      const held = yield* attemptPromise("check workflow ownership", () =>
        jam<Assignment>(root, ["pipeline", "resume", run, "--visit", visit, "--claim", claim])
      )
      const evidence = held.inputs?.evidence
      const attemptKey = held.inputs?.run
      const routed = held.outcomes?.length === 2 && held.outcomes.includes("accepted") && held.outcomes.includes("revise")
      const stepId = routed ? held.inputs?.step : evidence?.step?.id
      const expected = routed ? held.inputs?.record : evidence?.record
      if (
        held.visit !== visit ||
        !attemptKey ||
        !isAttemptKey(attemptKey) ||
        !stepId ||
        !expected ||
        (!routed && (evidence?.action !== "review" || evidence.step?.gate?.required !== "human"))
      ) {
        return yield* fail("invalid", "This assignment is not a Jam human review. Follow the workflow's current instructions.")
      }
      const context = yield* (yield* Runs).open(attemptKey)
      const record = latestRecord(context.ref.run, stepId)
      if (routed || context.ref.run.workflow) {
        const owner = context.ref.run.workflow?.owner
        let ancestor: string | undefined = held.activeRun
        while (owner && ancestor && ancestor !== owner && ancestor !== held.root) {
          const history: History = yield* attemptPromise("read parent workflow", () => jam<History>(root, ["pipeline", "history", ancestor!]))
          ancestor = history.parent
        }
        if (!owner || ancestor !== owner) return yield* fail("conflict", "This workflow does not own the supplied Jam attempt")
      }
      if (!record || record.id !== (replacement ?? expected)) {
        return yield* fail("conflict", `The candidate changed. Report the latest record with "jam pipeline review-replace ${run} ${visit} --claim <claim> --record ${record?.id ?? "<record-id>"}".`)
      }
      let kind = pick ? PICK_KIND : REVIEW_KIND
      if (replacement !== undefined) {
        if (replacement === expected) {
          return yield* fail("invalid", "This record is already the candidate named by the assignment. Use jam pipeline review.")
        }
        if (!context.ref.run.steps[stepId]?.records.some((candidate) => candidate.id === expected)) {
          return yield* fail("conflict", "The candidate named by the assignment does not belong to this Jam attempt and step.")
        }
        const history = yield* attemptPromise("read the current review", () => jam<History>(root, ["pipeline", "history", held.activeRun]))
        const lastWait = history.visits.find((candidate) => candidate.id === visit)?.waits?.at(-1)
        if (lastWait?.review === PICK_KIND && !lastWait.until) kind = PICK_KIND
      }
      // The catalog keeps the review: decide records the person's verdicts on this submission.
      const submission = record.submission?.id ?? (yield* requestReview({ run: attemptKey, step: stepId, record: record.id })).submission
      const { receipt } = yield* attemptPromise("publish the review candidate", () =>
        jam<{ receipt: string | null }>(root, ["run", "publish", attemptKey, stepId, "--record", record.id])
      )
      if (!receipt) {
        return yield* fail("unsupported", `Record ${record.id} has no image, model or sound the overmaind viewer can show`, {
          fix: `give the person the link from "jam run request-review ${attemptKey} ${stepId} --record ${record.id}", relay their answer with "jam run review ${attemptKey} ${stepId} --record ${record.id} --accept|--revise --relay \"<where they answered>: <their words>\"", then finish this visit with "jam pipeline done ${run} ${visit} --claim <claim>"${routed ? " --outcome accepted|revise" : ""}`
        })
      }
      const step = stepOf(context.recipe, stepId)
      const brief = ["md", "txt"].includes(extensionOf(context.ref.run.brief.path))
        ? yield* files.readText(context.ref.run.brief.path).pipe(Effect.catch(() => Effect.succeed(null)))
        : null
      const budget = budgetOf(context)
      // Loaded here: a ledger command loads none of the catalog.
      const { reviewNote, words } = yield* Effect.promise(() => import("../catalog/note.ts"))
      const { brief: question } = reviewNote({
        run: context.ref.run,
        recipeTitle: context.recipe.title,
        step,
        record,
        budget: budget.name === null || budget.budget === null ? null : { name: budget.name, budget: budget.budget },
        brief,
        parts: [...new Set(record.files.map((file) => words(file.role)))]
      })
      const waited = yield* attemptPromise("ask for the review", () =>
        jam<{ publication?: { route?: string }; review?: { items?: ReadonlyArray<{ id: string; label: string; slot?: string | null; views?: ReadonlyArray<string> }> } }>(root, [
          "pipeline", "wait", run, visit, "--claim", claim,
          "--reason", `Review ${step.title.toLowerCase()} of ${attemptKey}`,
          "--question", question,
          "--review", kind,
          "--publication", receipt, "--relation", "made",
          ...(replacement === undefined ? [] : ["--review-publication", receipt])
        ])
      )
      const route = waited.publication?.route
      // The items the person judges; an agent relaying their answer names each by its id.
      // A record judged once lists the files shown with it as its views.
      const items = (waited.review?.items ?? []).map(({ id, label, slot, views }) => ({ id, label, ...(views ? { slot: slot ?? null, views } : {}) }))
      yield* (yield* Output).emit(
        { run, visit, activeRun: held.activeRun, record: record.id, submission, receipt, items, ...(route ? { route } : {}), next: ["pipeline", "review-watch", held.activeRun, visit] },
        `Waiting for the person's review in the overmaind viewer${route ? ` (${route})` : ""}. Open it with: jam pipeline viewer`
      )
    })

export const bindReview = Command.make("await-review", reviewArgs, bindCandidate).pipe(
  described(
    "Publish the claimed human-review visit's candidate and wait for the person's overmaind review (jam/catalog). Their verdicts are recorded in the catalog and decide the visit's outcome.",
    "jam run await-review <workflow-run> <visit> --claim <claim> [--pick]"
  )
)

export const replaceReview = Command.make("replace-review", {
  ...reviewArgs,
  record: Flag.String("record").pipe(Flag.withDescription("The latest record on the claimed review's Jam attempt and step"))
}, ({ record, ...args }) => bindCandidate({ ...args, replacement: record })).pipe(
  described(
    "Review the latest record on a claimed Jam human-review visit after its candidate changed. Earlier publications stay in history. Requires scoped reviews in overmAInd.",
    "jam pipeline review-replace <root-run> <visit> --claim <claim> --record <record-id> [--pick]"
  )
)

/** The run that holds a visit: the named run or one it called. */
const findVisit = (root: string, run: string, visit: string) =>
  Effect.gen(function* () {
    const queue = [run]
    const seen = new Set<string>()
    while (queue.length) {
      const id = queue.shift()!
      if (seen.has(id)) continue
      seen.add(id)
      const history = yield* attemptPromise("read workflow history", () => jam<History>(root, ["pipeline", "history", id]))
      const found = history.visits.find((candidate) => candidate.id === visit)
      if (found) return { history, visit: found }
      queue.push(...history.visits.flatMap((candidate) => candidate.children ?? []))
    }
    return yield* fail("not_found", `No visit ${visit} in workflow run ${run}`)
  })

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
        const current = yield* findVisit(root, run, visit)
        if (current.visit.superseded) return yield* fail("conflict", "The workflow replaced this review. Resume the workflow for its current work.")
        if (current.visit.ended) {
          let top = current.history
          while (top.parent) top = yield* attemptPromise("read parent workflow", () => jam<History>(root, ["pipeline", "history", top.parent!]))
          const assignment = yield* attemptPromise("resume workflow", () => jam(root, ["pipeline", "resume", top.run]))
          return yield* output.emit(assignment)
        }
        const remaining = until - Date.now()
        if (remaining <= 0)
          return yield* output.emit(
            { status: "waiting", run, visit, next: ["pipeline", "review-watch", run, visit] },
            "Still waiting for the person's review."
          )
        yield* Effect.sleep(Math.min(remaining, 2000))
      }
    })
).pipe(
  described(
    "Wait for the person's overmaind review of a visit, then resume the workflow's next work. On timeout, the same command can be called again.",
    "jam run watch-review <workflow-run> <visit> --seconds 60 --json"
  )
)
