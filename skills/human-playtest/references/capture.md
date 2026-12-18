# Capture and control

## Interactive controls

Run these commands from the installed skill directory. For a live session,
use its existing run ID. Choose Window hides setup. Hover to highlight a visible window, click to
select it or press Esc to return. Bring minimized windows on screen first.
Start Recording authorizes capture. Drag the timer to move it. Pause and Stop
are beside the timer. The menu bar shows remaining time, usage, input status
and warnings, and can hide or restore the floating controls. Pause closes the current part and
releases screen and microphone capture. Resume rechecks the same source
and begins another part. Stop saves and ends the run, including while paused.
Each part has its own media clock and speech buffer.

Start playing once the timer shows recording. A stale status, video gap or
input problem brings back hidden controls and sounds a system alert. A gap
means capture continues with incomplete evidence. If status is unknown,
check the existing run. An unexpected stop, automatic limit or failed save
leaves a notice until you dismiss it. The folder button opens the session.
If the picker or controls cannot open, the launcher requests a separate Mac
alert. Check the command result for details.

Use the initial run ID for chat requests. Check status after a change.

```sh
python3 scripts/playtest.py status "$ID"
python3 scripts/playtest.py pause "$ID"
python3 scripts/playtest.py resume "$ID"
python3 scripts/playtest.py stop "$ID"
```

The run receipt at `runs/$ID/run.json` under the [machine directory](configuration.md)
exists before source selection. Compare `created_at`, `picker_opened_at`,
`selected_at` and each part's `ready_at` to distinguish launcher, picker and
capture time. While selecting, `status` reads the picker timestamp from
`picker-ready.json`. Check `alert`, stop reason and errors before review.
Selection and pauses have no deadline.
A detached launch without `--wait` returns immediately. Reattach from any shell
with the same machine directory. Use the existing ID if a tool times out.

## Input evidence

Inputs is on by default. When enabled the recorder starts a separate
`inputs.jsonl` in each part once capture is ready. It stops on pause or stop.
Use `--inputs` or `--no-inputs` for an explicit CLI choice.

- Pointer movement and drags sample up to 20 Hz. Button transitions, click
  counts and scroll deltas are separate events. Coordinates are relative
  to the source's top left in points (`x`, `y`) and fractions (`u`, `v`).
- Window mode listens to the selected application while the chosen window
  is frontmost. Key down/up covers physical WASD, arrows, Space, Tab, Return,
  Escape, Home, End, Page Up/Down and Command, Shift, Option and Control.
  Matching keys can appear during ordinary typing. There is no general text
  stream. Secure input suppresses keys. Display and Area omit keyboard events.
- Supported gamepad buttons and directional axes sample at 30 Hz when the
  foreground window matches the selection or intersects the captured area.
  Very short presses can be missed. Relative pointer lock, overlays, system
  shortcuts and permissions can also limit coverage.

Check the menu for missing Input Monitoring access. Audio and video continue
when input capture is incomplete. See [review](review.md) for time filtering.

## Source and storage

Window follows one application window. Display includes everything visible there. Area
uses a drag on one selected screen, including anything that later covers it.
Esc cancels the drag. The default microphone is
independent of voice chat mute. System and application audio are excluded.

| Option | Best for | Stored locally |
| --- | --- | --- |
| Video (default) | Interactions, timing, scrolling, motion, uncertain references | H.264 MOV up to 30 fps, longest side up to 4096 pixels, with requested audio. Extract stills during review. |
| Around Speech (opt-in) | Long sessions with occasional spoken comments | Continuous microphone AAC plus H.264 video around detected speech. Overlapping lead-ins share the same footage. |
| Screenshots | Reading, copy, slow walkthroughs, sharp text | Indexed PNGs at the capture resolution. Add to either video option, or turn video off. With video off the optional microphone records AAC. Repeated source buffers reuse a file. |

Rolling video uses on-device speech detection. Select 0.5, 1, 2 (default),
3, 5 or 10 minutes before speech or supply a custom interval in minutes.
It includes the conversation and 5 seconds after each detection. No wake
word is needed. Background voices can trigger it and quiet speech can be
missed. Prefer continuous video when losing silent activity would matter.

The recorder writes short video pieces once. It expires unneeded pieces as
analysis advances and clears unused buffer space after a successful stop.
Retained footage rounds out to whole pieces (roughly 5 seconds each). Long
conversations can keep nearly all the video. The size cap covers retained
and pending footage plus audio. A failed session can leave unclassified pieces.

If a piece fails to finalize, the timer shows **Video gap**. The microphone
and subsequent pieces keep recording. Check `unverified_parts` in `rolling.json`
for filenames, times and causes. These intervals are separate from routine
expiry of silent footage. Check any surviving file before using it as evidence.
Under encoder load, video may skip frames to keep audio flowing. The index
records the count in `dropped_frames`. Frame timestamps stay on the original clock.

The picker offers 0.25, 0.5, 1, 2, 5 and 10 seconds between screenshots plus a
custom configured interval. Sparse sampling misses transitions. Dense PNGs can
exceed video size. When space is tight, crop first, then lower the sampling
rate for slow material. Size depends on content, resolution and motion.

By default there is no duration or size cap. Optional limits count all parts
and exclude time spent paused. The first limit reached stops and saves. [Retention](configuration.md#retention) applies after review. A
1 GiB free-space reserve always applies. These are soft thresholds checked
every 250 ms. Encoding and finalization can overshoot.

Setup estimates assume all video is retained at 4–16 Mb/s per 1080p,
0.25–2 bytes per PNG pixel and 12–24 kB/s for audio. Actual compression varies.
During capture the estimate uses recent bytes written, including expired video,
and remaining space or time. Approaching a limit changes the timer detail color.

## Direct capture and controls

For an explicit direct request, match the current ID to owner, title and size
with `targets`, even when a target was saved. Use only one of these starts:

```sh
python3 scripts/playtest.py targets
python3 scripts/playtest.py start --path "$PROJECT" --window 123 --mode video
python3 scripts/playtest.py start --path "$PROJECT" --window 123 --mode rolling --lookback-minutes 3
python3 scripts/playtest.py start --path "$PROJECT" --display 2 --mode screenshots --interval 5
python3 scripts/playtest.py start --path "$PROJECT" --region 2 80 120 640 480 --mode video
```

Region arguments are display ID, x, y, width, height in whole points from the
display's top left. Use `--mode video --interval 2` for video with PNGs every two seconds.
An interval alone selects screenshots only. `--screenshots` adds PNGs at the
configured interval. Use
`--audio none` for explicitly silent capture. The picker can request macOS
permissions. For direct use, `permissions screen` and `permissions microphone`
request access separately without recording.

```sh
python3 scripts/playtest.py status "$ID"
python3 scripts/playtest.py limits "$ID" --max-seconds 7200 --max-bytes none
python3 scripts/playtest.py stop "$ID"
```

Direct starts use a session ID or absolute session path. They offer menu-bar Stop and live limit edits. Use the interactive recorder for pause and resume. Verify changed limits in native
status. Lowering a cap below usage stops capture. `wait` only observes the
recorder. If interrupted, resume by ID. Stop through the menu or CLI.

Confirm the final receipt matches the process. A missing receipt, `failed`,
or `stop_complete: false` needs inspection of status, native.log and any
surviving media before claiming success. Window resizing keeps the same target. Losing the source or changing display resolution can end capture early. Check the last trustworthy frame and name missing spans.
