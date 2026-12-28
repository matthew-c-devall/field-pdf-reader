#!/bin/sh
# Field PDF Reader launcher for macOS. Double-click this file to start the reader.
cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "Field PDF Reader needs Python 3, and python3 was not found on this Mac."
  echo
  echo "Install Python 3 from https://www.python.org/downloads/macos/"
  echo "or, if you use Homebrew:  brew install python"
  echo
  echo "Then double-click Start-PDF-Reader.command again."
  if [ -t 0 ]; then
    printf 'Press Return to close this window. '
    read dummy
  fi
  exit 1
fi

# serve.py starts the local server and opens the default browser.
# Replace this shell so Ctrl+C reaches the server and stops it cleanly.
exec python3 serve.py "$@"
