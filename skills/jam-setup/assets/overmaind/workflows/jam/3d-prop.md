# Rigid 3D prop

One rigid, unrigged 3D model at its real size with its pivot set, as glTF: an object that moves, if at all, as one piece. Collision shapes are made when the engine adapter has a collision convention; engine import happens when the adapter imports static models.

```flow
icon: cube
iconColor: teal
categories: [Art, 3D]
inputs:
  subject: What is being made, as a lowercase id such as oak-barrel. It names the Jam run.
  brief: What is wanted, in the person's words.
  budget: Budget name from jam.config.json that topology and textures are measured against.
  height: The prop's real height in metres, or null to keep the model's own scale.
  pivot: Where the origin goes, as bottom-center (stands on a floor), center (held or hanging), bottom-origin or keep.
  scene: Project path of a scene-test file to stand the prop in, with its neighbours and a reference figure; null when there is none.
  image: Project path of a concept image the person supplies.
  source: Who made the supplied image and why the project may use it.
startBy: inputs
starts:
  brief:
    at: open
    inputs: [subject, brief, budget, height, pivot, scene]
    description: New prop from a brief
  image:
    at: open-with-image
    inputs: [subject, brief, budget, height, pivot, scene, image, source]
    description: New prop from a supplied concept image
outputs:
  delivered: $last
```

```jam-workflow
budget: prop
style: true
records:
  import:
    needs: [texture, collision]
    checks: [engine-inspect]
  final:
    needs: [topology, uv, texture, collision, import]
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-prop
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
  workflow: 3d-prop
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  from: null
```

| Outcome | Next step |
| --- | --- |
| done | [Supplied concept image](#supplied-concept) |

## Concept image

```flow
id: concept
call: ./concept-image.md
start: brief
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#concept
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
  guide: tools/jam/docs/recipes/prop.md#concept
  image: $input.image
  source: $input.source
```

## Five-view turnaround

```flow
id: turnaround
use: ../../steps/jam/turnaround.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#turnaround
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
| accepted | [Generated or modelled mesh](#mesh) |
| revise | [Five-view turnaround](#turnaround) |

## Generated or modelled mesh

```flow
id: mesh
use: ../../steps/jam/mesh.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#mesh
```

## Set real size and pivot

```flow
id: place
with:
  run: $first.run
  subject: $input.subject
  budget: $input.budget
  from: $last
  height: $input.height
  pivot: $input.pivot
```

An agent scales the model in `from` to `height` and moves its origin to `pivot`, front facing +Z unless `jam engine facts authoring.<budget>.forward` names another axis.

`jam blender --factory-startup toolkit:normalize-model.py -- <model> <work>/<subject>.glb <work>/normalize-report.json --height <height> --pivot <pivot> --front-from <axis>`; leave out `--height` when `height` is null. Find `--front-from` on a front still.

Done when the report's `sizeAfterMeters` matches `height` and its `lowestPoint` agrees with `pivot`. Keep the report as topology evidence. Report `{"model": "<work>/<subject>.glb"}`.

## Topology to budget

```flow
id: topology
use: ../../steps/jam/topology.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#topology
  from: $last
```

| Outcome | Next step |
| --- | --- |
| reduced | [UV layout](#uv) |
| complete | [Check for a collision convention](#collision-supported) |

## UV layout

```flow
id: uv
use: ../../steps/jam/uv.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#uv
  from: $last
```

## Textures and materials

```flow
id: texture
use: ../../steps/jam/texture.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#texture
  from: $last
```

## Check for a collision convention

```flow
id: collision-supported
check: [node, tools/jam/jam.mjs, engine, supports]
with:
  fact: collision
```

The toolkit reports whether the engine adapter states how its engine takes collision shapes: exit 0 when `jam engine facts collision` has a convention, 1 when it has none.

| Outcome | Next step |
| --- | --- |
| pass | [Collision shapes](#collision) |
| fail | [Record collision as skipped](#skip-collision) |

## Collision shapes

```flow
id: collision
with:
  run: $first.run
```

```jam-record
id: collision
title: Collision shapes
needs: ["texture"]
optional: true
produces: [{"role": "model", "kind": "model", "max": 1}]
checks: ["budget-geometry"]
```

An agent adds a handful of boxes or convex hulls that cover what should stop a body or a hand, following `jam engine facts collision` and `jam-engine`.

Record and self-review: `jam run record <run> collision --file model=<glb> --accept "<what the shapes cover>" --note "<what was done>" --tool "<tool used>"`; Jam's `budget-geometry` check must pass. Publish it with `jam run publish <run> collision --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. For a prop nothing touches, record the skip instead: `jam run skip <run> collision --reason "<why>"`.

| Outcome | Next step |
| --- | --- |
| done | [Engine import](#import) |

## Record collision as skipped

```flow
id: skip-collision
use: ../../steps/jam/skip.md
with:
  run: $first.run
  step: collision
  why: $last
```

## Engine import

```flow
id: import
call: ./engine-import.md
with:
  run: $first.run
  kind: static
  target: null
```

## Scene test

```flow
id: scene-test
with:
  run: $first.run
  scene: $input.scene
outcomes:
  fits: Size, footing and materials hold up beside the scene.
  wrong-size: The prop's size is wrong against the scene.
  no-scene: No scene was given.
```

An agent stands the prop in `scene` and renders it: `jam blender --factory-startup toolkit:scene-test.py -- <scene> <work>/scene`.

Report `fits` when its size is believable against the figure and its neighbours, nothing floats or sinks, and its materials match theirs; keep the still for the final record. Report `wrong-size` with `{"model": "<current glb>"}`, and `no-scene` without rendering when `scene` is null.

| Outcome | Next step |
| --- | --- |
| fits | [Record the final model](#final) |
| wrong-size | [Set real size and pivot](#place) |
| no-scene | [Record the final model](#final) |

## Record the final model

```flow
id: final
use: ../../steps/jam/final-model.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/prop.md#delivery
```

## Sign off the prop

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
  place: Size, pivot or facing is wrong.
  topology: Geometry is wrong.
  uv: Seams or texel density are wrong.
  texture: Only the surface is wrong.
```

An agent reads the person's reason in `feedback.reason` and picks the earliest stage that must change, among the stages `jam run status <run>` shows this run has recorded.

Report that stage as the outcome with `{"model": "<the accepted glb that stage starts from>"}`.

| Outcome | Next step |
| --- | --- |
| mesh | [Generated or modelled mesh](#mesh) |
| place | [Set real size and pivot](#place) |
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
