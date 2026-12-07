# Record the final model

Records the finished 3D model with the reports and pictures that show it is ready.

An agent records the run's current model as one GLB in metres, +Y up, front +Z, with the reports and stills `guide` lists.

Record: `jam run record <run> delivery --file model=<glb> --evidence <label>=<file> --note "<what is delivered>" --tool "<tool used>"`. Jam's `budget-geometry`, `budget-texture` and `delivery-closure` checks must pass. Publish: `jam run publish <run> delivery --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`.

Report the exact record ID from `records[].record` as `{"record":"<record>"}`.

```flow
icon: data
iconColor: teal
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
```

```jam-record
id: delivery
title: Final model and sign-off
needs: ["topology", "uv", "texture"]
produces: [{"role": "model", "kind": "model", "max": 1}]
checks: ["budget-geometry", "budget-texture", "delivery-closure"]
review: human
```
