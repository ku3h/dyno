// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bitrateFor, unpack, videoSize } from '../src/render.js';

test('makes 1080p videos, or the page’s own shape when there is no window', () => {
  assert.deepEqual(videoSize({ width: 1440, height: 900 }, 'browser'), { width: 1920, height: 1080 });
  assert.deepEqual(videoSize({ width: 1280, height: 800 }, 'none'), { width: 1920, height: 1200 });
  const odd = videoSize({ width: 1366, height: 768 }, 'none');
  assert.equal(odd.height % 2, 0, 'H.264 needs even sizes');
});

test('spends about 12 Mbit/s on 1080p at 60 fps', () => {
  const rate = bitrateFor({ width: 1920, height: 1080 }, 60);
  assert.ok(rate > 11e6 && rate < 13e6);
  assert.equal(bitrateFor({ width: 1920, height: 1080 }, 30), Math.round(rate / 2));
});

test('reads back the package the compositor sends', () => {
  const avcC = Buffer.from([1, 2, 3]);
  const samples = [Buffer.from([10, 11]), Buffer.from([12]), Buffer.from([13, 14, 15])];
  const meta = Buffer.from(JSON.stringify({ codec: 'avc1.64002a', colour: null, sizes: samples.map((s) => s.length), keys: [0, 2] }));
  const head = Buffer.alloc(12);
  head.writeUInt32BE(0x44594e4f, 0);
  head.writeUInt32BE(meta.length, 4);
  head.writeUInt32BE(avcC.length, 8);
  const unpacked = unpack(Buffer.concat([head, meta, avcC, ...samples]));
  assert.equal(unpacked.meta.codec, 'avc1.64002a');
  assert.deepEqual([...unpacked.avcC], [1, 2, 3]);
  assert.deepEqual(
    unpacked.samples.map((s) => [[...s.data], s.key]),
    [
      [[10, 11], true],
      [[12], false],
      [[13, 14, 15], true],
    ],
  );
  assert.throws(() => unpack(Buffer.from('not a package')), /unexpected/);
});
