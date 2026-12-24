// @ts-check
// What a script from someone else, a page, or another program on the same machine could try against Dyno, and
// the ways a recording can go wrong part way. The tests that need a browser are skipped without one (and with
// DYNO_SKIP_E2E=1), like the end-to-end test.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseScript, ScriptError } from '../src/script.js';
import { startServer } from '../src/server.js';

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
