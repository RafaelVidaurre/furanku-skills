# Humanoid animation clip (3D)

One skeletal animation clip on an existing rigged humanoid: clip spec, optional key poses, motion keyed by hand, retargeted or generated, then checked on that rig. Engine import happens only when the adapter imports animations.

```flow
icon: video
iconColor: teal
categories: [Art, 3D, Animation]
inputs:
  subject: The clip's id, such as innkeeper-wave. It names the Jam run and the engine asset.
  brief: The motion wanted, in the person's words.
  rig: Project path of the rigged humanoid GLB the clip is for, with its skeleton map beside it.
  target: The engine id of that humanoid's skinned asset, or its import receipt; null when it is not in an engine.
outputs:
  delivered: $last
```

```jam-workflow
records:
  import:
    needs: [check]
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: 3d-animation
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: null
```

## Clip spec

```flow
id: spec
with:
  run: $first.run
  rig: $input.rig
```

```jam-record
id: define
title: Clip spec
produces: [{"role": "spec", "kind": "data", "max": 1}]
checks: ["clip-spec"]
review: human
```

An agent writes the clip spec, `clip.json`, for `rig` with `jam-3d-animate`, against `tools/jam/schemas/animation-clip.schema.json` and the thresholds the person sets. When the person sent it back, work from their words.

Record: `jam run record <run> define --file spec=<clip.json> --note "<what the clip does>" --tool "<tool used>"`. Jam's `clip-spec` check must pass. Report `{"record": "<record>"}`.

## Review the clip spec

```flow
id: review-spec
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: define
```

| Outcome | Next step |
| --- | --- |
| accepted | [Key poses](#keyposes) |
| revise | [Clip spec](#spec) |

## Key poses

```flow
id: keyposes
with:
  run: $first.run
  rig: $input.rig
outcomes:
  posed: The key poses are recorded.
  not-needed: The motion comes from a library clip or footage; the step is recorded as skipped.
```

```jam-record
id: keyposes
title: Key poses on the project rig
needs: ["define"]
optional: true
produces: [{"role": "keyposes", "kind": "model", "max": 1}]
review: human
```

An agent poses `rig` at each key pose the spec names, in the file its `keyPoses.file` names, with `jam-3d-animate`.

Record: `jam run record <run> keyposes --file keyposes=<glb> --note "<poses>" --tool "<tool used>"`. Publish it with `jam run publish <run> keyposes --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. Report `posed` with `{"record": "<record>"}`. For a library clip or footage, record the skip instead with `jam run skip <run> keyposes --reason "<source of the motion>"` and report `not-needed`.

| Outcome | Next step |
| --- | --- |
| posed | [Review the key poses](#review-keyposes) |
| not-needed | [Motion](#motion) |

## Review the key poses

```flow
id: review-keyposes
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: keyposes
```

| Outcome | Next step |
| --- | --- |
| accepted | [Motion](#motion) |
| revise | [Key poses](#keyposes) |

## Motion

```flow
id: motion
with:
  run: $first.run
  rig: $input.rig
outcomes:
  on-rig: The motion was made on `rig`; retargeting is recorded as skipped.
  other-skeleton: The motion is on another skeleton.
```

```jam-record
id: motion
title: Motion
needs: ["define", "keyposes"]
paid: true
produces: [{"role": "clip", "kind": "any", "max": 1}]
```

An agent makes the motion for `rig` with `jam-3d-animate` by the route the person allows: keyed by hand on `rig`, an existing clip, or a motion provider from `jam provider list --capability motion`.

Provider jobs go through `jam job open`. Record the clip as the route returned it: `jam run record <run> motion --file clip=<file> --job <job> --accept "<what you checked>" --note "<what was done>"`, or `--tool` for local work. When it is already on `rig`, also run `jam run skip <run> retarget --reason "made on the project rig"`.

| Outcome | Next step |
| --- | --- |
| on-rig | [Clip check on the rig](#check) |
| other-skeleton | [Retarget onto the rig](#retarget) |

## Retarget onto the rig

```flow
id: retarget
with:
  run: $first.run
  rig: $input.rig
```

```jam-record
id: retarget
title: Retarget onto the project rig
needs: ["motion"]
optional: true
produces: [{"role": "clip", "kind": "model", "max": 1}]
```

An agent moves the clip onto `rig` through the two skeleton maps with `jam-3d-retarget`.

Record and self-review: `jam run record <run> retarget --file clip=<glb> --evidence retarget-report=<json> --evidence poses=<png> --accept "<unmapped bones and what you checked>" --note "<what was done>" --tool "<tool used>"`. Publish it with `jam run publish <run> retarget --record <record> --json` and complete this visit with `--publication <receipt> --relation made`.

## Clip check on the rig

```flow
id: check
with:
  run: $first.run
  rig: $input.rig
outcomes:
  passed: The clip report passed on `rig`.
  fix-motion: The motion or its contacts caused the failure.
  fix-retarget: The retarget caused the failure.
```

```jam-record
id: check
title: Clip check on the project rig
needs: ["motion", "retarget"]
produces: [{"role": "clip", "kind": "model", "max": 1}, {"role": "evidence", "kind": "any", "min": 1}]
checks: ["clip-report"]
review: human
```

An agent judges the clip on `rig` with `jam-3d-animate` and writes the clip report, a pose sheet and, when a renderer is available, a video.

Record: `jam run record <run> check --file clip=<glb> --file evidence=<report> --file evidence=<sheet> --note "<what was done>" --tool "<tool used>"`. Jam's `clip-report` check must pass; names the report left `unmeasured` or `unjudged` are acknowledged only after the person has judged them. Publish it with `jam run publish <run> check --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. Report `passed` with `{"record": "<record>"}`, or the stage that caused a failure without recording.

| Outcome | Next step |
| --- | --- |
| passed | [Review the clip](#review-clip) |
| fix-motion | [Motion](#motion) |
| fix-retarget | [Retarget onto the rig](#retarget) |

## Review the clip

```flow
id: review-clip
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: check
```

| Outcome | Next step |
| --- | --- |
| accepted | [Engine import](#import) |
| revise | [Motion](#motion) |

## Engine import

```flow
id: import
call: ./engine-import.md
with:
  run: $first.run
  kind: animation
  target: $input.target
```

## Record the final clip

```flow
id: final
with:
  run: $first.run
```

```jam-record
id: delivery
title: Final clip and sign-off
needs: ["check", "import"]
produces: [{"role": "clip", "kind": "model", "max": 1}]
checks: ["clip-report", "delivery-closure"]
review: human
```

An agent records the accepted clip for sign-off.

Record: `jam run record <run> delivery --file clip=<glb> --note "<what is delivered>" --tool "<tool used>"`. Jam's `clip-report` and `delivery-closure` checks must pass. Publish it with `jam run publish <run> delivery --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. Report `{"record": "<record>"}`.

## Sign off the clip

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
| revise | [Motion](#motion) |

## Deliver

```flow
id: deliver
use: ../../steps/jam/deliver.md
with:
  run: $first.run
```
