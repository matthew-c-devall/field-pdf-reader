# Field PDF Reader (v1.4.3)

A fast, offline, local-only PDF reader built for large technical manuals, schematics, and multi-file field work. Everything runs on your own computer — nothing is uploaded, and no internet connection is required.

## Highlights

- **Nested drill-down search:** Search inside your current results (`24V > breaker > TB2`), refining by **Same section** (from the PDF's bookmarks; the default when a PDF has them), **Same page**, **Same line**, **Nearby on page** (1/2" to 4"), or **Within N pages**, with look-alike OCR character matching (`0/O`, `1/I/l`, `5/S`, `8/B`, `2/Z`).
- **Multi-PDF tabs & cross-PDF search:** Open multiple large PDFs at once, switch tabs seamlessly, and search either **This PDF** or **All open PDFs**.
- **Automatic background OCR:** Reads text inside scanned pages, diagrams, and embedded screenshots automatically using bundled [Tesseract.js](https://github.com/naptha/tesseract.js) while you keep reading and searching. Results are cached locally in your browser (with automatic 90-day cleanup).
- **100% local & offline:** Uses bundled [PDF.js](https://mozilla.github.io/pdf.js/) (4.10.38) and Tesseract.js (5.1.1) served only to `http://localhost:8765`.

## Quick Start (Windows)

### Option 1: Windows Installer
Download `FieldPDFReader-Setup-1.4.3.exe` from the [Releases](../../releases) page and run it.

### Option 2: Portable / From Source
1. Clone this repository (or download and unzip the source).
2. Double-click `Start-PDF-Reader.bat` (uses the built-in PowerShell server `serve.ps1`; `serve.py` is also included if you prefer Python).
3. Your browser will open `http://localhost:8765`. Keep the console window open while using the app.
4. Click **Open PDF** or drag and drop one or more PDF files onto the window.

> **Note:** Opening `index.html` directly via `file://` will not work due to browser security restrictions. Always launch via `Start-PDF-Reader.bat`, `serve.ps1`, or `serve.py`.

## Keyboard Shortcuts

- `Ctrl+O` — Open PDF(s)
- `Ctrl+F` — Focus search box
- `Ctrl+Enter` — New search
- `Enter` — Search within current results
- `F3` / `Shift+F3` — Next / previous match
- `Alt+Left` / `Alt+Right` — Switch PDF tabs
- `Alt+PgUp` / `Alt+PgDn` — Previous / next page
- `Ctrl + / -` or `Ctrl + Scroll` — Zoom

## Third-Party Libraries

Bundled in `vendor/` for offline use under the Apache-2.0 license:
- **PDF.js** 4.10.38
- **Tesseract.js** 5.1.1 (with English trained data)

## License

MIT — see [LICENSE](LICENSE).
