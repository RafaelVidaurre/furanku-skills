// The catalog can report a workflow waiting on an exact submission. The host
// integration owns its credentials, delivery and idempotency.
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type { Catalog } from "../Catalog.ts"

export interface ReviewProgress {
  readonly state: string
  readonly message: string
}
export const ReviewWorkflow = Context.Reference<{
  follow(root: string, catalog: Catalog["Service"]): Effect.Effect<never>
  progress(root: string, submission: string): Promise<ReadonlyArray<ReviewProgress>>
}>("catalog/ReviewWorkflow", { defaultValue: () => ({ follow: () => Effect.never, progress: async () => [] }) })
