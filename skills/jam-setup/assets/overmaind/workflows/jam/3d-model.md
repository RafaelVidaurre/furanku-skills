# 3D model, unrigged and textured

One unrigged, textured 3D model as glTF, from a brief or from an existing model that needs one operation: reduce a scan, unwrap a hand-made mesh, retexture a bought one. Each stage is measured against the run's budget.

```flow
icon: cube
iconColor: teal
categories: [Art, 3D]
inputs:
  subject: What is being made, as a lowercase id such as oak-barrel. It names the Jam run.
  brief: What is wanted, in the person's words.
  budget: Budget name from jam.config.json that topology and textures are measured against.
  image: Project path of a concept image the person supplies.
  model: Project path of the existing model.
  entry: The one operation the existing model needs first, as topology, uv or texture.
  source: Who made the supplied file and why the project may use it.
startBy: inputs
starts:
  brief:
    at: open
    inputs: [subject, brief, budget]
    description: New model from a brief
  image:
    at: open-with-image
    inputs: [subject, brief, budget, image, source]
    description: New model from a supplied concept image
  model:
    at: open-with-model
    inputs: [subject, brief, budget, model, entry, source]
    description: One operation on an existing model
outputs:
  delivered: $last
```

```jam-workflow
style: true
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-model
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  from: null
```

| Outcome | Next step |
| --- | --- |
| done | [Concept image](#concept) |

## Open the run for the supplied concept

```flow
id: open-with-image
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-model
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  from: null
```

| Outcome | Next step |
| --- | --- |
| done | [Supplied concept image](#supplied-concept) |

## Open the run at the model's entry step

```flow
id: open-with-model
check: [node, tools/jam/jam.mjs, run, open-workflow, --json]
with:
  workflow: 3d-model
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  model: $input.model
  start: model
  from: $input.entry
  source: $input.source
outcomes:
  topology: The model enters at topology.
  uv: The model enters at UV layout.
  texture: The model enters at texturing.
```

The toolkit opens one Jam attempt that starts at the stage `entry` names, and passes `model` with its `source` on to that stage.

| Outcome | Next step |
| --- | --- |
| topology | [Topology to budget](#topology) |
| uv | [UV layout](#uv) |
| texture | [Textures and materials](#texture) |

## Concept image

```flow
id: concept
call: ./concept-image.md
start: brief
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#concept
```

| Outcome | Next step |
| --- | --- |
| done | [Five-view turnaround](#turnaround) |

## Supplied concept image

```flow
id: supplied-concept
call: ./concept-image.md
start: image
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#concept
  image: $input.image
  source: $input.source
```

## Five-view turnaround

```flow
id: turnaround
use: ../../steps/jam/turnaround.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#turnaround
```

## Review the turnaround

```flow
id: review-turnaround
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: turnaround
```

| Outcome | Next step |
| --- | --- |
| accepted | [Generated mesh](#mesh) |
| revise | [Five-view turnaround](#turnaround) |

## Generated mesh

```flow
id: mesh
use: ../../steps/jam/mesh.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#mesh
```

## Topology to budget

```flow
id: topology
use: ../../steps/jam/topology.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#topology
  from: $last
```

| Outcome | Next step |
| --- | --- |
| reduced | [UV layout](#uv) |
| complete | [Record the final model](#final) |

## UV layout

```flow
id: uv
use: ../../steps/jam/uv.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#uv
  from: $last
```

## Textures and materials

```flow
id: texture
use: ../../steps/jam/texture.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#texture
  from: $last
```

## Record the final model

```flow
id: final
use: ../../steps/jam/final-model.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/asset.md#delivery
```

## Sign off the model

```flow
id: sign-off
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: delivery
```

| Outcome | Next step |
| --- | --- |
| accepted | [Deliver](#deliver) |
| revise | [Trace the change to its stage](#trace) |

## Trace the change to its stage

```flow
id: trace
with:
  run: $first.run
  feedback: $last
outcomes:
  mesh: The shape itself is wrong.
  topology: Geometry, size or pivot is wrong.
  uv: Seams or texel density are wrong.
  texture: Only the surface is wrong.
```

An agent reads the person's reason in `feedback.reason` and picks the earliest stage that must change, among the stages `jam run status <run>` shows this run has recorded.

Report that stage as the outcome with `{"model": "<the accepted glb that stage starts from>"}`.

| Outcome | Next step |
| --- | --- |
| mesh | [Generated mesh](#mesh) |
| topology | [Topology to budget](#topology) |
| uv | [UV layout](#uv) |
| texture | [Textures and materials](#texture) |

## Deliver

```flow
id: deliver
use: ../../steps/jam/deliver.md
with:
  run: $first.run
```
