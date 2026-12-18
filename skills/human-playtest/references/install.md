# Install Human Playtest

On macOS 15+ with Node.js and npx, run this from any directory and select
the agents that should see the skill.

```sh
npx skills add RafaelVidaurre/furanku-skills -g --skill human-playtest
```

For Codex and Claude Code without prompts, append
`--agent codex claude-code --yes`. From an unpacked release folder containing
`SKILL.md`, replace `RafaelVidaurre/furanku-skills` with `.`.

Start a new agent session and say “Start a playtest.” The first run builds
the recorder automatically. If tools are missing, use the setup command below.

To open the picker independently of the agent, run this from the project
after a global installation. Use it when no other capture is starting.

```sh
python3 "$HOME/.agents/skills/human-playtest/scripts/playtest.py" run --path "$PWD" --wait
```

Give the first line's `run_id` to the agent for review. The recorder can
only report problems once the launch command reaches the Mac.

## Prepare the Mac

Run from the skill folder. For a global Codex install this is
`~/.agents/skills/human-playtest`. A project install uses the project's
`.agents/skills/human-playtest`.

```sh
sh scripts/setup.sh --install
```

Without `--install` the script checks dependencies and compiles the recorder.
Recording needs macOS 15+, Python 3.9+ and the Swift compiler with a macOS
15+ SDK. If Apple's command-line tools are missing, the installer requests
them. Finish the Apple dialog and rerun setup. If Homebrew is available the
installer can install missing Python and FFmpeg. FFmpeg includes ffprobe
and is optional for native listening. Setup never downloads speech models.

New agent sessions can discover the skill after installation. On first use
allow Screen Recording and, if enabled, Microphone and Input Monitoring for
the invoking app or helper. macOS may require reopening it. These permissions
are granted by the person at the Mac. Setup opens no capture devices.
