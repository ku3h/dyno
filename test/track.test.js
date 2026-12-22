// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ZOOM } from '../src/camera.js';
import { makeTrack } from '../src/track.js';

const timeline = /** @type {any} */ ({
  viewport: { width: 1280, height: 800, scale: 2 },
  duration: 5,
  cursor: { start: [600, 500], moves: [{ t0: 1.2, t1: 1.9, from: [600, 500], to: [900, 200], bend: 0 }] },
  events: [{ type: 'click', t: 2, x: 900, y: 200, rect: [860, 184, 80, 32], zoom: true, cursor: 'pointer' }],
  steps: [{ line: 'click text=Save', t0: 1.2, t1: 2.7 }],
});

test('says when each step ran, in the video’s own time', () => {
  const track = makeTrack(timeline);
  assert.equal(track.version, 1);
  assert.equal(track.duration, 5);
  assert.deepEqual(track.viewport, { width: 1280, height: 800 });
  assert.deepEqual(track.steps, [{ line: 'click text=Save', t0: 1.2, t1: 2.7 }]);
});

test('samples the camera’s zoom from the first frame to the last', () => {
  const { camera } = makeTrack(timeline, { rate: 10 });
  assert.equal(camera.rate, 10);
  assert.equal(camera.zoom.length, 51, 'one sample every tenth of a second, both ends included');
  assert.equal(camera.zoom[0], 1, 'starts wide');
  assert.ok(Math.max(...camera.zoom) > DEFAULT_ZOOM - 0.02, 'zooms in for the click');
  assert.ok(camera.zoom.every((z) => z >= 1));
  assert.ok(camera.zoom.at(-1) - 1 < 0.05, 'and is back out by the end');
});

test('copes with captures made before steps were timed', () => {
  const { steps, ...rest } = timeline;
  assert.deepEqual(makeTrack(rest).steps, []);
});
