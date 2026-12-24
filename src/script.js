// @ts-check
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { parseKey } from './keys.js';
import { printable } from './log.js';

/**
 * @typedef {false | true | number} Zoom  false: keep the camera still; true: zoom by the default amount; a number: that zoom
 * @typedef {{ kind: 'wait', ms: number }
 *   | { kind: 'waitFor', target: string, timeout: number }
 *   | { kind: 'open', url: string }
 *   | { kind: 'click', target: string, zoom: Zoom, pause: number }
 *   | { kind: 'hover', target: string, zoom: Zoom, pause: number }
 *   | { kind: 'type', text: string, into: string | null, delay: number, zoom: Zoom, pause: number }
 *   | { kind: 'press', key: string, pause: number }
 *   | { kind: 'scroll', by: number | null, to: string | null, pause: number }
 *   | { kind: 'move', to: [number, number], pause: number }} Step
 * @typedef {Step & { line: string }} NamedStep  each step with a short description for the log
 *
 * @typedef {object} Script
 * @property {string} file        the script's path
 * @property {string} name        its name without the extension, for default output names
 * @property {string} url         where to start; a local folder is served at http://127.0.0.1
 * @property {string | null} root the local folder to serve, if the script points at files
 * @property {string} address     shown in the window's address bar
 * @property {{ width: number, height: number }} viewport
 * @property {'light' | 'dark' | 'both'} theme
 * @property {30 | 60} fps
 * @property {string | null} output   from the script, resolved next to it
 * @property {string | null} ready    wait for this element before recording starts
 * @property {number} delay       ms to wait after the page loads, before recording
 * @property {Zoom} zoom          the default camera zoom for actions
 * @property {'browser' | 'plain' | 'none'} frame  window drawn around the page
 * @property {NamedStep[]} steps
 */

const ACTIONS = ['click', 'hover', 'type', 'press', 'scroll', 'wait', 'open', 'move'];
/** The longest wait, pause or delay a script can ask for, in ms. A longer one is almost surely a typo. */
const MINUTE = 60_000;
const OPTIONS = { click: ['zoom', 'pause'], hover: ['zoom', 'pause'], type: ['into', 'delay', 'zoom', 'pause'], press: ['pause'], scroll: ['pause'], wait: ['timeout'], open: [], move: ['pause'] };

/** A script problem worth showing to the person who wrote it, not a crash. */
export class ScriptError extends Error {}

/**
 * Read and check a script file.
 * @param {string} file
 * @returns {Promise<Script>}
 */
export async function loadScript(file) {
  const path = resolve(file);
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new ScriptError(`Can't read ${printable(file)}.`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ScriptError(`${printable(file)} isn't valid JSON: ${error instanceof Error ? error.message : error}`);
  }
  return parseScript(raw, path);
}

/**
 * Check a script object and fill in the defaults.
 * @param {any} raw
 * @param {string} path the script file (relative URLs and outputs resolve next to it)
 * @returns {Promise<Script>}
 */
export async function parseScript(raw, path) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ScriptError('A script is a JSON object with a "url" and a list of "steps".');
  const known = ['url', 'viewport', 'theme', 'fps', 'output', 'ready', 'delay', 'zoom', 'frame', 'address', 'steps'];
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) throw new ScriptError(`Unknown setting "${printable(key)}"${hint(key, known)}.`);
  }
  if (typeof raw.url !== 'string' || !raw.url.trim()) throw new ScriptError('The script needs a "url": a web address, or a path to a local folder or HTML file.');

  const here = dirname(path);
  let url = raw.url.trim();
  /** @type {string | null} */
  let root = null;
  let address;
  if (/^https?:\/\//i.test(url)) {
    address = new URL(url).host;
  } else {
    // A local folder or file: Dyno serves it, so the page gets a real origin (fonts, fetch and modules all work).
    const target = resolve(here, url);
    const info = await stat(target).catch(() => null);
    if (!info) throw new ScriptError(`"url" points at ${printable(target)}, which doesn't exist.`);
    root = info.isDirectory() ? target : dirname(target);
    // Everything in the folder can be opened and recorded, so never the whole disk or home folder.
    if (root === parse(root).root || root === homedir()) throw new ScriptError(`"url" would serve all of ${root}. Point it at the site's own folder.`);
    url = info.isDirectory() ? '/' : `/${basename(target)}`;
    address = 'localhost';
  }
  if (raw.address !== undefined) {
    if (typeof raw.address !== 'string') throw new ScriptError('"address" is the text for the address bar, e.g. "kushpatel.dev".');
    address = raw.address;
  }

  const viewport = parseViewport(raw.viewport ?? [1440, 900]);
  const theme = raw.theme ?? 'light';
  if (!['light', 'dark', 'both'].includes(theme)) throw new ScriptError('"theme" is "light", "dark" or "both".');
  const fps = raw.fps ?? 60;
  if (fps !== 30 && fps !== 60) throw new ScriptError('"fps" is 30 or 60.');
  const frame = raw.frame ?? 'browser';
  if (!['browser', 'plain', 'none'].includes(frame)) throw new ScriptError('"frame" is "browser" (a window with an address bar), "plain" (a window) or "none".');
  const zoom = parseZoom(raw.zoom ?? true, 'zoom');
  if (raw.ready !== undefined && typeof raw.ready !== 'string') throw new ScriptError('"ready" is a selector to wait for before recording, e.g. ".hero".');
  const delay = raw.delay ?? 300;
  if (!isMs(delay, MINUTE)) throw new ScriptError('"delay" is milliseconds to wait before recording starts, up to 60000 (a minute).');
  const output = raw.output === undefined ? null : parseOutput(raw.output, here);

  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new ScriptError('"steps" is a list of actions, e.g. [{ "click": "text=Sign in" }].');
  const steps = raw.steps.map((/** @type {any} */ step, /** @type {number} */ i) => parseStep(step, i + 1, zoom, viewport));

  return {
    file: path,
    name: basename(path, extname(path)),
    url,
    root,
    address,
    viewport,
    theme,
    fps,
    output,
    ready: raw.ready ?? null,
    delay,
    zoom,
    frame,
    steps,
  };
}

