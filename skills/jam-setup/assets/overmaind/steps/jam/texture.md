# Textures and materials

Paints the model's surfaces and assigns its materials.

An agent textures the model in `from` and assigns its materials with `jam-3d-texture`, following `guide`.

A supplied model (`from.source` set) is recorded with `--source "<source>" --source-evidence <origin note>`. Paid routes go through `jam job open`.

Record and self-review: `jam run record <run> texture --file model=<glb> --evidence texture-report=<json> --evidence lit=<png> --evidence unlit=<png> --note "<what was done>" --tool "<tool used>" --accept "<what you checked>"`. Jam's `budget-texture` check must pass. Publish: `jam run publish <run> texture --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`. Report `{"model": "<glb>"}`.

```flow
icon: brush
iconColor: pink
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
  from: 'The model to work on, as {"model": "<project path>"}, with "source" set when the person supplied it.'
```

```jam-record
id: texture
title: Textures and materials
needs: ["uv"]
paid: true
produces: [{"role": "model", "kind": "model", "max": 1}]
checks: ["budget-texture"]
```
