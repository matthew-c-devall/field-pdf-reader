# Changelog

## Unreleased
- Offline launchers for macOS (`Start-PDF-Reader.command`) and Linux (`start-pdf-reader.sh`).
- Cross-platform offline zip (`FieldPDFReader-Offline-macOS-Linux-Windows.zip`) so Windows, Mac, and Linux users can download and run the reader without the Windows installer.
- `serve.py` handles a busy port, missing browser helpers, and Ctrl+C cleanly on macOS and Linux.

## v1.4.3 (Dec 15, 2026)
- New refine option **Same section**. Sections come from the PDF's bookmarks (outline). Two matches count as the same section even when they are on different pages. The finest bookmark level is used; a section runs from its bookmark to the next bookmark at the same or a higher level.
- New refine option **Within N pages** (1, 2, 3, 5 or 10; default 2).
- **Same section is the default** for PDFs that have discernible sections. PDFs without usable bookmarks keep the earlier behaviour (Same page). The mode in effect is shown under "Refine within", per PDF, including in "All open PDFs".
- A "Finding sections" step is shown while a PDF loads. Result pages show their section name.
- A previously saved default of "Same page" moves to "Same section" once; an explicit "Same line" or "Nearby on page" choice is kept.

## v1.4.2
- Saved picture text shows its size and is cleaned up automatically after 90 days unused.

## v1.4.1
- Clearer loading progress for large PDFs and multiple PDFs.

## v1.4
- Automatic background reading of picture text, Windows installer.
