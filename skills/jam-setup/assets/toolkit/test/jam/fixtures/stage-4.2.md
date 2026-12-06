# Jam step

Bring one step of a Jam run to a settled record: do its operation, take it through its review gate, and recover a provider job left without a known result. It returns once Jam has accepted or skipped the step, or when a step it builds on is no longer accepted.

```flow
inputs:
  run: "The Jam attempt, as subject:attempt."
  recipe: "The recipe that attempt follows."
  step: "The recipe step to settle."
  from: "The accepted record this step builds on, as the step before it returned it, or null."
outputs:
  outcome: $last.outcome
  record: $last
```

## Read the Jam record

```flow
id: read
check: ["node","tools/jam/jam.mjs","run","observe","--json"]
outcomes:
  settled: "Jam has accepted or skipped this step, or it is not needed."
  work: "The step needs its operation, a revision, or its review."
  jobs: "A paid provider job in this run has no known result or charge."
  recheck: "A step this one builds on is no longer accepted."
with: {"run":"$input.run","recipe":"$input.recipe","step":"$input.step"}
```

Reads what Jam has stored for this step: its record, review and the run's provider jobs. It does not open the files; the operation and its review do that.

| Outcome | Next step |
| --- | --- |
| settled | [end](#end) |
| work | [do](#do) |
| jobs | [resolve](#resolve) |
| recheck | [end](#end) |

## Do the operation or its review

```flow
id: "do"
use: "../../../tools/jam/workflows/perform-and-publish.md"
with: {"run":"$input.run","evidence":"$last","from":"$input.from","toolkit":"tools/jam"}
```

| Outcome | Next step |
| --- | --- |
| done | [read](#read) |

## Resolve a provider job

```flow
id: "resolve"
with: {"run":"$input.run","evidence":"$last","toolkit":"tools/jam"}
```

A paid submission in this run has no known result or charge. Settle it before anything is submitted again, so nothing is paid for twice. The `evidence` input names the job. Look it up with the provider and record what happened: `node tools/jam/jam.mjs job done <run> <job> --actual <charge> --evidence <reference>` when it ran, or `jam job cancelled` or `jam job lost` as the provider's records show. A replacement may be submitted only after the existing job is resolved.

If the outcome cannot be found yet, put this visit on wait with a reason that names the job, the provider and what a person must confirm, including whether the job ran and what it charged.

| Outcome | Next step |
| --- | --- |
| done | [read](#read) |
