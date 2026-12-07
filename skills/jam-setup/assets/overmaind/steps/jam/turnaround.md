# Five-view turnaround

Draws the approved concept from five angles so it can be modelled.

An agent makes front, left, back, right and three-quarter views of the run's accepted concept with `jam-turnaround`, following `guide`.

Paid: open the job with `jam job open` before submitting; settle it with `jam job done` or `jam job failed`. A subject whose sides match may reuse a side view; record it with `--symmetric`. When the current record was returned with a reviewer's words, work from them.

Record: `jam run record <run> turnaround --file view:front=<png> --file view:left=<png> --file view:back=<png> --file view:right=<png> --file view:three-quarter=<png> --job <job> --note "<what was made>"`. Jam's `turnaround-views` check must pass. Publish: `jam run publish <run> turnaround --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`.

Report the exact record ID from `records[].record` as `{"record":"<record>"}`.

```flow
icon: image
iconColor: violet
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
```

```jam-record
id: turnaround
title: Five-view turnaround
needs: ["concept"]
paid: true
produces: [{"role": "view", "kind": "image", "keys": ["front", "left", "back", "right", "three-quarter"]}]
checks: ["turnaround-views"]
review: human
```
