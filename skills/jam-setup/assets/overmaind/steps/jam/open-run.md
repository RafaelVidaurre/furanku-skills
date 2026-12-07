# Open the Jam run

The toolkit opens one Jam attempt for the workflow from the brief, or recovers the same attempt when the opening is retried.

It reports `{"run": "<subject>:<attempt>", "notes": [...]}`, where `notes` carries reminders about the attempt's style and budget.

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
