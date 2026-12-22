// @ts-check
// The whole pipeline on the example app: real browser, real input, a finished MP4. Skipped when no Chrome-family
// browser is installed, or with DYNO_SKIP_E2E=1.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { findChrome } from '../src/chrome.js';
import { record } from '../src/record.js';
import { render } from '../src/render.js';
import { parseScript } from '../src/script.js';
import { boxes, find } from './helpers/mp4-reader.js';

/** @type {string | false} a reason to skip, or false to run */
let skip = process.env.DYNO_SKIP_E2E ? 'DYNO_SKIP_E2E is set' : false;
try {
  if (!skip) findChrome();
} catch {
  skip = 'no Chrome, Chromium, Edge or Brave found';
}

test('records the example app and writes a playable MP4', { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dyno-e2e-'));
  try {
    const script = await parseScript(
      {
        url: './demo',
        viewport: [800, 500],
        delay: 0,
        steps: [{ click: 'text=Add service', pause: 200 }, { type: 'Wipers', into: '#task', pause: 200 }],
      },
      resolve(import.meta.dirname, '../examples/e2e.json'),
    );
    const timeline = await record(script, { theme: 'dark', dir, chrome: undefined, onStep: () => undefined });
    assert.ok(timeline.frames.length > 10, 'captured frames');
    assert.deepEqual(
      timeline.events.map((/** @type {any} */ e) => e.type),
      ['click', 'click', 'type'],
      'typing into a field clicks it first',
    );
    assert.deepEqual(timeline.viewport, { width: 800, height: 500, scale: 2 });
    assert.deepEqual(
      timeline.steps.map((s) => s.line),
      ['click text=Add service', 'type "Wipers" into #task'],
    );
    for (const s of timeline.steps) assert.ok(s.t0 < s.t1 && s.t1 <= timeline.duration, 'each step has its own time span');

    const output = join(dir, 'e2e.mp4');
    const video = await render({ dir, timeline, output, fps: 30, frame: 'browser' });
    assert.equal(video.frames, Math.ceil(timeline.duration * 30));
    const file = await readFile(output);
    const tree = boxes(file);
    assert.deepEqual(
      tree.map((b) => b.type),
      ['ftyp', 'moov', 'mdat'],
    );
    const stsz = find(tree, 'moov/trak/mdia/minf/stbl/stsz').body;
    assert.equal(stsz.readUInt32BE(8), video.frames, 'one sample per frame');
    const stss = find(tree, 'moov/trak/mdia/minf/stbl/stss').body;
    assert.equal(stss.readUInt32BE(8), 1, 'starts on a key frame');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
