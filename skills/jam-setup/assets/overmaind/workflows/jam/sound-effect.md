# Sound effect

Takes of one sound effect, generated or supplied, processed to the loudness target and chosen by a person by ear. Engine import happens only when the adapter imports that kind of audio.

```flow
icon: sound
iconColor: amber
categories: [Audio]
inputs:
  subject: The sound's name, lowercase words joined by hyphens, such as vase-break. It names the Jam run.
  brief: What the sound is for and what makes it, in the person's words.
  file: Project path of a sound made outside the tools.
  source: Who made the supplied sound and where it came from.
  license: The rights the project has over the supplied sound.
startBy: inputs
starts:
  generate:
    at: open
    inputs: [subject, brief]
    description: Generate takes from the brief
  supplied:
    at: open-with-file
    inputs: [subject, brief, file, source, license]
    description: Use a sound made outside the tools
outputs:
  delivered: $last
```

```jam-workflow
records:
  import:
    needs: [process]
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: sound-effect
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: null
```

## Generate takes

```flow
id: generate
with:
  subject: $input.subject
  run: $first.run
  brief: $input.brief
```

```jam-record
id: generate
title: Takes received
paid: true
produces: [{"role": "original", "kind": "audio", "min": 1}]
review: none
run: ["audio", "sfx", "generate"]
```

An agent writes one physical event, dry and naming its materials, as the prompt with `jam-sfx`, checks the cost with `--dry-run`, then generates: `jam audio sfx generate <subject> --run <run> --prompt "<prompt>" --takes <1 to 5>`, adding `--loop`, `--stereo` or `--tighten` as the sound needs.

Return the take numbers and files from this generation. The command opens the paid jobs and records this step. Done when `jam audio sfx show <subject>` lists playable takes; a near-silent result needs a revised prompt.

| Outcome | Next step |
| --- | --- |
| done | [Shape and record the sound](#shape) |

## Open the run at processing

```flow
id: open-with-file
use: ../../steps/jam/open-run.md
with:
  workflow: sound-effect
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: process
```

## Add the supplied sound

```flow
id: add
with:
  run: $first.run
  subject: $input.subject
  file: $input.file
  source: $input.source
  license: $input.license
```

Write an origin note in this attempt’s directory and report its path, the source and the returned take number and file. The toolkit keeps `file` as the original and processes it as a take: `jam audio sfx add <subject> --file <file> --source "<source>" --license "<license>"`.

## Shape and record the sound

```flow
id: shape
with:
  supplied: $steps.add
  generated: $steps.generate
  subject: $input.subject
  run: $first.run
outcomes:
  recorded: The files that are the sound are recorded.
  new-take: The feedback needs a take the current ones cannot give.
```

On the recorded outcome, include the exact record ID as `record` in the visit result.

```jam-record
id: process
title: Processed sound, chosen by ear
needs: ["generate"]
produces: [{"role": "sound", "kind": "audio", "min": 1}]
checks: ["loudness"]
review: human
```

Choose takes by the exact files and numbers from `generated` or `supplied`. An agent settles which files are the sound with `jam-sfx`: `jam audio sfx split` or `variants` when it should vary, `trim` and `tighten` on feedback.

Record: `jam run record <run> process --file <wav> --tool "jam audio" --note "<which takes or variants, and what for>"`, one `--file` per take or variant, using the exact supplied take and origin note from `supplied` with `--source` and `--source-evidence` for a supplied sound. Jam's `loudness` check must pass. Report `{"record":"<record>","kind":"audio"}`, using `audio-variants` for variants played at random.

| Outcome | Next step |
| --- | --- |
| recorded | [Listen and choose](#review) |
| new-take | [Generate takes](#generate) |

## Listen and choose

```flow
id: review
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $first.run
  step: process
```

| Outcome | Next step |
| --- | --- |
| accepted | [Engine import](#import) |
| revise | [Shape and record the sound](#shape) |

## Engine import

```flow
id: import
call: ./engine-import.md
with:
  run: $first.run
  kind: $steps.shape.kind
  target: null
```

## Deliver

```flow
id: deliver
use: ../../steps/jam/deliver.md
with:
  run: $first.run
```