/**
 * A number of milliseconds: a real number from 0 to `max` (JSON reads 1e400 as Infinity, which is no wait at all).
 * @param {unknown} value @param {number} max
 */
const isMs = (value, max) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;

/**
 * Where a script's video goes: an .mp4 in the script's folder, or one inside it. A script from someone else
 * shouldn't be able to write over any other file (the person running dyno can still pick anywhere with -o).
 * @param {unknown} value @param {string} here the script's folder
 */
function parseOutput(value, here) {
  const problem = '"output" is a file name for the video, e.g. "demo.mp4", in the script\'s folder or one inside it. To save it anywhere else, use -o.';
  if (typeof value !== 'string' || !/\.mp4$/i.test(value) || isAbsolute(value)) throw new ScriptError(problem);
  const output = resolve(here, value);
  const inside = relative(here, output);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new ScriptError(problem);
  return output;
}

/** @param {any} value */
export function parseViewport(value) {
  const [width, height] = Array.isArray(value) ? value : [value?.width, value?.height];
  const ok = (/** @type {any} */ n) => Number.isInteger(n) && n >= 320 && n <= 3840;
  if (!ok(width) || !ok(height)) throw new ScriptError('"viewport" is [width, height] in CSS pixels, e.g. [1440, 900].');
  return { width, height };
}

/**
 * @param {any} value
 * @param {string} where
 * @returns {Zoom}
 */
function parseZoom(value, where) {
  if (value === true || value === false) return value;
  if (typeof value === 'number' && value >= 1 && value <= 3) return value;
  throw new ScriptError(`${where}: "zoom" is true, false, or how far to zoom in (1 to 3, e.g. 1.6).`);
}

/**
 * @param {any} step
 * @param {number} n its position, for messages
 * @param {Zoom} zoom the script's default
 * @param {{ width: number, height: number }} viewport
 * @returns {NamedStep}
 */
