# Configuration

Run from the installed skill directory:

```sh
python3 scripts/playtest.py config resolve --path /path/to/project
python3 scripts/playtest.py config read
python3 scripts/playtest.py config read --scope /path/to/project
printf '%s\n' '{"mode":"screenshots","interval":0.5,"max_bytes":null}' |
  python3 scripts/playtest.py config write --scope /path/to/project
```

Omit `--scope` to write machine-global settings. Use `--file settings.json` instead
of stdin if convenient. `config write` replaces that layer; omitted fields resume
inheritance, and `{}` clears its overrides. Other scopes are preserved.

## Location and precedence

Settings live at `$FURANKU_SKILLS_HOME/human-playtest/config.json`, or
`~/.furanku-skills/human-playtest/config.json` when the variable is unset.
Project/path scopes are entries in this machine file, not project-owned files.

Each field resolves from defaults → global settings → matching ancestor paths
from broadest to most specific → invocation flags. Paths are canonicalized.
`config resolve` shows effective values and their provenance, and accepts the
same setting flags as `start`.

An absent field inherits; `null` disables a cap. See the
[configuration schema](config.schema.json) and [layered example](config.example.json).

| Setting | Default | Values |
| --- | --- | --- |
| `mode` | `"video"` | `"video"`, `"screenshots"` or `"rolling"` (requires microphone) |
| `lookback_minutes` | `2` | Positive number up to 1440. Only affects rolling video. |
| `screenshots` | `false` | Add timed PNGs to either video option. Always on in screenshots mode. |
| `inputs` | `false` | Capture pointer, clicks, scroll, gamepad and selected window keys |
| `keep_sessions` | `3` | Raw recordings per project after review. Positive integer or `null` for all. |
| `interval` | `1` second | Positive finite number for screenshots |
| `max_seconds` | `null` | Positive finite number or `null` |
| `max_bytes` | `null` | Positive signed 64-bit integer or `null` |
| `audio` | `"microphone"` | `"microphone"` or `"none"` |
| `target` | `null` | `{"type":"window","id":123}` or display equivalent |
| `output_root` | Machine namespace's `sessions/` | Absolute directory |

A display target may include `"rect":[x,y,width,height]` in display-local
points. Verify saved IDs with `targets` before direct capture. The picker
always requires a fresh selection and uses its choices for one session only.
Legacy settings without a mode default to video. Their saved interval applies
when screenshots are selected. For live changes use [capture.md](capture.md).


## Retention

Change just this preference with `retention`. Omit `--scope` for the machine
default. Each original project directory has its own history. Paused parts
count together. Changing the setting alone deletes nothing.

```sh
python3 scripts/playtest.py retention --scope "$PROJECT" --keep 5
python3 scripts/playtest.py retention --scope "$PROJECT" --keep all
python3 scripts/library.py cleanup --path "$PROJECT"
```

Cleanup previews eligible bytes. Append `--apply` to apply the current
setting immediately. Each successful `library.py finish` runs this pass
automatically, ordering reviewed sessions by capture time. The newest three
are kept by default. For older sessions, cleanup removes registered movies,
microphone audio, rolling segments, screenshot files and indexes, input logs,
extracted stills and standard transcription and inspection intermediates.

The report, all insight folders, their evidence, capture receipts and
unrecognized files stay. Active, failed, unreviewed and legacy sessions
without a review receipt are outside the rotation. Changes to the checked
report, referenced evidence or inventoried media protect the session. Review
receipts live in the machine directory under `reviews/`. Custom output
locations still use that same local registry.
