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
  prior: $last
```

A person chooses a voice for each speaker in `script` who has none and marks each line's text reviewed; an agent applies their choices.

`jam audio voice status --script <script>` lists what is missing. Offer voices from `jam audio voice voices`, then `jam audio voice assign <speaker> --voice <id>`. While the person decides, mark this visit with `jam pipeline wait <root> <visit> --claim <claim> --approval --reason "<what they choose>"`. Done when every line has a voice and reviewed text.

`prior.lines` names the lines a person wants spoken again when the lines were sent back. Report `{"lines": [...]}` with those lines, or an empty list.

## Speak the lines

```flow
id: speak
with:
  run: $first.run
  script: $input.script
  lines: $last.lines
```

```jam-record
id: voice
title: Takes received
paid: true
produces: [{"role": "take", "kind": "audio", "min": 1}]
review: none
run: ["audio", "voice", "speak"]
```

An agent voices the lines of `script`, paid through the run's ledger: `jam audio voice speak --run <run> --script <script> --reviewed` voices every missing or stale reviewed line, and naming `lines` before the flags voices those lines again. Check the cost with `--dry-run` first.

The command records the takes on this attempt. Report `{"takes": [...]}` with the line and take numbers it printed.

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

An agent adds each recording in `recordings` as a take of its line: `jam audio voice process <line> --file <file> --source "<source>" --license "<license>"`.

Write an origin note naming `source` and `license` as `origin.md` in the attempt directory (`jam run where <run>`). Report `{"takes": [...], "origin": "<note path>"}` with each line and the take number the command printed.

## Settle one take per line

```flow
id: settle
with:
  script: $input.script
  run: $first.run
  prior: $last
outcomes:
  recorded: Every line has a take at the voice target that says its text.
  respeak: A line's performance must be spoken again.
```

```jam-record
id: process
title: Processed lines, heard by a person
needs: ["voice"]
produces: [{"role": "line", "kind": "audio", "min": 1}]
checks: ["loudness", "transcript-match"]
review: human
```

An agent settles one take per line of `script` at the voice target and checks it says its text, recording the lines on the run: `jam audio voice process <line> --take <n> --run <run>` for each line and take.

`prior` is what the step before reported: the takes just spoken or added, or the person's verdict with their `reason` when they sent the lines back. Pick another take of a line with `--take <n>`. When the run started from recordings, `origin.md` in the attempt directory is their origin note: add `--source "<source>" --source-evidence <origin.md>`. Without the transcript check, play the takes to the person and add `--by-ear "<where they answered>: <their words>"`. Jam's `loudness` and `transcript-match` checks must pass.

Report `recorded` with `{"record": "<the latest process record>"}`, or `respeak` with `{"lines": [...]}` naming the lines whose performance must be spoken again.

| Outcome | Next step |
| --- | --- |
| recorded | [Listen to the lines](#review) |
| respeak | [Voices and reviewed text](#voices) |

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
