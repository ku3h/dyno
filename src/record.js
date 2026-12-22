// @ts-check
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connection } from './cdp.js';
import { launch } from './chrome.js';
import { Driver, now } from './driver.js';
import { Page, sleep } from './page.js';
import { startServer } from './server.js';

/** Pixel density of the capture: 2 gives Retina-sharp frames, so zooming in stays crisp. */
const SCALE = 2;

/**
 * @typedef {object} Timeline  everything the compositor needs, in seconds from the first frame
 * @property {1} version
 * @property {string} address
 * @property {string} title
 * @property {{ width: number, height: number, scale: number }} viewport
 * @property {'light' | 'dark'} theme
 * @property {number} duration
 * @property {{ start: [number, number], moves: import('./path.js').Move[] }} cursor
 * @property {import('./driver.js').TimelineEvent[]} events
 * @property {{ line: string, t0: number, t1: number }[]} steps  when each step of the script began and ended
 * @property {{ t: number, file: string }[]} frames  JPEGs in the frames folder
 */

/**
 * Play a script in a headless browser and capture it: every frame the page paints (JPEGs on disk) and a
 * timeline of where the cursor went and what happened when. Rendering turns the two into the video.
 * @param {import('./script.js').Script} script
 * @param {{ theme: 'light' | 'dark', dir: string, chrome?: string, onStep?: (line: string, n: number, of: number) => void }} options
 * @returns {Promise<Timeline>}
 */
export async function record(script, { theme, dir, chrome, onStep }) {
  const { width, height } = script.viewport;
  const framesDir = join(dir, 'frames');
  await mkdir(framesDir, { recursive: true });

  const browser = await launch({ chrome, width, height, scale: SCALE });
  // A local folder gets its own origin, so the site's absolute paths (/assets/...) work as they would live.
  const site = script.root ? await startServer() : null;
  if (site && script.root) site.mount('/', script.root);
  const origin = site ? site.origin : new URL(script.url).origin;
  const absolute = (/** @type {string} */ url) => new URL(url, `${origin}/`).href;

  try {
    const connection = await Connection.open(browser.wsUrl);
    const page = await Page.open(connection, { width, height, scale: SCALE, theme });
    await page.goto(absolute(script.url));
    const driver = new Driver(page, script.viewport);
    if (script.ready) await driver.find(script.ready, { timeout: 15_000 });
    await sleep(script.delay);
    const title = await page.evaluate(() => document.title);
    await driver.place();

    // Capture. The first frame is a screenshot, so the video has a picture from its very first moment even if
    // nothing on the page moves; after that the screencast sends a frame whenever the page paints.
    /** @type {{ t: number, file: string }[]} */
    const frames = [];
    /** @type {Promise<void>[]} */
    const writes = [];
    /** @param {string} data base64 JPEG @param {number} t */
    const keep = (data, t) => {
      const file = `${String(frames.length).padStart(6, '0')}.jpg`;
      frames.push({ t, file });
      writes.push(writeFile(join(framesDir, file), Buffer.from(data, 'base64')));
    };
    const first = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
    keep(first.data, now());
    page.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      page.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
      keep(data, metadata.timestamp ?? now());
    });
    const cast = () => page.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
    await cast();
    await sleep(600); // an establishing beat before the first action

    /** @type {{ line: string, t0: number, t1: number }[]} */
    const steps = [];
    for (const [i, step] of script.steps.entries()) {
      onStep?.(step.line, i + 1, script.steps.length);
      const started = now();
      await driver.run(step, {
        open: async (url) => {
          await page.goto(absolute(url));
          await cast();
        },
      });
      steps.push({ line: step.line, t0: started, t1: now() });
    }
    await sleep(1_000); // hold on the result for a moment
    await page.send('Page.stopScreencast');
    const end = now();
    await Promise.all(writes);
    connection.close();

    frames.sort((a, b) => a.t - b.t);
    const t0 = frames[0].t;
    const rel = (/** @type {number} */ t) => Math.round((t - t0) * 1e4) / 1e4;
    /** @type {Timeline} */
    const timeline = {
      version: 1,
      address: script.address,
      title,
      viewport: { width, height, scale: SCALE },
      theme,
      duration: rel(end),
      cursor: {
        start: driver.start,
        moves: driver.moves.map((m) => ({ ...m, t0: rel(m.t0), t1: rel(m.t1) })),
      },
      events: driver.events.map((e) => ('t' in e ? { ...e, t: rel(e.t) } : { ...e, t0: rel(e.t0), t1: rel(e.t1) })),
      steps: steps.map((s) => ({ line: s.line, t0: rel(s.t0), t1: rel(s.t1) })),
      frames: frames.map((f) => ({ t: rel(f.t), file: f.file })),
    };
    await writeFile(join(dir, 'timeline.json'), JSON.stringify(timeline));
    return timeline;
  } finally {
    await site?.close();
    await browser.close();
  }
}
