---
name: human-playtest
description: Capture a spoken walkthrough of any product, website, prototype or game. Use when someone wants to think aloud while playtesting, pause or stop a session, or turn recordings, transcripts or notes into feedback supported by evidence.
---

# Human playtest

## Record

For a new playtest, including a bare skill invocation, launch the picker
in the **first tool call**. Use this skill's absolute directory for
`SKILL_DIR` and run from the project. The command handles setup checks.
Defer project research, memory searches and review preparation until later.
If instructions require a lookup now, include it in the same call as launch.

```sh
python3 "$SKILL_DIR/scripts/playtest.py" run --path "$PWD" --wait
```

Tell the person to choose a source and press Start. The red timer confirms
recording. Pause, Resume and Stop are on the timer and menu bar.
Keep the first line's `run_id`. Wait for the final result without asking for
start confirmation. Answer direct questions and handle control requests.

If the shell returns early, reattach with `python3 "$SKILL_DIR/scripts/playtest.py" wait "$ID"`.
The recorder runs independently. Leave it running until the person stops it
or a recording limit ends it. For chat controls, direct capture or recovery,
use [capture.md](references/capture.md). For saved settings, use
[configuration.md](references/configuration.md).

**Report a launch error, unexpected stop or incomplete capture immediately,
before review.** Say whether recording is active, what went wrong, the last
confirmed time if known and how to restart. Use [setup](references/install.md)
for missing tools. If status is uncertain, check the existing run before
starting another. Preserve partial files and check what survived.

A cancelled run needs no review. Use the top-level `session_path` for the report. Review every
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
