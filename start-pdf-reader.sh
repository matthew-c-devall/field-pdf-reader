#!/bin/sh
# Field PDF Reader launcher for Linux. Run:  ./start-pdf-reader.sh
cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "Field PDF Reader needs Python 3, and python3 was not found."
  echo
  echo "Install it with your package manager, for example:"
  echo "  Debian / Ubuntu:  sudo apt install python3"
  echo "  Fedora:           sudo dnf install python3"
  echo "  Arch:             sudo pacman -S python"
  echo
  echo "Then run ./start-pdf-reader.sh again."
  exit 1
fi

# serve.py opens the default browser (usually via xdg-open). If that helper is
# missing, print the address so the reader can still be opened by hand.
if ! command -v xdg-open >/dev/null 2>&1; then
  echo "xdg-open was not found. After the server starts, open http://localhost:8765 in your browser."
fi

exec python3 serve.py "$@"