function parseStep(step, n, zoom, viewport) {
  const where = `Step ${n}`;
  if (!step || typeof step !== 'object' || Array.isArray(step)) throw new ScriptError(`${where} should look like { "click": "text=Sign in" }.`);
  const keys = Object.keys(step);
  const actions = keys.filter((k) => ACTIONS.includes(k));
  if (actions.length === 0) {
    const guess = keys.map((k) => hint(k, ACTIONS)).find(Boolean) ?? '';
    throw new ScriptError(`${where} has no action${guess}. Use one of: ${ACTIONS.join(', ')}.`);
  }
  if (actions.length > 1) throw new ScriptError(`${where} has ${actions.join(' and ')}: one action per step.`);
  const [action] = actions;
  const allowed = /** @type {Record<string, string[]>} */ (OPTIONS)[action];
  for (const key of keys) {
    if (key !== action && !allowed.includes(key)) throw new ScriptError(`${where}: "${action}" doesn't take "${printable(key)}"${allowed.length ? ` (it takes ${allowed.join(', ')})` : ''}.`);
  }
  const value = step[action];
  const pause = (/** @type {number} */ fallback) => {
    if (step.pause === undefined) return fallback;
    if (!isMs(step.pause, MINUTE)) throw new ScriptError(`${where}: "pause" is milliseconds to wait afterwards, up to 60000 (a minute).`);
    return step.pause;
  };
  // What the terminal shows for the step, so it can't carry escape codes.
  const line = (/** @type {string} */ text) => printable(text);
  const stepZoom = step.zoom === undefined ? zoom : parseZoom(step.zoom, where);
  const target = (/** @type {string} */ what) => {
    if (typeof value !== 'string' || !value.trim()) throw new ScriptError(`${where}: "${action}" needs ${what}, e.g. "text=Sign in" or "#submit".`);
    return value.trim();
  };

  switch (action) {
    case 'click':
      return { kind: 'click', target: target('an element'), zoom: stepZoom, pause: pause(600), line: line(`click ${value}`) };
    case 'hover':
      return { kind: 'hover', target: target('an element'), zoom: stepZoom, pause: pause(700), line: line(`hover ${value}`) };
    case 'type': {
      if (typeof value !== 'string') throw new ScriptError(`${where}: "type" is the text to type.`);
      if (step.into !== undefined && (typeof step.into !== 'string' || !step.into.trim())) throw new ScriptError(`${where}: "into" is the field to type into, e.g. "input[name=email]".`);
      const delay = step.delay ?? 65;
      if (!isMs(delay, 5_000)) throw new ScriptError(`${where}: "delay" is milliseconds between keys, up to 5000.`);
      return { kind: 'type', text: value, into: step.into ?? null, delay, zoom: stepZoom, pause: pause(500), line: line(`type "${value}"${step.into ? ` into ${step.into}` : ''}`) };
    }
    case 'press':
      if (typeof value !== 'string' || !value) throw new ScriptError(`${where}: "press" is a key, e.g. "Enter", "Tab" or "Meta+K".`);
      try {
        parseKey(value); // checked now, so a typo stops the run before the browser starts, not half way through
      } catch (error) {
        throw new ScriptError(`${where}: ${printable(error instanceof Error ? error.message : error)}`);
      }
      return { kind: 'press', key: value, pause: pause(400), line: line(`press ${value}`) };
    case 'scroll':
      if (typeof value === 'number' && Number.isFinite(value)) return { kind: 'scroll', by: value, to: null, pause: pause(300), line: `scroll ${value > 0 ? 'down' : 'up'} ${Math.abs(value)}px` };
      if (typeof value === 'string' && value.trim()) return { kind: 'scroll', by: null, to: value.trim(), pause: pause(300), line: line(`scroll to ${value}`) };
      throw new ScriptError(`${where}: "scroll" is pixels (600 down, -600 up), "top", "bottom", or an element to bring into view.`);
    case 'wait':
      if (typeof value === 'number') {
        if (!isMs(value, MINUTE)) throw new ScriptError(`${where}: "wait" is milliseconds, up to 60000 (a minute). To wait for something to appear, give its selector.`);
        return { kind: 'wait', ms: value, line: `wait ${value} ms` };
      }
      if (typeof value === 'string' && value.trim()) {
        const timeout = step.timeout ?? 10_000;
        if (!isMs(timeout, 10 * MINUTE) || timeout === 0) throw new ScriptError(`${where}: "timeout" is milliseconds, up to 600000 (ten minutes).`);
        return { kind: 'waitFor', target: value.trim(), timeout, line: line(`wait for ${value}`) };
      }
      throw new ScriptError(`${where}: "wait" is milliseconds, or an element to wait for.`);
    case 'open': {
      if (typeof value !== 'string' || !value.trim()) throw new ScriptError(`${where}: "open" is a web address or a path on the same site.`);
      const url = value.trim();
      // Web pages only: a file: link would put a file from this computer in the video, and javascript: runs code.
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
      if (scheme && scheme !== 'http' && scheme !== 'https') throw new ScriptError(`${where}: "open" is a web address (http or https) or a path on the same site, not a ${printable(scheme)}: link.`);
      return { kind: 'open', url, line: line(`open ${url}`) };
    }
    case 'move': {
      const inside = (/** @type {unknown} */ n, /** @type {number} */ max) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max;
      if (!Array.isArray(value) || value.length !== 2 || !inside(value[0], viewport.width) || !inside(value[1], viewport.height)) {
        throw new ScriptError(`${where}: "move" is [x, y] in the page, inside the ${viewport.width}×${viewport.height} viewport, e.g. [720, 450].`);
      }
      return { kind: 'move', to: /** @type {[number, number]} */ (value), pause: pause(300), line: `move to ${value.join(', ')}` };
    }
    default:
      throw new ScriptError(`${where}: unknown action "${action}".`);
  }
}

/**
 * ' (did you mean "click"?)' for a likely typo, else ''.
 * @param {string} word
 * @param {string[]} choices
 */
function hint(word, choices) {
  let best = '';
  let bestDistance = 3;
  for (const choice of choices) {
    const d = distance(word.toLowerCase(), choice);
    if (d < bestDistance) [best, bestDistance] = [choice, d];
  }
  return best ? ` (did you mean "${best}"?)` : '';
}

/**
 * Edit distance between two short words.
 * @param {string} a
 * @param {string} b
 */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}
