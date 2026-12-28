FIELD PDF READER  v1.4.3 (Dec 15, 2026)
=======================================

START IT
  Windows, macOS, and Linux can all run this reader offline. Pick the steps for your computer.
  A zero-download browser version is also available at:
    https://discussionsnetwork.co/field-pdf-reader.html

  WINDOWS
  1. Use the installer FieldPDFReader-Setup-1.4.3.exe, or unzip the portable offline zip
     (FieldPDFReader-Offline-macOS-Linux-Windows.zip) somewhere, e.g. Documents\pdf-reader.
  2. Double-click  Start-PDF-Reader.bat
     A small black window opens and your browser opens http://localhost:8765
     Leave the black window open while you work. Close it to stop.
  3. Click "Open PDF" (you can select several files at once) or drag one or more PDFs onto
     the window.

  Opening index.html directly does NOT work (browsers block it). Always use the .bat.
  If Windows SmartScreen asks about the .bat: More info > Run anyway.

  MACOS
  1. Download FieldPDFReader-Offline-macOS-Linux-Windows.zip and unzip it.
  2. Double-click  Start-PDF-Reader.command
     A Terminal window opens and your browser opens http://localhost:8765
     Leave the Terminal window open while you work. Close it to stop.
  3. On the first run, macOS may block the file. Right-click Start-PDF-Reader.command,
     choose Open, then confirm.
  4. Python 3 is required. If it is missing, the launcher explains how to install it.

  LINUX
  1. Download FieldPDFReader-Offline-macOS-Linux-Windows.zip and unzip it.
  2. Open a terminal in the unzipped folder and run:
       ./start-pdf-reader.sh
     or:  python3 serve.py
  3. Your browser opens http://localhost:8765. If it does not, open that address yourself.
     Leave the terminal open while you work. Press Ctrl+C to stop.
  4. Python 3 is required. If the script is not executable after unzipping:
       chmod +x start-pdf-reader.sh

  Nothing is uploaded. The server only answers this computer, and the app needs no internet.

  If you already used v1, your saved picture-text results carry over. You do not need to
  re-read pages you already finished.

MORE THAN ONE PDF AT A TIME (new in v1.3)
  - Open several PDFs in the same tab. Each one gets a tab under the toolbar. Click a tab to
    switch, click x (or middle-click) to close it, + to open another. Alt+Left / Alt+Right
    move between them. Opening a file that is already open just switches to it.
  - Each PDF remembers its own place, zoom and search.
  - "Search in" (left panel): "This PDF" or "All open PDFs". With All open PDFs, results are
    grouped by PDF (name and number of hits). Click a result to jump to that PDF, page and
    highlight. Refine, whole word, look-alike and the text/picture tags all work across PDFs.
  - Reading pictures runs one PDF after another in the background; you can keep reading any
    PDF while it runs. Tabs show "Reading pictures" while a PDF is being read.
  - Only the PDF you are looking at keeps its page images in memory; the others are released
    and redrawn when you switch back. Very large PDFs open together still use real memory
    for their text, so close ones you are done with.

OPENING SEVERAL LARGE PDFs (new in v1.4.1)
  - When you open or drop several PDFs at once, all their tabs appear right away, in the
    order you picked them. The first one is shown. The PDFs are then loaded one after
    another in the background.
  - Each tab shows what is happening to that PDF, with a small spinner:
      Waiting                   not started yet (another PDF is loading first)
      Opening file              reading the file and checking whether it is already open
      Loading pages             preparing the pages (count shown in the progress strip)
      Reading text              reading the text on each page
      Checking saved pictures   looking for picture text saved earlier
      Reading pictures          reading text inside pictures in the background
      (checkmark)               ready
  - While the PDF you are looking at is still loading, the page area shows a loading card
    with its name, the step and a progress bar. The progress strip under the toolbar shows
    the same step with counts, e.g. "Reading text 1,200 of 2,721", and how many PDFs are
    waiting. You can click any tab, or close a tab, while it is waiting or loading.
  - While pictures are being read, the strip shows the picture-reading progress and Stop
    as before, and adds the loading step at the end if a PDF is still loading.
  - If you search while a PDF is still loading, the results say so, e.g.
    "Results so far - 12 results on 5 pages - 2 PDFs are still loading, results will update".

READING TEXT IN PICTURES (automatic since v1.4)
  - Every PDF you open is read for text inside pictures by itself, in the background. There is
    nothing to click. The PDF you are looking at goes first; others follow in the order opened.
  - Pages that were already read (including pages saved by earlier versions) are skipped.
  - You can read, scroll and search while it runs. Results fill in as pages finish.
  - Pages with no text layer (scans, image drawings) are read whole. On pages that already
    have text, only the pictures (screenshots, photos, scanned diagrams) are read. Pages with
    no pictures are skipped in a blink. This is MUCH faster for big manuals.
  - Drawings made of lines (vector diagrams) are not pictures and are not read, unless the
    page has very little text and lots of lines; then the whole page is read.
  - The progress strip under the toolbar shows page X of Y, a recent-average s/page and about
    how long is left. "Stop" ends the reading; finished pages are kept. Close the PDF and open
    it again to read the rest. Closing a PDF's tab drops its waiting pages from the line.
  - Results are saved on this computer, so reopening the same file is instant.
  - Gear button: turn automatic reading off, render scale (3x default for small drawing text),
    drawing vs document layout, "Read the whole page (slow)" for text pages, and how many pages
    to read at once.

