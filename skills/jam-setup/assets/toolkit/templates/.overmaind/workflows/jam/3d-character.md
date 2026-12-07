# Rigged humanoid character (3D)

One humanoid 3D character skinned to a skeleton, with deformation evidence, as glTF. Conforming to an engine skeleton and engine import happen only when the engine adapter provides them.

```flow
icon: cube
iconColor: teal
categories: [Art, 3D]
inputs:
  subject: Who is being made, as a lowercase id such as innkeeper. It names the Jam run.
  brief: What is wanted, in the person's words, with the bind pose, proportions and hands settled.
  budget: A deforming budget from jam.config.json, whose poses the deformation evidence must show.
  skeleton: Skeleton profile from `jam engine facts skeletons` the rig uses, or null to build the landmark skeleton.
  image: Project path of a concept image the person supplies, drawn in the bind pose.
  source: Who made the supplied image and why the project may use it.
startBy: inputs
starts:
  brief:
    at: open
    inputs: [subject, brief, budget, skeleton]
    description: New character from a brief
  image:
    at: open-with-image
    inputs: [subject, brief, budget, skeleton, image, source]
    description: New character from a supplied concept image
outputs:
  delivered: $last
```

```jam-workflow
budget: character
style: true
records:
  import:
    needs: [rig, conform]
    checks: [engine-inspect]
  final:
    needs: [topology, uv, texture, rig, conform, import]
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-character
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  from: null
```

| Outcome | Next step |
| --- | --- |
| done | [Concept image in the bind pose](#concept) |

## Open the run for the supplied concept

```flow
id: open-with-image
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-character
  subject: $input.subject
  brief: $input.brief
  budget: $input.budget
  from: null
```

| Outcome | Next step |
| --- | --- |
| done | [Supplied concept image](#supplied-concept) |

## Concept image in the bind pose

```flow
id: concept
call: ./concept-image.md
start: brief
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#concept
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
  guide: tools/jam/docs/recipes/character.md#concept
  image: $input.image
  source: $input.source
```

## Five-view turnaround

```flow
id: turnaround
use: ../../steps/jam/turnaround.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#turnaround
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
  guide: tools/jam/docs/recipes/character.md#mesh
```

## Topology to budget

```flow
id: topology
use: ../../steps/jam/topology.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#topology
  from: $last
```

| Outcome | Next step |
| --- | --- |
| reduced | [UV layout](#uv) |
| complete | [Rig and skin](#rig) |

## UV layout

```flow
id: uv
use: ../../steps/jam/uv.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#uv
  from: $last
```

## Textures and materials

```flow
id: texture
use: ../../steps/jam/texture.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#texture
  from: $last
```

## Rig and skin

```flow
id: rig
with:
  run: $first.run
  skeleton: $input.skeleton
outcomes:
  rigged: The skinned model holds every pose the budget names.
  needs-loops: A joint stretches past twice its rest edge length.
```

```jam-record
id: rig
title: Skinned model on a skeleton, with pose evidence
needs: ["texture"]
paid: true
produces: [{"role": "model", "kind": "model", "max": 1}, {"role": "landmarks", "kind": "data", "min": 0, "max": 1}, {"role": "deformation", "kind": "any", "min": 1}]
checks: ["deformation-evidence"]
```

An agent binds the run's textured model to `skeleton` with `jam-3d-rig`, or builds the landmark skeleton when `skeleton` is null, then poses it in every pose the budget names.

Paid routes go through `jam job open`. Measure each extreme pose with `jam-3d-retopo`'s `edge_stretch.py` against the rest pose.

Record and self-review: `jam run record <run> rig --file model=<skinned glb> --file deformation=<pose sheet> --file landmarks=<json> --accept "<poses checked>" --note "<what was done>" --tool "<tool used>"`; Jam's `deformation-evidence` check must pass. Publish it with `jam run publish <run> rig --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. Report `rigged` with `{"model": "<skinned glb>"}`, or `needs-loops` with `{"model": "<textured glb>", "joints": [...]}` when a joint fails, without recording.

| Outcome | Next step |
| --- | --- |
| rigged | [Check the adapter conforms skeletons](#conform-supported) |
| needs-loops | [Add joint loops](#joint-loops) |

## Add joint loops

```flow
id: joint-loops
with:
  run: $first.run
  from: $last
```

An agent adds edge loops around each joint in `from.joints` on the textured model in `from.model` with `jam-3d-retopo`, keeping the run budget's triangle limit.

Record and self-review: `jam run record <run> topology --file model=<glb> --evidence topology-report=<json> --evidence joints=<close-ups of each joint> --accept "<loops added>" --note "<what was done>" --tool "<tool used>"`. Jam's `budget-geometry` check must pass. Publish it with `jam run publish <run> topology --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. The changed topology invalidates the UVs and textures, which are made again from this model. Report `{"model": "<glb>"}`.

| Outcome | Next step |
| --- | --- |
| done | [UV layout](#uv) |

## Check the adapter conforms skeletons

```flow
id: conform-supported
use: ../../steps/jam/engine-command.md
with:
  command: conform-skeleton
  kind: null
```

| Outcome | Next step |
| --- | --- |
| pass | [Conform the rig to the engine's skeleton](#conform) |
| fail | [Record conforming as skipped](#skip-conform) |

## Conform the rig to the engine's skeleton

```flow
id: conform
with:
  run: $first.run
```

```jam-record
id: conform
title: Conform the rig to the engine's skeleton
needs: ["rig"]
optional: true
run: ["engine", "conform-skeleton"]
produces: [{"role": "model", "kind": "model", "max": 1}]
```

An agent reworks the rig onto the engine's own skeleton with `jam engine conform-skeleton --run <run>`, which records the conform step.

Check the conformed model in the posed stills, then self-review: `jam run review <run> conform --accept --reason "<what was checked>"`.

| Outcome | Next step |
| --- | --- |
| done | [Engine import](#import) |

## Record conforming as skipped

```flow
id: skip-conform
use: ../../steps/jam/skip.md
with:
  run: $first.run
  step: conform
  why: $last
```

## Engine import

```flow
id: import
call: ./engine-import.md
with:
  run: $first.run
  kind: skinned
  target: null
```

## Record the final model

```flow
id: final
use: ../../steps/jam/final-model.md
with:
  run: $first.run
  guide: tools/jam/docs/recipes/character.md#delivery
```

## Sign off the character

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
  topology: Geometry or joint loops are wrong.
  uv: Seams or texel density are wrong.
  texture: Only the surface is wrong.
  rig: Weights or bones are wrong.
```

An agent reads the person's reason in `feedback.reason` and picks the earliest stage that must change, among the stages `jam run status <run>` shows this run has recorded.

Report that stage as the outcome with `{"model": "<the accepted glb that stage starts from>"}`.

| Outcome | Next step |
| --- | --- |
| mesh | [Generated mesh](#mesh) |
| topology | [Topology to budget](#topology) |
| uv | [UV layout](#uv) |
| texture | [Textures and materials](#texture) |
| rig | [Rig and skin](#rig) |

## Deliver

```flow
id: deliver
use: ../../steps/jam/deliver.md
with:
  run: $first.run
```
