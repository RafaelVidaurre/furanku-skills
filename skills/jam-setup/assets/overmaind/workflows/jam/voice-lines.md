# Voice lines

Dialogue or narration lines voiced with each speaker's chosen voice, one take per line that matches its text and loudness, heard by a person. Engine import happens only when the adapter imports audio.

```flow
icon: chat
iconColor: amber
categories: [Audio]
inputs:
  subject: The run's id, either one line's id or a batch id such as intro-lines.
  brief: What the lines are for, in the person's words.
  script: The lines file to voice, by its name without .json.
  recordings: Recordings made outside the tools, as a list of {"line", "file"} with project paths.
  source: Who recorded them and where they came from.
  license: The rights the project has over the recordings.
startBy: inputs
starts:
  speak:
    at: open
    inputs: [subject, brief, script]
    description: Voice the lines with a provider
  recorded:
    at: open-with-recordings
    inputs: [subject, brief, script, recordings, source, license]
    description: Use recordings made outside the tools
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
  workflow: voice-lines
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: null
```

## Voices and reviewed text

```flow
id: voices
with:
  run: $first.run
  script: $input.script
```

A person chooses a voice for each speaker in `script` who has none and marks each line's text reviewed; an agent applies their choices.

`jam audio voice status --script <script>` lists what is missing. Offer voices from `jam audio voice voices`, then `jam audio voice assign <speaker> --voice <id>`. Wait with `--approval` while the person decides. Done when every line has a voice and reviewed text.

## Speak the lines

```flow
id: speak
with:
  run: $first.run
  script: $input.script
```

```jam-record
id: voice
title: Takes received
paid: true
produces: [{"role": "take", "kind": "audio", "min": 1}]
review: none
run: ["audio", "voice", "speak"]
```

The toolkit voices every missing or stale reviewed line, paid through the run's ledger: `jam audio voice speak --run <run> --script <script> --reviewed`. Check the cost with `--dry-run` first.

Return the exact line and take numbers from `spoken` after the command records the takes on this attempt.

| Outcome | Next step |
| --- | --- |
| done | [Settle one take per line](#settle) |

## Open the run at processing

```flow
id: open-with-recordings
use: ../../steps/jam/open-run.md
with:
  workflow: voice-lines
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: process
```

## Add the recordings

```flow
id: add
with:
  run: $first.run
  recordings: $input.recordings
  source: $input.source
  license: $input.license
```

Write the supplied rights and source in an origin note under the exact attempt directory. Gather each returned line and take number, and report them with the origin note path. Add each recording as a take of its line: `jam audio voice process <line> --file <file> --source "<source>" --license "<license>"`.

## Settle one take per line

```flow
id: settle
with:
  supplied: $steps.add
  generated: $steps.speak
  script: $input.script
  run: $first.run
outcomes:
  recorded: Every line has a take at the voice target that says its text.
  respeak: A line's performance must be spoken again.
```

On the recorded outcome, include the exact record ID as `record` in the visit result.

```jam-record
id: process
title: Processed lines, heard by a person
needs: ["voice"]
produces: [{"role": "line", "kind": "audio", "min": 1}]
checks: ["loudness", "transcript-match"]
review: human
```

For each line and take in `generated`, run `jam audio voice process <line> --take <n> --run <run>` to apply the voice target and check the transcript. For supplied recordings, use each `supplied` line and take number with `jam audio voice process <line> --take <n> --run <run> --source "<origin>" --source-evidence <origin-note>`. Report the final accumulated process record. Jam's `loudness` and `transcript-match` checks must pass.

Pick another take with `--take <n>`. Without the transcript check, play the takes to the person and add `--by-ear "<where they answered>: <their words>"`.

| Outcome | Next step |
| --- | --- |
| recorded | [Listen to the lines](#review) |
| respeak | [Speak the lines](#speak) |

## Listen to the lines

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
| revise | [Settle one take per line](#settle) |

## Engine import

```flow
id: import
call: ./engine-import.md
with:
  run: $first.run
  kind: audio
  target: null
```

## Deliver

```flow
id: deliver
use: ../../steps/jam/deliver.md
with:
  run: $first.run
```
