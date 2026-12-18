# Set up the Mac

Recording requires macOS 15+, Python 3.9+ and Apple's command-line tools
with a macOS 15+ SDK. Review of supplied material is independent of capture.
From the installed skill directory, check dependencies and build the local
recorder without opening any capture devices.

```sh
sh scripts/setup.sh
```

If the user requests installation of missing dependencies, run
`sh scripts/setup.sh --install`. This can open Apple's command-line tools
installer and use an existing Homebrew installation for Python and FFmpeg.
After Apple's installer finishes, repeat the check. Clip export requires
FFmpeg with H.264 (libx264) and AAC encoding, plus ffprobe. The Homebrew
FFmpeg package supplies these tools. Capture can start without them.
Setup uses no speech model.

On first use, macOS may request Screen Recording, Microphone or Input
Monitoring access for the invoking app or helper. The person at the Mac
controls these permissions. Reopen the app if macOS requires it.

To launch independently after a global installation, run from the project
directory. The first line gives the run ID for status and review.

```sh
python3 "$HOME/.agents/skills/human-playtest/scripts/playtest.py" run --path "$PWD" --wait
```
