# UV layout

Unwraps the model's surface flat so it can be textured.

An agent lays out the UVs of the model in `from` with `jam-3d-uv`, following `guide`.

A supplied model (`from.source` set) is recorded with `--source "<source>" --source-evidence <origin note>`.

Record and self-review: `jam run record <run> uv --file model=<glb> --evidence uv-report=<json> --evidence uv-layout=<png> --evidence uv-checker=<png> --note "<what was done>" --tool "<tool used>" --accept "<what you checked>"`. Publish: `jam run publish <run> uv --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`. Report `{"model": "<glb>"}`.

```flow
icon: doc
iconColor: indigo
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
  from: 'The model to work on, as {"model": "<project path>"}, with "source" set when the person supplied it.'
```

```jam-record
id: uv
title: UV layout
needs: ["topology"]
paid: true
produces: [{"role": "model", "kind": "model", "max": 1}]
```
