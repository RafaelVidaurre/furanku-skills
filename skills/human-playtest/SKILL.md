---
name: human-playtest
description: Capture a spoken walkthrough of any product, website, prototype or game. Use when someone wants to think aloud while playtesting, pause or stop a session, or turn recordings, transcripts or notes into feedback supported by evidence.
---

# Human playtest

## Record

For installation or missing Mac tools, follow [setup](references/install.md).
Recording needs macOS 15+, Python 3.9+ and Xcode command-line tools.
Skip transcription checks and setup messages during capture. Tell the person
they can pause or stop from the floating controls or menu bar. Run once from
the skill directory with the original project directory in `PROJECT`.

```sh
python3 scripts/playtest.py run --path "$PROJECT" --wait
```

Keep the first line's `run_id`. The user chooses a source and starts locally.
Wait only for the final result. Never ask whether they opened the window,
selected a source, started or stopped. No check-ins or readiness notifications.
Answer direct questions and surface failures that need attention.

If the shell returns early, reattach with `python3 scripts/playtest.py wait "$ID"`.
The recorder runs independently. Leave it running until the person stops it
or a recording limit ends it. For chat controls, direct capture or recovery,
use [capture.md](references/capture.md). For saved settings, use
[configuration.md](references/configuration.md).

A cancelled run needs no review. On failure check what survived. On completion
use the top-level `session_path` for the report. Review every
`parts[].session_path` in order, including automatic stops.

## Review

For completed or supplied material, follow [review.md](references/review.md).
Prefer native audio input for listening and transcription. Check for a local
transcriber only if native input is unavailable or the user requests local processing.
Mention tooling only when it affects the result or requires a user decision.
Read the full account before grouping topics. Check unclear references against
the screen and later speech. Preserve changes of mind, uncertainty and intent.

Deliver a `feedback.md` index and a self-contained folder per insight.
Follow the final review check to apply the configured retention policy. Distinguish the
person's words, visible behavior and inference. Leave prioritization, tickets,
decisions and edits to the recipient unless separately requested.
