# Dyno

[![CI](https://github.com/ku3h/dyno/actions/workflows/ci.yml/badge.svg)](https://github.com/ku3h/dyno/actions/workflows/ci.yml)

Polished demo videos of your web app, from a short script.

<p>
  <img src="docs/wide.jpg" width="49%" alt="A browser window showing a service log app, floating on a soft grey backdrop">
  <img src="docs/close.jpg" width="49%" alt="The same app in dark mode, zoomed in on the Add service button as the cursor clicks it">
</p>

You write what to do (click this, type that, scroll there) and Dyno plays it in a real browser, then turns the recording into a finished video. The cursor moves smoothly, the camera zooms in on each action and pulls back for scrolls, and the page sits in a clean browser window on a soft backdrop. Change your app, run the script again, and you get the same video with the new UI. There's no screen recorder, no retakes and no editing.

## What you get

- **Real browser, real input.** Dyno drives Chrome with actual mouse and keyboard events, so hover states, focus rings and animations are the real thing.
- **A cursor that moves like a hand.** Curved paths with minimum-jerk easing, a small dip as the button goes down and a ripple on every click. The page sees exactly the path the video shows.
- **A camera that follows the action.** It starts zooming as the cursor sets off, so it arrives with it. It pans between nearby actions instead of bouncing out and back in, and goes wide whenever the page moves.
- **Sharp text.** Pages are captured at 2× and rendered at 1080p, 60 fps.
- **Light and dark.** Record either colour scheme, or both in one run.
- **Repeatable.** The same script gives the same video. Keep a capture and re-render it with different settings in seconds.
- **No dependencies.** Plain Node.js and the Chrome you already have. Dyno even writes the MP4 itself.

## Quick start

You need Node.js 22 or newer, and Google Chrome, Chromium, Edge or Brave.

```bash
git clone https://github.com/ku3h/dyno.git
```

```bash
cd dyno
```

```bash
node bin/dyno.js doctor
```

```bash
node bin/dyno.js record examples/hello.json
```

`doctor` checks the browser starts and can encode video. `record` plays [examples/hello.json](examples/hello.json) against the small app in [examples/demo](examples/demo) and writes `examples/hello.mp4`. Run `npm link` once if you'd like a `dyno` command.

## Writing a script

A script is a JSON file: where to start, and a list of steps.

```json
{
  "url": "http://localhost:3000",
  "viewport": [1280, 800],
  "theme": "both",
  "output": "signup.mp4",
  "steps": [
    { "click": "text=Get started" },
    { "type": "Ada Lovelace", "into": "#name" },
    { "press": "Tab" },
    { "type": "ada@example.com" },
    { "click": "button[type=submit]", "pause": 1500 },
    { "scroll": "text=Pricing" },
    { "hover": ".plan.pro" }
  ]
}
```

### Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `url` | required | A web address, or a path to a local folder or HTML file (Dyno serves it for you at 127.0.0.1). |
| `viewport` | `[1440, 900]` | The browser's size in CSS pixels. |
| `theme` | `"light"` | `"light"`, `"dark"` or `"both"`. Sets the page's `prefers-color-scheme`; `"both"` makes two videos. |
| `fps` | `60` | `30` or `60`. |
| `output` | `<script name>.mp4` | Where the video goes: an `.mp4` in the script's folder or one inside it. Without it, the video is named after the script and saved beside it. To save it anywhere else, use `-o`. |
| `ready` | | An element to wait for before recording starts, e.g. `".hero"`. |
| `delay` | `300` | Milliseconds to wait once the page has loaded, up to 60 000. |
| `zoom` | `true` | The camera: `true` (1.7×), `false` (stay wide) or an amount from 1 to 3. Steps can set their own. |
| `frame` | `"browser"` | `"browser"` (a window with an address bar), `"plain"` (a window) or `"none"` (just the page). |
| `address` | the site's host | The text in the address bar. |

### Steps

Each step does one thing. Most take a `pause`: milliseconds to wait afterwards, up to 60 000.

| Step | Example | What it does |
| --- | --- | --- |
| `click` | `{ "click": "text=Save" }` | Moves to the element and clicks it. Takes `zoom` and `pause` (600). |
| `hover` | `{ "hover": ".card" }` | Moves to the element and rests there. Takes `zoom` and `pause` (700). |
| `type` | `{ "type": "Brake fluid", "into": "#task" }` | Clicks into the field (if `into` is given) and types at a human pace. Takes `into`, `delay` (65 ms a key), `zoom` and `pause` (500). |
| `press` | `{ "press": "Meta+K" }` | Presses a key or shortcut: `Enter`, `Tab`, `Escape`, arrows, letters, with `Meta`, `Ctrl`, `Alt` or `Shift`. A `+` on its own, or at the end (`Meta++`), is the plus key. Takes `pause` (400). |
| `scroll` | `{ "scroll": 600 }` | Scrolls smoothly by pixels (negative goes up), to `"top"` or `"bottom"`, or until an element is in view. Takes `pause` (300). |
| `wait` | `{ "wait": "text=Done" }` | Waits a number of milliseconds (up to 60 000), or until an element appears. Takes `timeout` (10 000, up to 600 000). |
| `open` | `{ "open": "/settings" }` | Goes to another page, on the same site or anywhere on the web (http or https). |
| `move` | `{ "move": [720, 450] }` | Moves the cursor to a point inside the viewport. Takes `pause` (300). |

### Pointing at elements

- `text=Save` finds the element showing that text. It prefers an exact match, then something you can click, then the smallest element.
- Anything else is a CSS selector: `#email`, `button[type=submit]`, `.card:nth-child(2)`.

Dyno waits up to 5 seconds for an element to appear and scrolls it into view before using it. If a step goes wrong, the message says which step and why, and suggests the fix for a likely typo.

### What a script can't do

A script is plain JSON, so it's fine to run one from someone else's repo. It can't reach past the demo:

- **Write over your files.** `output` is an `.mp4` in the script's folder or one inside it. Only `-o`, which you type yourself, saves anywhere else.
- **Put your files in the video.** `open` goes to web pages only, never `file:` or `javascript:` links. `url` can't serve your whole disk or home folder, and hidden files like `.env` and `.git` are never served.
- **Mess with your terminal.** Escape codes in a script, a page or an error are dropped before anything is printed.

And while it records:

- **Only Dyno's own pages can use its local server.** A page open in your everyday browser can't send its own video in place of yours, or read your site's files.
- **Nothing hangs forever.** Dialogs are answered with OK, and if the browser stops answering for a minute (a page stuck in a loop), the recording ends with a message.
- **Stopped part way, it cleans up.** Ctrl-C or a kill quits the browser and deletes the temporary frames and profile, and a half-written video never replaces the last good one.

Each of these has a test that tries to break it, in [test/hostile.test.js](test/hostile.test.js).

## Command line

```
dyno record <script.json>    play the script in a headless browser and make the video
dyno render <capture>        make the video again from a capture kept with --keep
dyno doctor                  check this machine can record

-o, --out <file.mp4>         where the video goes
--theme <light|dark|both>    record in this colour scheme
--size <width>x<height>      the browser's viewport, e.g. 1440x900
--fps <30|60>                frame rate (default 60)
--bitrate <Mbit/s>           video quality: lower makes smaller files (default about 12 at 1080p60)
--frame <browser|plain|none> the window drawn around the page (default browser)
--no-zoom                    keep the camera still
--poster                     also save a PNG of the first frame next to the video
--timeline                   also save <video>.timeline.json (see below)
--keep                       keep the raw capture, for dyno render
--chrome <path>              record with this Chrome, Chromium, Edge or Brave
```

### Putting a video on a web page

For the web, a lower bitrate keeps files small: `--bitrate 3` gives a 15-second 1080p video of about 5 MB that still reads well. With `--timeline`, Dyno also saves a small JSON file beside the video, so a page can follow along as it plays:

```json
{
  "version": 1,
  "duration": 13.8,
  "viewport": { "width": 1280, "height": 800 },
  "steps": [{ "line": "click text=Add service", "t0": 0.6, "t1": 2.1 }],
  "camera": { "rate": 30, "zoom": [1, 1, 1.02, 1.08] }
}
```

`steps` says when each step of the script ran, in the video's own time, so a page can highlight the step that's playing or jump to one. `camera.zoom` is how far the camera was zoomed in, sampled 30 times a second.

## How it works

1. **Play.** Dyno starts headless Chrome at 2× pixel density and talks to it over the DevTools protocol. It moves the mouse and types with real input events, and streams every painted frame with its timestamp. Each action goes into a timeline: when it happened, where, and what was under the cursor.
2. **Plan.** The camera reads the timeline and plans its shots. A click or a burst of typing becomes a close-up that starts as the cursor sets off. Actions close together share a shot, and scrolls and page loads are always wide. Critically damped springs smooth the result, so the camera eases in and settles without overshooting.
3. **Draw and encode.** A second headless page draws each frame of the video on a canvas: the backdrop, the window, the captured page under the camera, and the cursor. It uses the very same path maths the recorder used to drive the mouse. The browser's own H.264 encoder (WebCodecs) compresses each frame, and Node writes the MP4 by hand ([src/mp4.js](src/mp4.js)) with the index up front, so it starts playing before it has finished downloading.

```
bin/dyno.js          the command line
src/script.js        reads and checks scripts
src/chrome.js        finds and starts the browser
src/cdp.js           the DevTools protocol, over the WebSocket built into Node
src/driver.js        plays the steps with real input
src/path.js          cursor paths (shared by the recorder and the compositor)
src/record.js        the capture: frames and a timeline
src/camera.js        shot planning and springs (shared, too)
src/compositor/      draws and encodes the video, inside the browser
src/render.js        runs the compositor and collects the video
src/mp4.js           the MP4 writer
```

Run the tests with `npm test`. One of them records and renders a real clip, and it's skipped if no browser is installed. GitHub Actions runs the rest on Node 22, 24 and 26 for every push.

## Limitations

- Chrome-family browsers only: Dyno relies on the DevTools protocol and WebCodecs.
- Video only, as H.264 MP4. No audio yet.
- One tab: new windows and pop-ups aren't followed, and dialogs don't show in the video (Dyno presses OK).
- The finished video is held in memory until it's written, so Dyno suits demos of a few minutes rather than hours.
- Sites that block headless browsers won't record.

## Licence

MIT
