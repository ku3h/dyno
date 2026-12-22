// @ts-check
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadScript, parseScript, ScriptError } from '../src/script.js';

const examples = resolve(import.meta.dirname, '../examples');
const here = join(examples, 'test.json');
const remote = (/** @type {object} */ extra = {}) => ({ url: 'https://example.com/app', steps: [{ click: 'text=Sign in' }], ...extra });

test('fills in sensible defaults', async () => {
  const script = await parseScript(remote(), here);
  assert.equal(script.url, 'https://example.com/app');
  assert.equal(script.root, null);
  assert.equal(script.address, 'example.com');
  assert.deepEqual(script.viewport, { width: 1440, height: 900 });
  assert.equal(script.theme, 'light');
  assert.equal(script.fps, 60);
  assert.equal(script.frame, 'browser');
  assert.equal(script.zoom, true);
  assert.equal(script.output, null);
  assert.equal(script.name, 'test');
  assert.deepEqual(script.steps[0], { kind: 'click', target: 'text=Sign in', zoom: true, pause: 600, line: 'click text=Sign in' });
});

test('serves a local folder or file from its own origin', async () => {
  const folder = await parseScript({ url: './demo', steps: [{ wait: 100 }] }, here);
  assert.equal(folder.root, join(examples, 'demo'));
  assert.equal(folder.url, '/');
  assert.equal(folder.address, 'localhost');
  const file = await parseScript({ url: 'demo/index.html', address: 'service.log', steps: [{ wait: 100 }] }, here);
  assert.equal(file.root, join(examples, 'demo'));
  assert.equal(file.url, '/index.html');
  assert.equal(file.address, 'service.log');
  await assert.rejects(parseScript({ url: './nowhere', steps: [{ wait: 1 }] }, here), /doesn't exist/);
});

test('reads each kind of step', async () => {
  const script = await parseScript(
    remote({
      zoom: 1.4,
      output: 'out/demo.mp4',
      viewport: { width: 1280, height: 800 },
      steps: [
        { type: 'hello', into: '#name' },
        { press: 'Meta+K' },
        { scroll: 600 },
        { scroll: 'text=Pricing' },
        { wait: 'text=Done', timeout: 5000 },
        { wait: 250 },
        { hover: '.card', zoom: false },
        { open: '/settings' },
        { move: [10, 20], pause: 0 },
      ],
    }),
    here,
  );
  assert.equal(script.output, join(examples, 'out/demo.mp4'));
  assert.deepEqual(script.viewport, { width: 1280, height: 800 });
  assert.deepEqual(
    script.steps.map((s) => s.kind),
    ['type', 'press', 'scroll', 'scroll', 'waitFor', 'wait', 'hover', 'open', 'move'],
  );
  const [type, , by, to, waitFor, , hover, , moveTo] = /** @type {any[]} */ (script.steps);
  assert.deepEqual([type.into, type.delay, type.zoom], ['#name', 65, 1.4], 'steps take the script zoom unless they set their own');
  assert.deepEqual([by.by, to.to], [600, 'text=Pricing']);
  assert.equal(waitFor.timeout, 5000);
  assert.equal(hover.zoom, false);
  assert.deepEqual([moveTo.to, moveTo.pause], [[10, 20], 0]);
});

test('explains mistakes, and suggests the likely fix for a typo', async () => {
  const fails = (/** @type {any} */ raw, /** @type {RegExp} */ message) => assert.rejects(parseScript(raw, here), (error) => error instanceof ScriptError && message.test(error.message));
  await fails([], /JSON object/);
  await fails({ steps: [{ wait: 1 }] }, /needs a "url"/);
  await fails(remote({ viewpor: [800, 600] }), /did you mean "viewport"/);
  await fails(remote({ steps: [{ clik: 'text=Go' }] }), /Step 1 has no action \(did you mean "click"\?\)/);
  await fails(remote({ steps: [{ click: 'a', hover: 'b' }] }), /one action per step/);
  await fails(remote({ steps: [{ press: 'Enter', zoom: 2 }] }), /"press" doesn't take "zoom"/);
  await fails(remote({ steps: [{ click: '' }] }), /needs an element/);
  await fails(remote({ zoom: 5 }), /1 to 3/);
  await fails(remote({ viewport: [100, 100] }), /"viewport"/);
  await fails(remote({ theme: 'sepia' }), /"theme"/);
  await fails(remote({ fps: 24 }), /"fps" is 30 or 60/);
  await fails(remote({ steps: [] }), /"steps" is a list/);
  await fails(remote({ steps: [{ move: [1] }] }), /"move" is \[x, y\]/);
});

test('reports unreadable or broken script files plainly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dyno-test-'));
  try {
    await assert.rejects(loadScript(join(dir, 'missing.json')), /Can't read/);
    await writeFile(join(dir, 'broken.json'), '{ "url": ');
    await assert.rejects(loadScript(join(dir, 'broken.json')), /isn't valid JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
