# PWA Lab

`pwa-lab/` is a directory because manifest, worker and every launch URL need one scope of their own.
Plain scripts, no build. `index.html` loads `js/db.js`, `js/lab.js`, then the feature files; `sw.js` imports
`js/db.js` and the `sw-*.js` files.

| File | Holds |
|---|---|
| `js/lab.js` | registry, rendering, page↔worker messages, report, reset |
| `js/db.js` | IndexedDB `pwa-lab`, used by page and worker |
| `js/install.js`, `js/launch.js`, `sw-launch.js` | install, manifest-driven launches, share target |
| `js/window.js`, `js/device.js` | window and system APIs |
| `js/hardware.js`, `js/media.js` | USB, Bluetooth, HID, serial, NFC, MIDI, gamepad; camera, sound, graphics |
| `js/offline.js`, `js/storage.js`, `sw-offline.js`, `demo/` | caching, updates, storage; `sw-offline.js` is the catch-all fetch handler |
| `js/background.js`, `js/webpush.js`, `sw-background.js` | sync, fetch, notifications, push |

## Adding a feature

```js
Lab.register({
    id: 'badge',                 // kebab-case, also the URL hash and the key of its proof
    group: 'window',             // install launch window offline background notify storage device hardware media
    title: 'App badge',
    what: 'Puts a number on the app icon.',   // one or two plain sentences
    where: 'Installed app on Windows, macOS, ChromeOS',
    docs: 'https://developer.mozilla.org/…',
    support: () => 'setAppBadge' in navigator ? (Lab.installed() ? 'ready' : ['install', 'Why, one sentence']) : 'no',
    init: ctx => {},             // optional, at startup: for listeners that must not miss an event
    render: ctx => [ctx.button('Set to 7', async () => {   // once, when the row is first opened
        await navigator.setAppBadge(7);
        ctx.line('Look at the app icon', 'success');
        ctx.prove('setAppBadge(7) resolved');
    }, 'primary')],
    stop: () => {},              // optional, when the row is closed: end a camera, a radio, an armed write
    reset: async () => {}        // optional: undo what Lab.reset() does not know about
});
```

- States: `ready`, `manual` (only the OS can start it), `install`, `blocked` (permission denied), `no`.
- `ctx`: `h(tag, props, ...children)`, `line(text, level)` with `info success warn error`, `fail(err)`,
  `prove(evidence)`, `confirm(question, evidence)`, `refresh()`, `button(label, fn, 'primary'|'danger')`. `fn` starts inside the click, so call the
  API that needs a gesture before the first `await`.
- `Lab`: `sw(type, data, transfer)` (reply of the worker), `activeRegistration()`, `registration()`, `installed()`,
  `displayMode()`, `banner(text, label, fn)`, `css(text)`, `log(level, text, detail)`. The window event `lab:worker` carries
  every worker broadcast in `detail`.
- Worker: `LabSW.on(type, fn)`, `LabSW.event(kind, text, featureId)`, `LabSW.prove(featureId, evidence)`, `LabSW.PREFIX`.

New page files also go into `index.html` and the precache list in `sw-offline.js` (the test checks this).

## Rules

- **Prove only what happened.** `prove` comes after the observable effect, with the measured value in it. An API that
  resolves without a visible effect is no proof on its own (Chrome on Linux resolves `setAppBadge()` and shows nothing); use `ctx.confirm` where the page can't tell. A state that was already
  there before the click (permission granted earlier, window already restored) is no proof either.
- **No private data in evidence or log**: the report is made for sharing. Counts, sizes and types instead of file names,
  device names, shared text or coordinates; the row itself may show them.
- **The origin is shared** with the other tools: caches start with `pwa-lab-`, the database is `pwa-lab`, localStorage keys
  start with `pwa-lab_`. No `localStorage.clear()`, no loop over all caches, registrations or databases. Use
  `Lab.registration()`, not `serviceWorker.ready` or `.getRegistration()`: those can return another tool's worker.
  Notification and persistent-storage permission count for the whole origin; say so in the UI.
- **Shared content is untrusted**: build nodes with `h`, never `innerHTML`.
- URLs are relative; the app lives under a sub-path. No filename may start with `_` (GitHub Pages drops it).
- A `fetch` listener outside `sw-offline.js` that answers calls `event.stopImmediatePropagation()` too.
- No secrets in the repo: the VAPID key pair is generated in the browser.

## Launch URLs

`./?from=shortcut-<id>` shortcuts, `./share` (POST, the worker answers with a 303 to `./?from=share`) share target,
`./?from=file` file handler, `./?from=protocol#uri=%s` protocol handler (behind the `#`, so the link does not reach the web server), `./?from=note` new note.

`../pwa-lab-satellite/` is a second, tiny app beside the lab. One install has one display mode, one share target and one
client mode; the satellite shows the others and is the target of the cross-app install demo.

## Checks

`node --test pwa-lab.test.mjs` from the repo root.
