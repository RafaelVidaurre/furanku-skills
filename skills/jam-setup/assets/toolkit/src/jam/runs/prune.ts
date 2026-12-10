// Pruning: delete what run folders hold that no record needs, so scratch does not grow without end.
// Records point at files by path and never keep a copy, so the only safe deletion is one that knows
// every path every run still names; this is that deletion.
import * as Effect from "effect/Effect"
import type { ToolError } from "../../kernel/errors.ts"
import { isUnder } from "../../kernel/hash.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { Config } from "../config/Config.ts"
import { LOCAL_STATE_DIR } from "../layout.ts"
import { Recipes } from "../recipes/Recipes.ts"
import { Runs } from "./Runs.ts"
import { runKey, type Run, type StepRecord } from "./schema.ts"

export interface PruneOptions {
  /** Subjects or attempts to prune; none means every run in a scratch root. */
  readonly runs: ReadonlyArray<string>
  /** Files changed within this many hours are kept: work in progress is not recorded yet. */
  readonly idleHours: number
  /** Also delete files that only superseded records name. */
  readonly history: boolean
  readonly apply: boolean
}

export interface PrunedFile {
  readonly path: string
  readonly size: number
  /** loose: no record names it. history: only records a newer record of their step replaced name it. */
  readonly why: "loose" | "history"
}

export interface PruneAttempt {
  readonly run: string
  readonly dir: string
  readonly files: ReadonlyArray<PrunedFile>
  readonly bytes: number
  /** Files kept only because they changed within the idle window. */
  readonly recent: number
}

export interface PruneResult {
  readonly applied: boolean
  readonly idleHours: number
  readonly history: boolean
  readonly attempts: ReadonlyArray<PruneAttempt>
  readonly files: number
  readonly bytes: number
  /** Attempts left alone, with why. */
  readonly skipped: ReadonlyArray<{ readonly run: string; readonly reason: string }>
}

const pathsOf = (record: StepRecord): ReadonlyArray<string> => [
  ...record.files.map((file) => file.path),
  ...record.inputs.map((file) => file.path),
  ...record.evidence.map((file) => file.path),
  ...(record.metrics?.model === undefined ? [] : [record.metrics.model]),
  ...(record.provenance?.sourceEvidence === undefined ? [] : [record.provenance.sourceEvidence])
]

/** Every path a run names outside its records' history: brief, current records, job requests and job evidence. */
const livePaths = (run: Run): ReadonlyArray<string> => [
  run.brief.path,
  ...Object.values(run.steps).flatMap((log) => {
    const current = log.records.at(-1)
    return current === undefined ? [] : pathsOf(current)
  }),
  ...run.jobs.flatMap((job) => [job.request.path, ...job.history.flatMap((entry) => (entry.evidence === undefined ? [] : [entry.evidence]))])
]

const historyPaths = (run: Run): ReadonlyArray<string> =>
  Object.values(run.steps).flatMap((log) => log.records.slice(0, -1).flatMap(pathsOf))

