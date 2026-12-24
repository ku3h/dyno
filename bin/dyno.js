#!/usr/bin/env node
// @ts-check
import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { onStop } from '../src/cleanup.js';
import { doctor } from '../src/doctor.js';
import { dim, duration, fail, heading, note, ok, printable, size } from '../src/log.js';
import { record } from '../src/record.js';
import { checkCapture, render } from '../src/render.js';
import { loadScript, parseViewport, ScriptError } from '../src/script.js';
import { makeTrack } from '../src/track.js';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `
  dyno ${pkg.version}: polished demo videos of your web app, from a short script.

  Usage
    dyno record <script.json>    play the script in a headless browser and make the video
    dyno render <capture>        make the video again from a capture kept with --keep
    dyno doctor                  check this machine can record

  Options
    -o, --out <file.mp4>         where the video goes (default: the script's "output", or <script>.mp4 beside it)
    --theme <light|dark|both>    record in this colour scheme (both makes two videos)
    --size <width>x<height>      the browser's viewport, e.g. 1440x900
    --fps <30|60>                frame rate (default 60)
    --bitrate <Mbit/s>           video quality: lower makes smaller files (default about 12 at 1080p60)
    --frame <browser|plain|none> the window drawn around the page (default browser)
    --no-zoom                    keep the camera still
    --poster                     also save a PNG of the first frame next to the video
    --timeline                   also save <video>.timeline.json: each step's timing and the camera's zoom
    --keep                       keep the raw capture, for dyno render
    --chrome <path>              record with this Chrome, Chromium, Edge or Brave
    -h, --help                   show this help
    -v, --version                show the version
`;

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      out: { type: 'string', short: 'o' },
      theme: { type: 'string' },
      size: { type: 'string' },
      fps: { type: 'string' },
      bitrate: { type: 'string' },
      frame: { type: 'string' },
      zoom: { type: 'boolean' },
      poster: { type: 'boolean' },
      timeline: { type: 'boolean' },
      keep: { type: 'boolean' },
      chrome: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  console.log(HELP);
  process.exit(2);
}

const { values, positionals } = args;
const [command, target] = positionals;

try {
  if (values.version) {
    console.log(pkg.version);
  } else if (values.help || !command) {
    console.log(HELP);
  } else if (command === 'doctor') {
    const healthy = await doctor({ chrome: values.chrome });
    process.exitCode = healthy ? 0 : 1;
  } else if (command === 'record') {
    await recordCommand();
  } else if (command === 'render') {
    await renderCommand();
  } else {
    fail(`Unknown command "${command}".`);
    console.log(HELP);
    process.exitCode = 2;
  }
} catch (error) {
  // Plain message by default; DYNO_DEBUG=1 shows where it came from.
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
  // The message can quote a script, a page or the browser, so it's made safe to print.
  fail(printable(error instanceof Error ? error.message : error));
  if (process.env.DYNO_DEBUG && error instanceof Error && !(error instanceof ScriptError)) console.error(error.stack);
  process.exitCode = 1;
}

/** The fps and frame options, checked. */
function videoOptions(/** @type {{ fps: 30 | 60, frame: 'browser' | 'plain' | 'none' }} */ defaults) {
  let { fps, frame } = defaults;
  /** @type {number | undefined} bits per second, or undefined for the default */
  let bitrate;
  if (values.bitrate) {
    const mbps = Number(values.bitrate);
    if (!Number.isFinite(mbps) || mbps < 0.5 || mbps > 50) throw new ScriptError('--bitrate is megabits per second, from 0.5 to 50, e.g. 4.');
    bitrate = Math.round(mbps * 1e6);
  }
  if (values.fps) {
    if (values.fps !== '30' && values.fps !== '60') throw new ScriptError('--fps is 30 or 60.');
    fps = values.fps === '30' ? 30 : 60;
  }
  if (values.frame) {
    if (!['browser', 'plain', 'none'].includes(values.frame)) throw new ScriptError('--frame is browser, plain or none.');
    frame = /** @type {'browser' | 'plain' | 'none'} */ (values.frame);
  }
  return { fps, frame, bitrate };
}

/**
 * With --timeline, save what a web page needs to follow the video, next to it.
 * @param {import('../src/record.js').Timeline} timeline @param {string} output the video's path
 */
async function saveTrack(timeline, output) {
  if (!values.timeline) return;
  const file = output.replace(/\.mp4$/i, '') + '.timeline.json';
  await writeFile(file, JSON.stringify(makeTrack(timeline)));
  ok(shown(file));
}

