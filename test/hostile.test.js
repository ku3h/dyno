// @ts-check
// What a script from someone else, a page, or another program on the same machine could try against Dyno, and
// the ways a recording can go wrong part way. The tests that need a browser are skipped without one (and with
// DYNO_SKIP_E2E=1), like the end-to-end test.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Connection } from '../src/cdp.js';
import { findChrome } from '../src/chrome.js';
import { writeMp4 } from '../src/mp4.js';
import { record } from '../src/record.js';
import { checkCapture } from '../src/render.js';
import { parseScript, ScriptError } from '../src/script.js';
import { startServer } from '../src/server.js';
import { boxes, find } from './helpers/mp4-reader.js';

const BIN = resolve(import.meta.dirname, '../bin/dyno.js');
const here = resolve(import.meta.dirname, '../examples/test.json');
const remote = (/** @type {object} */ extra = {}) => ({ url: 'https://example.com/app', steps: [{ click: 'text=Sign in' }], ...extra });
const refuses = (/** @type {any} */ raw, /** @type {RegExp} */ message) =>
  assert.rejects(parseScript(raw, here), (error) => {
    assert.ok(error instanceof ScriptError, `${JSON.stringify(raw)} threw ${error}`);
    assert.match(error.message, message);
    return true;
  }, `${JSON.stringify(raw)} was accepted`);
const accepts = (/** @type {any} */ raw) => parseScript(raw, here);
/** Anything a terminal acts on instead of showing. */
const UNPRINTABLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
/** What JSON gives for a number too big to hold: 1e400 reads as Infinity. */
const HUGE = JSON.parse('1e400');

/** @type {string | false} */
let noBrowser = process.env.DYNO_SKIP_E2E ? 'DYNO_SKIP_E2E is set' : false;
try {
  if (!noBrowser) findChrome();
} catch {
  noBrowser = 'no Chrome, Chromium, Edge or Brave found';
}

