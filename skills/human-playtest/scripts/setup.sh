#!/bin/sh
# Run with sh. No recording, permission prompts or model downloads.
set -eu
cd "$(dirname "$0")"
case "${1:-}" in
  ""|--install) ;;
  *) echo "Usage: sh scripts/setup.sh [--install]" >&2; exit 2 ;;
esac
if [ "$(uname -s)" != Darwin ] || [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 15 ]; then
  echo "Recording requires macOS 15 or newer." >&2
  exit 1
fi
if ! xcode-select -p >/dev/null 2>&1 || ! xcrun --find swiftc >/dev/null 2>&1; then
  if [ "${1:-}" = --install ]; then
    xcode-select --install
    echo "Complete Apple's Command Line Tools installer, then rerun this command." >&2
  else
    echo "Run sh scripts/setup.sh --install to request Apple's Command Line Tools." >&2
  fi
  exit 1
fi
has_python() {
  command -v python3 >/dev/null && python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))'
}
has_media_tools() {
  command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null
}
if [ "${1:-}" = --install ]; then
  if command -v brew >/dev/null; then
    if ! has_python; then
      brew install python
      export PATH="$(brew --prefix)/bin:$PATH"
    fi
    if ! has_media_tools; then brew install ffmpeg; fi
  fi
fi
if ! has_python; then
  echo "Install Python 3.9+ from python.org or run brew install python, then rerun setup." >&2
  exit 1
fi
PYTHONDONTWRITEBYTECODE=1 python3 -c 'import playtest; playtest.native_binary()'
echo "Recorder ready. Choose a source and grant macOS permissions when prompted."
if has_media_tools; then
  echo "FFmpeg and ffprobe available for clips, frames and media inspection."
else
  echo "Clip export, frame extraction and inspection need ffmpeg and ffprobe. Install with brew install ffmpeg."
fi