/** A live "rendering 42%" line in a terminal; silent otherwise. */
function progress() {
  return (/** @type {number} */ done, /** @type {number} */ total) => {
    if (process.stdout.isTTY) process.stdout.write(`\r\x1b[K  ${dim('·')} rendering ${Math.round((done / total) * 100)}%`);
  };
}

function clearLine() {
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
}

/** A path as the person would type it: relative to where they ran dyno. @param {string} path */
function shown(path) {
  const near = relative(process.cwd(), path);
  return near && !near.startsWith('..') ? near : path;
}

async function recordCommand() {
  if (!target) throw new ScriptError('Which script? For example: dyno record demo.json');
  const script = await loadScript(target);
  if (values.theme) {
    if (!['light', 'dark', 'both'].includes(values.theme)) throw new ScriptError('--theme is light, dark or both.');
    script.theme = /** @type {'light' | 'dark' | 'both'} */ (values.theme);
  }
  if (values.size) {
    const match = values.size.match(/^(\d+)x(\d+)$/);
    const problem = '--size is <width>x<height>, each from 320 to 3840, e.g. 1440x900.';
    if (!match) throw new ScriptError(problem);
    try {
      script.viewport = parseViewport([Number(match[1]), Number(match[2])]);
    } catch {
      throw new ScriptError(problem);
    }
  }
  if (values.zoom === false) for (const step of script.steps) if ('zoom' in step) step.zoom = false;
  const { fps, frame, bitrate } = videoOptions({ fps: script.fps, frame: script.frame });

  const themes = script.theme === 'both' ? /** @type {const} */ (['light', 'dark']) : [script.theme];
  const base = values.out ? resolve(values.out) : script.output ?? join(dirname(script.file), `${script.name}.mp4`);
  for (const theme of themes) {
    const output = themes.length > 1 ? base.replace(/(\.mp4)?$/i, `-${theme}.mp4`) : base;
    const poster = values.poster ? output.replace(/\.mp4$/i, '') + '.png' : null;
    heading(`dyno record ${shown(script.file)} ${dim(`(${theme})`)}`);
    const dir = await mkdtemp(join(tmpdir(), 'dyno-capture-'));
    // Stopped part way, the capture is no use, even with --keep: it has no timeline yet.
    const forget = onStop(() => rmSync(dir, { recursive: true, force: true }));
    try {
      const started = Date.now();
      const timeline = await record(script, { theme, dir, chrome: values.chrome, onStep: (line, n, of) => note(`${dim(`${n}/${of}`)} ${line}`) });
      ok(`Captured ${timeline.frames.length} frames over ${duration(timeline.duration)}`);
      await mkdir(dirname(output), { recursive: true });
      const video = await render({ dir, timeline, output, fps, frame, bitrate, poster, chrome: values.chrome, onProgress: progress() });
      clearLine();
      ok(`Rendered ${video.width}×${video.height} at ${fps} fps in ${duration((Date.now() - started) / 1000)}`);
      ok(`${shown(output)} ${dim(size(video.bytes))}`);
      if (poster) ok(shown(poster));
      await saveTrack(timeline, output);
      if (values.keep) note(`Capture kept in ${dir} (dyno render ${dir})`);
    } finally {
      if (!values.keep) await rm(dir, { recursive: true, force: true });
      forget();
    }
  }
  console.log('');
}

async function renderCommand() {
  if (!target) throw new ScriptError('Which capture? For example: dyno render /tmp/dyno-capture-abc123');
  const dir = resolve(target);
  let timeline;
  try {
    timeline = JSON.parse(await readFile(join(dir, 'timeline.json'), 'utf8'));
  } catch {
    throw new ScriptError(`${target} isn't a capture folder (it has no timeline.json). Record with --keep to get one.`);
  }
  try {
    checkCapture(timeline);
  } catch (error) {
    throw new ScriptError(error instanceof Error ? error.message : String(error));
  }
  const { fps, frame, bitrate } = videoOptions({ fps: 60, frame: 'browser' });
  const output = values.out ? resolve(values.out) : resolve(`${basename(dir)}.mp4`);
  const poster = values.poster ? output.replace(/\.mp4$/i, '') + '.png' : null;
  heading(`dyno render ${shown(dir)}`);
  const started = Date.now();
  await mkdir(dirname(output), { recursive: true });
  const video = await render({ dir, timeline, output, fps, frame, bitrate, poster, chrome: values.chrome, onProgress: progress() });
  clearLine();
  ok(`Rendered ${video.width}×${video.height} at ${fps} fps in ${duration((Date.now() - started) / 1000)}`);
  ok(`${shown(output)} ${dim(size(video.bytes))}`);
  if (poster) ok(shown(poster));
  await saveTrack(timeline, output);
  console.log('');
}
