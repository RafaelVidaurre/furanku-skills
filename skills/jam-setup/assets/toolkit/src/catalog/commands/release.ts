// Letting stored snapshots go after a review write. A decision, a withdrawal, a removal or a
// submission that replaces another can leave copies that nothing waits on; they are released
// right after the write, under the same reviews lock. The write has already succeeded, so a
// release that fails is left for the next one (or `jam catalog doctor --fix`).
import * as Effect from "effect/Effect"
import type { WriteEnv } from "../action.ts"
import { Snapshots } from "../Snapshots.ts"

/** Release what these submissions (and the ones they replaced) no longer need, as the records are now. */
export const releaseAfter = (env: WriteEnv, submissions: ReadonlyArray<string>): Effect.Effect<void, never, Snapshots> =>
  Effect.flatMap(Snapshots, (snapshots) => Effect.ignore(snapshots.release(env.refresh, { scope: submissions })))
