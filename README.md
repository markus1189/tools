# Tools

A personal collection of self-contained web-based tools, hosted at **[markus1189.github.io/tools](https://markus1189.github.io/tools)**.

## Available Tools

- **Exercise Timer** - Stopwatch, countdown, and interval timer for workouts with audio cues
- **Video Delay** - Compare live and delayed video side-by-side for form checking and movement analysis
- **Stopwatch Media Control** - Control stopwatch using media controls on smartwatch or device (POC)
- **Map Annotator** - Annotate maps with drawings, shapes, and markers, shareable via link
- **Random Picker** - Cryptographically secure random selection tool with confetti celebration
- **GPX Viewer** - View GPX tracks with elevation analysis and climb/descent segmentation
- **Markdown Preview** - Live markdown editor with split-screen preview and HTML export
- **Barcode Wallet** - Store and display loyalty cards, tickets, and membership barcodes offline as a PWA
- **Interval Timer** - Interval timer for work/rest workouts with customizable blocks and ramp generator
- **JetCommand** - Control your BedJet V3 over Bluetooth LE: modes, temperature, fan, timer, memories and on-device programs, with a built-in demo
- **GZIP Compressor** - Compress and decompress text using GZIP with Base64 encoding and optional URL-safe replacements
- **Raindrop Quick Add** - Quickly add bookmarks to Raindrop.io with automatic metadata parsing
- **Routine Builder** - Create and track custom exercise routines with timer and rep-based exercises
- **Dorfromantik Wertung** - Digital score sheet for the Dorfromantik board game with task tracker, quick-entry chip strip in the footer (MRU-ordered, persisted across games), finalizable special tiles with explicit zero scoring, doublers, and shareable results
- **Dorfromantik Sakura Wertung** - Digital score sheet for Dorfromantik: Sakura with swipeable tabs for tasks, marker supply (with undo history) and scoring, a task tracker (fixed marker supply, Fujiyama 4-task limit, a bell that keeps ringing or vibrating (or stays mute) while a slot is free), wraparound and 7-tasks, scoring rows and a quick-entry strip in counting order, flag areas entered one by one with ±1 adjustment and a flag count each (feeding the Sternwarte), Rundum bonuses limited to completed tasks, cherry blossoms capped at 50, live campaign-cross progress, night and paper themes, and a campaign unlock list that survives sheet resets and hides locked rows
- **Schiffe versenken** - Two-phone Battleship over WebRTC: join by QR code or 4-letter code, drag-and-rotate fleet placement, quick 8×8 or classic 10×10 board, sounds and haptics, rematches with a running score, sealed fleets checked at the end, survives reloads and dropped connections
- **Solitaire** - Seven solitaire games in one offline page: Klondike, Spider, FreeCell, Pyramid, TriPeaks, Golf and Yukon, with numbered and solver-checked deals, hints, a rewind to the last winnable position, one-handed layout, statistics, English and German, and device-to-device sync by code; installs as an app; built from sources kept outside this repo
- **Einkaufszettel** - Shared shopping list without accounts (German UI): send a link or QR code and shop together live, end-to-end encrypted over public Nostr relays, works offline, sorts by store section, imports and exports text, CSV and JSON; lives in its own directory so that its service worker only covers itself, built from sources kept outside this repo
- **PWA Lab** - Runs every web app feature on the device in front of you and records which ones really worked, with evidence and a Markdown report for comparing devices: install, launch, window, offline, background, push, storage, USB, Bluetooth, HID, serial, NFC, MIDI, camera, graphics and more; a small satellite app beside it (`pwa-lab-satellite/`) shows the display and launch modes one install cannot combine

## Tech Stack

- **Self-contained HTML files** - Each tool is a single `.html` file with no build process
- **Vanilla JavaScript** - No frameworks, just modern browser APIs
- **CDN dependencies only** - External libraries loaded from CDN with pinned versions
- **Static hosting** - Served directly from GitHub Pages

## Development

See [CLAUDE.md](CLAUDE.md) for development guidelines and constraints.