SAVED PICTURE TEXT AND AUTOMATIC CLEANUP (new in v1.4.2)
  - Text read from pictures is saved in the browser on this computer, so reopening the same
    PDF later does not read it again.
  - Saved picture text of PDFs that have not been opened for 90 days is forgotten
    automatically. This check runs quietly when the reader starts. For PDFs saved by earlier
    versions, the date the pages were read counts as the last time opened.
  - Gear button: under "Clear saved picture text" you can see how much space the saved
    picture text uses, e.g. "Saved picture text: 2.2 MB for 1 PDF (2,380 pages)".
    "Clear saved picture text" deletes all of it.

SAME SECTION (new in v1.4.3)
  - Manuals are organised in sections, and two terms in the same section often sit on
    different pages. "Same section" matches results that fall in the same section of the PDF,
    even when they are on different pages.
  - Sections come from the PDF's bookmarks (the outline / table of contents in the left pane
    of other PDF viewers). Each bookmark starts a section at its page and its place on the page.
    A section ends where the next bookmark starts, so with nested bookmarks (1 > 1.1 > 1.1.1)
    the smallest one counts: results in 1.1.1 and in 1.1.2 are in different sections.
  - It is the DEFAULT for "Refine within" whenever the PDF has usable bookmarks. For a PDF
    without bookmarks (or whose bookmarks do not point to at least two different pages) the
    reader uses "Same page" exactly like before. This is decided for each PDF, also with
    several PDFs open and "Search in: All open PDFs".
  - Under "Refine within" a short line tells you what is in effect, for example
    "Same section (from bookmarks)" or "No bookmarks found, using page options (same page)".
    The result list shows the section name next to the page number.
  - If you pick another option yourself (Same page, Same line, Nearby, Within N pages), the
    reader uses it for every PDF and the line says "Your choice: ...". It is remembered.
  - "Within N pages" (1, 2 by default, 3, 5 or 10): results match when they are at most N
    pages apart in the same PDF, ignoring bookmarks.
  - When a PDF is opened the reader looks for the bookmarks first (tab and progress strip
    say "Finding sections 120 of 965"); this takes well under a second for large manuals.
  - Limits: bookmarks that do not point anywhere are skipped. Results before the first
    bookmark use the same page. When a bookmark does not say where on the page the section
    starts, the whole page counts as that section. Text pages that are rotated count from
    the top of the page. Scans without bookmarks have no sections.
  - Earlier saved setting: if "Same page" was just the old default it moves to
    "Same section". "Same line" and "Nearby" choices stay as they were.

NESTED SEARCH
  - Type a term, press Ctrl+Enter (or "New search").
  - Type another term, press Enter (or "Search within results") to search only inside
    the current results.
  - "Refine within": Same section / Same page / Same line / Nearby on page (1/2" to 4") /
    Within N pages (new in v1.4.3, see below).
  - The chain shows as  24V > breaker > TB2 . Click any step to go back to it, x removes
    the last one.
  - "text" = from the PDF text layer, "picture" = read from a picture on the page.
  - "Look-alike characters (0/O, 1/I, 5/S…)" treats 0/O, 1/I/l, 5/S, 8/B, 2/Z as equal
    in text read from pictures (CAT5E often reads as CATSE).
  - The orange highlight on the page follows the letters of a word, including in Times and other
    proportional fonts.
  - Click a result to jump there. F3 / Shift+F3 = next / previous result.

KEYS  Ctrl+O open, Ctrl+F search box, Ctrl +/- or Ctrl+wheel zoom, Alt+PgUp/PgDn page.

Files: index.html, app.js, app.css, serve.ps1 (Windows launcher server), serve.py
(Python server for Windows, macOS, and Linux), Start-PDF-Reader.bat (Windows),
Start-PDF-Reader.command (macOS), start-pdf-reader.sh (Linux), vendor\ (pdf.js
4.10.38 and tesseract.js 5.1.1 with English data, Apache-2.0 licensed, included
for offline use).

CHANGES
  v1.4.3  "Same section" refine option (from PDF bookmarks) is the default for PDFs that
          have them; "Within N pages" option; note on which mode is in effect; section name
          shown in the results list. PDFs without bookmarks behave exactly as in v1.4.2.
  v1.4.2  Saved picture text of PDFs not opened for 90 days is forgotten automatically;
          size of the saved text shown under the gear button.
  v1.4.1  All tabs appear at once when several PDFs are opened; visible loading steps.
  v1.4    Automatic picture reading; Windows installer.
