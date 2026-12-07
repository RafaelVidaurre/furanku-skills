# Topology to budget

Rebuilds the model's geometry so it fits the triangle budget.

An agent brings the model in `from` to the run budget's triangle target with `jam-3d-retopo`, following `guide`.

A model already within budget is recorded as it is, with its report. A supplied model (`from.source` set) is recorded with `--source "<source>" --source-evidence <origin note>`. Paid remesh routes go through `jam job open`.

Record and self-review: `jam run record <run> topology --file model=<glb> --evidence topology-report=<json> --evidence wire=<png> --note "<what was done>" --tool "<tool used>" --accept "<what you checked>"`. Jam's `budget-geometry` check must pass. Publish: `jam run publish <run> topology --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`. Report `reduced` with `{"model":"<glb>"}`. If this operation also produced finished UVs and textures, record `topology uv texture` together with the evidence for all three and report `complete` with the model path.

```flow
icon: chart
iconColor: orange
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
  from: 'The model to work on, as {"model": "<project path>"}, with "source" set when the person supplied it.'
outcomes:
  reduced: Topology alone is recorded.
  complete: Topology, UVs and textures are recorded together in one call.
```

```jam-record
id: topology
title: Topology to budget
needs: ["mesh"]
paid: true
produces: [{"role": "model", "kind": "model", "max": 1}]
checks: ["budget-geometry"]
```