/** Run the dyno command; resolves with its exit code and what it printed. */
async function dyno(/** @type {string[]} */ args, /** @type {Record<string, string>} */ env = {}) {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { env: { ...process.env, NO_COLOR: '1', ...env } });
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const e = /** @type {{ code?: number, stdout?: string, stderr?: string }} */ (error);
    return { code: e.code ?? -1, output: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

test('a script keeps its video in its own folder, as an .mp4', async () => {
  for (const output of ['/tmp/x.mp4', join(homedir(), '.zshrc'), '../escape.mp4', 'videos/../../escape.mp4', '.zshrc', 'notes.txt', 'demo', 'videos/']) {
    await refuses(remote({ output }), /"output"/);
  }
  for (const output of ['demo.mp4', 'out/demo.mp4', './out/Demo.MP4']) assert.ok((await accepts(remote({ output }))).output?.startsWith(resolve(here, '..')));
  // The person running dyno can still send the video anywhere with -o.
});

test('a script opens only web pages: never files, browser pages or script', async () => {
  const bad = ['file:///etc/passwd', ' FILE:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<h1>hi', 'chrome://settings', 'view-source:https://example.com', 'about:blank', 'blob:https://example.com/1'];
  for (const url of bad) await refuses(remote({ steps: [{ open: url }] }), /"open"/);
  for (const url of ['https://example.com/pricing', 'HTTP://example.com', '/settings', 'settings.html', '?tab=2', '#faq', '//cdn.example.com/page']) {
    assert.equal((await accepts(remote({ steps: [{ open: url }] }))).steps[0].kind, 'open', url);
  }
});

test('a script cannot serve the whole disk or the home folder', async () => {
  await refuses({ url: '/', steps: [{ wait: 1 }] }, /"url"/);
  await refuses({ url: homedir(), steps: [{ wait: 1 }] }, /"url"/);
});

test('a script takes only real, sensible numbers', async () => {
  const steps = [
    { wait: HUGE },
    { wait: 3e9 },
    { wait: -1 },
    { click: 'a', pause: HUGE },
    { click: 'a', pause: 3_600_000 },
    { type: 'x', delay: HUGE },
    { wait: '#x', timeout: HUGE },
    { wait: '#x', timeout: 0 },
    { scroll: HUGE },
    { scroll: -HUGE },
    { move: [HUGE, 10] },
    { move: [-1, 10] },
    { move: [10, 100_000] },
  ];
  for (const step of steps) await refuses(remote({ steps: [step] }), /Step 1/);
  await refuses(remote({ delay: HUGE }), /"delay"/);
  await refuses(remote({ delay: 3_600_000 }), /"delay"/);
  assert.ok(await accepts(remote({ steps: [{ wait: 60_000 }, { move: [1440, 900] }, { scroll: -20_000 }, { wait: '#x', timeout: 600_000 }] })));
});

test('a script names keys that exist, checked before the browser starts, and can press plus', async () => {
  for (const press of ['+', 'Meta++', 'Shift+Tab', 'Control+Shift+K', 'a', 'Enter', 'é']) assert.ok(await accepts(remote({ steps: [{ press }] })), press);
  for (const press of ['Shift+', 'Hyper+K', 'NoSuchKey', '++', 'Meta+']) await refuses(remote({ steps: [{ press }] }), /Step 1/);
});

test('escape codes in a script stay out of the terminal', async () => {
  const nasty = '\u001b[2J\u001b]52;c;aGk=\u0007\u009b31m';
  const script = await accepts(remote({ steps: [{ click: `#go${nasty}` }, { type: `hi${nasty}` }, { open: `/x${nasty}` }] }));
  for (const step of script.steps) assert.doesNotMatch(step.line, UNPRINTABLE, step.line);
  await assert.rejects(accepts(remote({ [`url${nasty}`]: 1 })), (error) => error instanceof Error && !UNPRINTABLE.test(error.message));
  await assert.rejects(accepts(remote({ steps: [{ [`clik${nasty}`]: 'a' }] })), (error) => error instanceof Error && !UNPRINTABLE.test(error.message));

  const dir = await mkdtemp(join(tmpdir(), 'dyno-hostile-'));
  try {
    const file = join(dir, `bad${nasty}.json`);
    await writeFile(file, JSON.stringify({ url: 'https://example.com', [`steps${nasty}`]: [] }));
    const run = await dyno(['record', file]);
    assert.equal(run.code, 1);
    assert.doesNotMatch(run.output, UNPRINTABLE, run.output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('--size has the same limits as a script\'s viewport', async () => {
  const hello = resolve(import.meta.dirname, '../examples/hello.json');
  // A browser that isn't there: a size that gets through the check fails on the browser instead.
  const env = { DYNO_CHROME: join(tmpdir(), 'no-such-browser') };
  for (const size of ['0x0', '1x1', '99999x99999', '320x99999']) {
    const run = await dyno(['record', hello, '--size', size], env);
    assert.equal(run.code, 1, run.output);
    assert.match(run.output, /--size/, `--size ${size}: ${run.output}`);
  }
  assert.match((await dyno(['record', hello, '--size', '1440x900'], env)).output, /no browser/);
});

/** One raw request, sent exactly as written (no URL clean-up on the way). */
function send(/** @type {string} */ origin, /** @type {string} */ path, /** @type {{ method?: string, headers?: Record<string, string> }} */ options = {}) {
  const { hostname, port } = new URL(origin);
  return new Promise((done, fail) => {
    const req = request({ hostname, port, path, method: options.method ?? 'GET', headers: options.headers ?? {} }, (res) => {
      let body = '';
      res.setEncoding('latin1');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => done({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', fail);
    req.end(options.method === 'POST' ? 'posted' : undefined);
  });
}

test('the local server serves only its own folder, to its own pages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dyno-serve-'));
  const site = join(dir, 'site');
  await mkdir(join(site, 'sub'), { recursive: true });
  await mkdir(join(site, '.git'));
  await mkdir(join(site, '.well-known'));
  await writeFile(join(site, 'index.html'), 'home');
  await writeFile(join(site, 'sub', 'page.html'), 'page');
  await writeFile(join(site, '.env'), 'SECRET=1');
  await writeFile(join(site, '.git', 'config'), 'SECRET');
  await writeFile(join(site, '.well-known', 'security.txt'), 'contact');
  await writeFile(join(dir, 'outside.txt'), 'SECRET');
  const server = await startServer();
  server.mount('/', site);
  let posted = 0;
  server.route('POST', '/done', (_req, res) => {
    posted++;
    res.writeHead(204).end();
  });
  const get = (/** @type {string} */ path, /** @type {Record<string, string>} */ headers = {}) => /** @type {Promise<{ status: number, body: string }>} */ (send(server.origin, path, { headers }));
  try {
    assert.deepEqual(await get('/'), { status: 200, body: 'home' });
    assert.deepEqual(await get('/sub/page.html'), { status: 200, body: 'page' });
    assert.deepEqual(await get('/.well-known/security.txt'), { status: 200, body: 'contact' });
    const climbs = ['/../outside.txt', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/sub/..%2f..%2foutside.txt', '/%2e%2e%2foutside.txt', '/..\\outside.txt', '/sub/%5c..%5c..%5coutside.txt'];
    const hidden = ['/.env', '/.git/config', '/sub/../.env', '/%2eenv', '/.git/', '/sub/%2e%2e/.env'];
    for (const path of [...climbs, ...hidden]) {
      const res = await get(path);
      assert.equal(res.status, 404, `${path} gave ${res.status}`);
      assert.doesNotMatch(res.body, /SECRET/, path);
    }
    for (const path of ['/%E0%A4%A', '/%', '/%zz']) assert.equal((await get(path)).status, 400, path);
    for (const path of ['/%00', '/index.html%00.png']) assert.equal((await get(path)).status, 404, path);

    // A page in another browser, or one reached through a DNS name that points here, is not Dyno's page.
    assert.equal((await get('/', { host: 'evil.example' })).status, 403);
    assert.equal((await get('/', { host: `evil.example:${new URL(server.origin).port}` })).status, 403);
    const post = (/** @type {Record<string, string>} */ headers) => /** @type {Promise<{ status: number }>} */ (send(server.origin, '/done', { method: 'POST', headers }));
    assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ origin: 'null' })).status, 403);
    assert.equal(posted, 0, 'nothing from another site reached the handler');
    assert.equal((await post({ origin: server.origin })).status, 204);
    assert.equal(posted, 1);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('gives up on a browser that stops answering, instead of waiting forever', async () => {
  const silent = { addEventListener() {}, send() {}, close() {} };
  const connection = new Connection(/** @type {any} */ (silent), { timeout: 50 });
  await assert.rejects(connection.send('Runtime.evaluate', {}), /didn't answer Runtime\.evaluate/);
});

test('writes the 64-bit size a video over 4 GB needs', () => {
  const avcC = new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x2a, 0x01, 0x00, 0x02, 0x68, 0xee]);
  // The same megabyte stands in for every sample, so the test holds 1 MB, not 4.
  const chunk = new Uint8Array(1 << 20);
  const count = 4100;
  const samples = Array.from({ length: count }, (_, i) => ({ data: chunk, key: i === 0 }));
  const parts = writeMp4({ width: 1920, height: 1080, fps: 60, avcC, samples });
  const [ftyp, moov, mdat] = parts;
  const data = count * chunk.length;
  assert.ok(data > 2 ** 32);
  assert.equal(mdat.length, 16, 'a 16-byte header');
  assert.equal(mdat.readUInt32BE(0), 1, 'size 1: the real size follows in 64 bits');
  assert.equal(mdat.toString('latin1', 4, 8), 'mdat');
  assert.equal(Number(mdat.readBigUInt64BE(8)), data + 16);
  const stco = find(boxes(Buffer.concat([ftyp, moov])), 'moov/trak/mdia/minf/stbl/stco').body;
  assert.equal(stco.readUInt32BE(8), ftyp.length + moov.length + 16, 'the chunk offset points past the longer header');
  assert.equal(
    parts.reduce((n, p) => n + p.length, 0),
    ftyp.length + moov.length + 16 + data,
  );
});

test('refuses a damaged capture instead of rendering it forever', async () => {
  const good = {
    version: 1,
    address: 'localhost',
    title: 'Demo',
    viewport: { width: 800, height: 500, scale: 2 },
    theme: 'light',
    duration: 3.5,
    cursor: { start: [400, 250], moves: [] },
    events: [],
    steps: [],
    frames: [{ t: 0, file: '000000.jpg' }],
  };
  assert.doesNotThrow(() => checkCapture(good));
  const damaged = [
    {},
    null,
    [],
    { ...good, version: 2 },
    { ...good, duration: HUGE },
    { ...good, duration: 1e9 },
    { ...good, duration: -1 },
    { ...good, viewport: { width: 0, height: 500, scale: 2 } },
    { ...good, viewport: { width: 800, height: 500, scale: 1e6 } },
    { ...good, frames: [] },
    { ...good, frames: [{ t: 0, file: '../../etc/passwd' }] },
    { ...good, frames: [{ t: HUGE, file: '000000.jpg' }] },
    { ...good, cursor: null },
    { ...good, events: 'none' },
    { ...good, title: 42 },
  ];
  for (const timeline of damaged) assert.throws(() => checkCapture(timeline), /capture/, JSON.stringify(timeline));

  const dir = await mkdtemp(join(tmpdir(), 'dyno-capture-test-'));
  try {
    await writeFile(join(dir, 'timeline.json'), JSON.stringify({ ...good, duration: 1e9 }));
    const run = await dyno(['render', dir, '-o', join(dir, 'out.mp4')], { DYNO_CHROME: join(tmpdir(), 'no-such-browser') });
    assert.equal(run.code, 1);
    assert.match(run.output, /capture/, run.output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A small site for the browser tests. @param {Record<string, string>} files */
async function site(files) {
  const dir = await mkdtemp(join(tmpdir(), 'dyno-hostile-site-'));
  await mkdir(join(dir, 'site'));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, 'site', name), text);
  return dir;
}

test('answers a page\'s dialogs, so a recording never hangs on one', { skip: noBrowser, timeout: 45_000 }, async () => {
  const dir = await site({
    'index.html': `<!doctype html><title>Dialogs</title>
      <button id="go" onclick="alert('hello'); out.textContent = confirm('Sure?') ? 'yes' : 'no'">Go</button><p id="out"></p>`,
  });
  try {
    const script = await parseScript({ url: './site', viewport: [800, 500], delay: 0, steps: [{ click: '#go', pause: 100 }, { wait: 'text=yes', timeout: 5000 }] }, join(dir, 'dialogs.json'));
    const timeline = await record(script, { theme: 'light', dir: join(dir, 'capture'), onStep: () => undefined });
    assert.equal(timeline.steps.length, 2, 'both steps ran: the dialogs were answered, and OK was pressed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reports a page too slow to load instead of crashing', { skip: noBrowser, timeout: 45_000 }, async () => {
  // The page answers after the load timeout: the timeout used to fire with nothing listening, which ends Node.
  const slow = createServer((_req, res) => setTimeout(() => res.end('<!doctype html><title>Slow</title>'), 2_500));
  slow.listen(0, '127.0.0.1');
  await once(slow, 'listening');
  const address = slow.address();
  assert.ok(address && typeof address === 'object');
  const dir = await mkdtemp(join(tmpdir(), 'dyno-slow-'));
  try {
    const { Page } = await import('../src/page.js');
    const { launch } = await import('../src/chrome.js');
    const browser = await launch({ width: 800, height: 500, scale: 1 });
    try {
      const connection = await Connection.open(browser.wsUrl);
      const page = await Page.open(connection, { width: 800, height: 500, scale: 1 });
      await assert.rejects(page.goto(`http://127.0.0.1:${address.port}/`, { timeout: 1_000 }), /didn't finish loading within 1 s/);
      // Give a stray timer the chance to go off: the test fails here if it ended the process.
      await new Promise((done) => setTimeout(done, 2_000));
      connection.close();
    } finally {
      await browser.close();
    }
  } finally {
    slow.closeAllConnections();
    slow.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('cleans up after itself when stopped part way', { skip: noBrowser || (process.platform === 'win32' && 'stop signals work differently on Windows'), timeout: 90_000 }, async () => {
  const dir = await site({ 'index.html': '<!doctype html><title>Wait</title><h1>Waiting</h1>' });
  try {
    const script = join(dir, 'slow.json');
    await writeFile(script, JSON.stringify({ url: './site', viewport: [800, 500], delay: 0, steps: [{ wait: 30_000 }] }));
    for (const [signal, code] of /** @type {const} */ ([['SIGINT', 130], ['SIGTERM', 143]])) {
      const temp = join(dir, `tmp-${signal}`);
      await mkdir(temp);
      const child = spawn(process.execPath, [BIN, 'record', script, '-o', join(dir, 'out.mp4')], { env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp, NO_COLOR: '1' } });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      const exited = new Promise((done) => child.once('exit', (exitCode, exitSignal) => done({ exitCode, exitSignal })));
      for (let i = 0; i < 200 && !output.includes('1/1'); i++) await new Promise((done) => setTimeout(done, 100));
      assert.match(output, /1\/1/, 'the recording started');
      await new Promise((done) => setTimeout(done, 500));
      child.kill(signal);
      const result = await Promise.race([exited, new Promise((done) => setTimeout(() => done('still running'), 15_000))]);
      assert.deepEqual(result, { exitCode: code, exitSignal: null }, `after ${signal}: ${output}`);
      const { stdout } = await promisify(execFile)('ps', ['-axo', 'command']);
      assert.ok(!stdout.includes(temp), `a browser is still running with its profile in ${temp}`);
      assert.deepEqual(await readdir(temp), [], `left behind after ${signal}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
