// @ts-check
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { onStop } from './cleanup.js';

const MAC = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
];
const LINUX = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
const WINDOWS = [
  join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
  join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
  join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
  join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
];

/** @param {string} command */
function onPath(command) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * The browser to record with: `override` (or $DYNO_CHROME) if given, else the first Chrome-family browser found.
 * @param {string} [override]
 */
export function findChrome(override = process.env.DYNO_CHROME) {
  if (override) {
    if (!existsSync(override)) throw new Error(`There's no browser at ${override}.`);
    return override;
  }
  const candidates = process.platform === 'darwin' ? MAC : process.platform === 'win32' ? WINDOWS : LINUX.map(onPath);
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error('Dyno records with Google Chrome, Chromium, Edge or Brave. Install one, or point --chrome (or DYNO_CHROME) at it.');
  return found;
}

/** Wait without giving way to anything else, for the moment a stop signal leaves. @param {number} ms */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Start a headless browser for one recording, with its own throwaway profile and a window the size of the
 * viewport. The screen's pixel density is forced (not just emulated) so captured frames come back at full
 * resolution: 2 gives Retina-sharp frames that stay crisp when the camera zooms in.
 * @param {{ chrome?: string, width: number, height: number, scale: number }} options
 */
export async function launch({ chrome, width, height, scale }) {
  const executable = findChrome(chrome);
  const profile = await mkdtemp(join(tmpdir(), 'dyno-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    `--force-device-scale-factor=${scale}`,
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    'about:blank',
  ];
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  // Stopped part way, Dyno has no time to wait for a polite exit: end the browser at once (its helper
  // processes go with it), then delete the profile.
  const forget = onStop(() => {
    child.kill('SIGKILL');
    sleepSync(300);
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  });

  /** @type {string} */
  const wsUrl = await new Promise((/** @type {(url: string) => void} */ resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => fail(new Error(`The browser didn't start within 20 s.\n${log}`)), 20_000);
    /** @param {Error} error */
    const fail = (error) => {
      clearTimeout(timer);
      reject(error);
    };
    child.stderr.on('data', (chunk) => {
      if (log.length < 20_000) log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`The browser quit (code ${code}) before it was ready.\n${log}`)));
  }).catch(async (error) => {
    // A browser that never got ready is still ours to quit, and its profile ours to delete.
    child.kill('SIGKILL');
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    forget();
    throw error;
  });

  return {
    executable,
    wsUrl,
    /** Quit the browser and delete its profile. */
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill();
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      forget();
    },
  };
}
