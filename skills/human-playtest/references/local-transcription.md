# Local transcription

Use an existing local model matching the language, with ffmpeg, ffprobe and
Python's `faster_whisper`. Look for `model.bin` and `tokenizer.json` in a
user-specified directory or the local Hugging Face hub cache under
`models--Systran--faster-whisper-*/snapshots/*`. No downloads or installations
are implied.

```sh
python3 scripts/review.py transcribe "$SESSION" --model-path "$MODEL"
python3 scripts/review.py timeline "$SESSION"
```

Check `speech_without_transcript` for possible omissions. For quiet passages
rerun with `--no-vad --output review/second-pass` and compare with the original.
Keep both passes. Mark machine text as unverified. Continue with
[review](review.md) using the timestamped passages in `review/transcription/`.

## Coverage audit

For a generated transcript, keep a working map in `$SESSION/review/coverage.txt`.
Use the timeline's one-based passage IDs. Map a passage to all relevant items.
Explain exclusions, including unrelated chatter. Revisit ambiguous passages
before leaving them out.

```text
S1-S3 F01
S4 F01 F02
S5 skip microphone check
S6 F02
```

```sh
python3 scripts/review.py audit "$SESSION" --report "$REPORT" --map "$SESSION/review/coverage.txt"
```

Resolve missing passages, unknown IDs and broken evidence links. This check
covers references. Verify meaning and omissions against the original separately.
