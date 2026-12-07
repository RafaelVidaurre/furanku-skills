import { readFileSync } from "node:fs"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { decode } from "../../kernel/decode.ts"
import { attempt, fail } from "../../kernel/errors.ts"
import { Output } from "../../kernel/cli.ts"
import { described } from "../cliSupport.ts"
import { Id, SubjectId, Text } from "../common.ts"
import { startRun } from "./start.ts"

const Opening = Schema.Struct({
  workflow: Id, subject: SubjectId, brief: Text, budget: Schema.NullOr(Id), from: Schema.NullOr(Id),
  start: Schema.optionalKey(Id), model: Schema.optionalKey(Text), source: Schema.optionalKey(Text)
})

export const openWorkflow = Command.make("open-workflow", {}, () => Effect.gen(function*() {
  const owner = process.env.OVERMAIND_RUN_ID
  if (!owner) return yield* fail("invalid", "Run this check from the opening workflow visit")
  const input = yield* decode(Opening, {what: "workflow opening"})(yield* attempt("read workflow inputs", () => JSON.parse(readFileSync(0, "utf8")), "invalid"))
  if (input.model && (!input.source || !input.start || !input.from)) {
    return yield* fail("invalid", "A supplied model needs its source, named start and entry step")
  }
  const opened = yield* startRun({
    recipe: input.workflow, workflowOwner: owner, id: input.subject, briefText: input.brief,
    budget: input.budget ?? undefined, from: input.from ?? undefined, human: [],
    opening: input.start && input.from ? {start: input.start, outcome: input.from} : undefined
  })
  yield* (yield* Output).emit({outcome: input.model ? input.from : "done", result: {run: opened.attempt, notes: opened.notes, ...(input.model ? {model: input.model, source: input.source} : {})}})
})).pipe(described("Open the exact Jam attempt for an overmAInd visit. Repeating an opening recovers its attempt.", "jam run open-workflow --json"))