export const pruneRuns = (options: PruneOptions): Effect.Effect<PruneResult, ToolError, Runs | ProjectFiles | Config | Recipes> =>
  Effect.gen(function*() {
    const runs = yield* Runs
    const files = yield* ProjectFiles
    const config = yield* (yield* Config).load
    const recipes = yield* Recipes
    const scratchRoots = [config.roots.scratch]
    for (const entry of yield* recipes.list) {
      const recipe = yield* recipes.get(entry.id).pipe(Effect.catch(() => Effect.succeed(null)))
      if (recipe?.roots.scratch !== undefined) scratchRoots.push(recipe.roots.scratch)
    }

    // References are gathered from every run, delivered or not: a record may stand on another run's file.
    const { runs: all, unreadable } = yield* runs.scan
    const live = new Set(all.flatMap((ref) => livePaths(ref.run)))
    const history = new Set(all.flatMap((ref) => historyPaths(ref.run)))
    const runDirs = all.map((ref) => ref.dir)
    const skipped: Array<{ run: string; reason: string }> = unreadable.map((entry) => ({ run: entry.path, reason: `unreadable: ${entry.message}` }))

    const wanted = options.runs.length === 0
      ? all
      : yield* Effect.forEach(options.runs, (reference) =>
        // An attempt names its scratch folder and its delivered copy alike.
        Effect.map(runs.find(reference), (found) => all.filter((ref) => ref.run.id === found.run.id && (!reference.includes(":") || ref.run.n === found.run.n))))
        .pipe(Effect.map((groups) => [...new Map(groups.flat().map((ref) => [ref.path, ref])).values()]))

    const cutoff = Date.now() - options.idleHours * 3_600_000
    const attempts: Array<PruneAttempt> = []
    for (const ref of [...wanted].sort((a, b) => a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0)) {
      const name = runKey(ref.run)
      if (ref.delivered || !scratchRoots.some((root) => isUnder(root, ref.dir))) {
        if (options.runs.length > 0) skipped.push({ run: name, reason: `${ref.dir} is not in a scratch root; delivered work is tracked and kept` })
        continue
      }
      if ((yield* files.lockHolder(runs.lockPath(ref.path))) !== null) {
        skipped.push({ run: name, reason: `locked by a command writing it; if that command crashed, "jam run unlock ${name}" first` })
        continue
      }
      // Another run's folder inside this one belongs to that run.
      const nested = runDirs.filter((dir) => dir !== ref.dir && isUnder(ref.dir, dir))
      const found = yield* files.walkStats(ref.dir, {
        skip: (path, kind) => kind === "directory" && (path.split("/").at(-1) === LOCAL_STATE_DIR || nested.includes(path))
      })
      const chosen: Array<PrunedFile> = []
      let recent = 0
      for (const file of found) {
        if (file.path === ref.path || file.path === runs.lockPath(ref.path) || live.has(file.path)) continue
        const why = history.has(file.path) ? "history" : "loose"
        if (why === "history" && !options.history) continue
        if (file.mtimeMs > cutoff) {
          recent++
          continue
        }
        chosen.push({ path: file.path, size: file.size, why })
      }
      if (chosen.length === 0 && recent === 0) continue
      attempts.push({ run: name, dir: ref.dir, files: chosen, bytes: chosen.reduce((sum, file) => sum + file.size, 0), recent })
    }

    if (options.apply) {
      for (const attempt of attempts) {
        const emptied = new Set<string>()
        for (const file of attempt.files) {
          yield* files.remove(file.path, { noFollow: true })
          for (let dir = file.path.slice(0, file.path.lastIndexOf("/")); dir !== attempt.dir && isUnder(attempt.dir, dir); dir = dir.slice(0, dir.lastIndexOf("/"))) emptied.add(dir)
        }
        // Folders the deletion left empty go too, deepest first; the run folder itself stays.
        for (const dir of [...emptied].sort((a, b) => b.length - a.length)) {
          const left = yield* files.list(dir, { noFollow: true }).pipe(Effect.catch(() => Effect.succeed(null)))
          if (left !== null && left.length === 0) yield* files.remove(dir, { noFollow: true })
        }
      }
    }

    return {
      applied: options.apply,
      idleHours: options.idleHours,
      history: options.history,
      attempts,
      files: attempts.reduce((sum, attempt) => sum + attempt.files.length, 0),
      bytes: attempts.reduce((sum, attempt) => sum + attempt.bytes, 0),
      skipped
    }
  })

export interface PruneSummary {
  readonly files: number
  readonly bytes: number
}

/**
 * The pruning Jam does on its own at points where it is always safe: after a record, when a new
 * attempt starts, after delivery. It deletes and reports what it deleted, and never fails the
 * command it follows: a file it could not delete is left for the next time.
 */
export const autoPrune = (attempts: ReadonlyArray<string>, options: { readonly history: boolean; readonly idleHours: number }): Effect.Effect<PruneSummary | undefined, never, Runs | ProjectFiles | Config | Recipes> =>
  attempts.length === 0
    ? Effect.succeed(undefined)
    : pruneRuns({ runs: attempts, history: options.history, idleHours: options.idleHours, apply: true }).pipe(
      Effect.map((result) => (result.files === 0 ? undefined : { files: result.files, bytes: result.bytes })),
      Effect.catch(() => Effect.succeed(undefined))
    )

/** How long a file no record names stays when Jam prunes on its own. */
export const AUTO_IDLE_HOURS = 24

export const prunedText = (pruned: PruneSummary | undefined, where: string): string | undefined =>
  pruned === undefined ? undefined : `cleared ${pruned.files} file(s), ${(pruned.bytes / 1048576).toFixed(1)} MiB, that no record names from ${where} (jam run prune explains)`
