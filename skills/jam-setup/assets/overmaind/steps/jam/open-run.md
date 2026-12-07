# Open the Jam run

Open the Jam ledger for this workflow. The check returns its exact `run` as `subject:attempt`. Retrying the opening recovers the same attempt.

```flow
icon: rocket
iconColor: blue
check: [node, tools/jam/jam.mjs, run, open-workflow, --json]
outcomes:
  done: The attempt is open.
inputs:
  workflow: The workflow the run follows, by its name under jam/.
  subject: What is being made, as a lowercase id. It names the run.
  brief: What is wanted, in the person's words.
  budget: Budget name from jam.config.json, or null for work without one.
  from: The Jam step the run starts at when earlier work already exists, or null.
```
