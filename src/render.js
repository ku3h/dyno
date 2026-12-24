// @ts-check
import { rmSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection } from './cdp.js';
import { launch } from './chrome.js';
import { onStop } from './cleanup.js';
import { writeMp4 } from './mp4.js';
import { Page } from './page.js';
import { readBody, reply, startServer } from './server.js';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The video's size: 1080p with the window floating on a backdrop, or, with no frame, the page's own shape at
 * 1920 wide (H.264 wants even dimensions).
 * @param {{ width: number, height: number }} viewport
 * @param {'browser' | 'plain' | 'none'} frame
 */
export function videoSize(viewport, frame) {
  if (frame !== 'none') return { width: 1920, height: 1080 };
  const height = Math.round((1920 * viewport.height) / viewport.width / 2) * 2;
  return { width: 1920, height };
}

/**
 * Bits per second: about 12 Mbit/s for 1080p at 60 fps, which keeps small text crisp after compression.
 * @param {{ width: number, height: number }} size @param {number} fps
 */
export const bitrateFor = ({ width, height }, fps) => Math.round(width * height * fps * 0.096);

/**
 * Turn a capture (frames and timeline) into the finished MP4. The compositor page draws and encodes every
 * frame in a headless browser; this collects the encoded samples and writes the file.
 * @param {{
 *   dir: string,
 *   timeline: import('./record.js').Timeline,
 *   output: string,
 *   fps: 30 | 60,
 *   frame: 'browser' | 'plain' | 'none',
 *   bitrate?: number,
 *   poster?: string | null,
 *   chrome?: string,
 *   onProgress?: (done: number, total: number) => void,
 * }} options
 */
export async function render({ dir, timeline, output, fps, frame, bitrate, poster = null, chrome, onProgress }) {
  const size = videoSize(timeline.viewport, frame);
  const job = {
    timeline,
    output: { ...size, fps, frame, bitrate: bitrate ?? bitrateFor(size, fps), cursorSize: 1.45, posterAt: poster ? 0 : null },
  };

  const server = await startServer();
  server.mount('/frames/', join(dir, 'frames'));
  server.mount('/lib/', HERE);
  server.mount('/', join(HERE, 'compositor'));
  server.route('GET', '/job.json', (_req, res) => reply(res, 200, JSON.stringify(job), 'application/json'));

  /** @type {(value: Buffer) => void} */
  let finish = () => undefined;
  /** @type {(error: Error) => void} */
  let abort = () => undefined;
  /** @type {Promise<Buffer>} */
  const done = new Promise((resolve, reject) => {
    finish = resolve;
    abort = reject;
  });
  /** @type {Buffer | null} */
  let posterBytes = null;
  server.route('POST', '/progress', async (req, res) => {
    const { done: n, total } = JSON.parse((await readBody(req)).toString());
    onProgress?.(n, total);
    reply(res, 204, '');
  });
  server.route('POST', '/poster', async (req, res) => {
    posterBytes = await readBody(req);
    reply(res, 204, '');
  });
  server.route('POST', '/error', async (req, res) => {
    abort(new Error(`Rendering failed: ${(await readBody(req)).toString()}`));
    reply(res, 204, '');
  });
  server.route('POST', '/done', async (req, res) => {
    finish(await readBody(req));
    reply(res, 204, '');
  });

  const browser = await launch({ chrome, width: 800, height: 600, scale: 1 });
  try {
    const connection = await Connection.open(browser.wsUrl);
    const page = await Page.open(connection, { width: 800, height: 600, scale: 1 });
    page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => abort(new Error(`Rendering failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)));
    await page.send('Page.navigate', { url: `${server.origin}/` });
    const packed = await done;
    connection.close();

    const { meta, avcC, samples } = unpack(packed);
    const parts = writeMp4({ ...size, fps, avcC, samples, colour: meta.colour });
    // Written beside the output, then renamed into place: stopped or failing part way, the last good video
    // stays as it was instead of becoming half a file. The parts go out one after another, never joined.
    const partial = `${output}.part`;
    const forget = onStop(() => rmSync(partial, { force: true }));
    try {
      await writeFile(partial, parts);
      await rename(partial, output);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    } finally {
      forget();
    }
    if (poster && posterBytes) await writeFile(poster, posterBytes);
    return { ...size, frames: samples.length, bytes: parts.reduce((n, p) => n + p.length, 0), codec: meta.codec };
  } finally {
    await server.close();
    await browser.close();
  }
}

/**
 * Read the compositor's package: "DYNO", the JSON header's length, the decoder configuration's length, the
 * header, the configuration, then every sample back to back.
 * @param {Buffer} packed
 */
export function unpack(packed) {
  if (packed.length < 12 || packed.readUInt32BE(0) !== 0x44594e4f) throw new Error('The compositor sent back something unexpected.');
  const metaLength = packed.readUInt32BE(4);
  const avcCLength = packed.readUInt32BE(8);
  let at = 12;
  const meta = JSON.parse(packed.subarray(at, (at += metaLength)).toString());
  const avcC = packed.subarray(at, (at += avcCLength));
  const keys = new Set(meta.keys);
  const samples = meta.sizes.map((/** @type {number} */ size, /** @type {number} */ i) => ({ data: packed.subarray(at, (at += size)), key: keys.has(i) }));
  return { meta, avcC, samples };
}

/** The longest capture Dyno renders, in seconds. A longer one comes from a damaged file, not a recording. */
const LONGEST = 2 * 60 * 60;

/**
 * Check a capture's timeline before rendering it. A damaged or edited timeline.json could otherwise fail in
 * confusing ways, or claim to last a billion seconds and keep the renderer busy for good.
 * @param {any} timeline
 */
export function checkCapture(timeline) {
  const problem = (/** @type {string} */ what) => new Error(`The capture's timeline.json ${what}. Record it again with --keep to get a new one.`);
  const finite = (/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n);
  if (!timeline || typeof timeline !== 'object' || Array.isArray(timeline)) throw problem("isn't a timeline");
  if (timeline.version !== 1) throw problem(`is version ${JSON.stringify(timeline.version)}, and this Dyno reads version 1`);
  const { width, height, scale } = timeline.viewport ?? {};
  const pixels = (/** @type {unknown} */ n) => Number.isInteger(n) && /** @type {number} */ (n) >= 320 && /** @type {number} */ (n) <= 3840;
  if (!pixels(width) || !pixels(height) || !Number.isInteger(scale) || scale < 1 || scale > 4) throw problem('has a viewport no recording makes');
  if (!finite(timeline.duration) || timeline.duration <= 0 || timeline.duration > LONGEST) throw problem(`says it lasts ${timeline.duration} s; a capture lasts up to two hours`);
  if (typeof timeline.address !== 'string' || typeof timeline.title !== 'string') throw problem('is missing the address or the title');
  if (!Array.isArray(timeline.frames) || timeline.frames.length === 0) throw problem('lists no frames');
  for (const frame of timeline.frames) {
    // Frames are named by number, so a name can't point outside the capture's frames folder.
    if (!finite(frame?.t) || frame.t < 0 || typeof frame.file !== 'string' || !/^\d{6,}\.jpg$/.test(frame.file)) throw problem('lists a frame no recording makes');
  }
  const start = timeline.cursor?.start;
  if (!Array.isArray(start) || start.length !== 2 || !start.every(finite) || !Array.isArray(timeline.cursor.moves)) throw problem("is missing the cursor's path");
  if (!Array.isArray(timeline.events) || !Array.isArray(timeline.steps)) throw problem('is missing its events or steps');
}
