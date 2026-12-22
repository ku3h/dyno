// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeMp4 } from '../src/mp4.js';
import { boxes, find } from './helpers/mp4-reader.js';

const avcC = new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x2a, 0x01, 0x00, 0x02, 0x68, 0xee]);
const samples = [
  { data: new Uint8Array([1, 2, 3, 4, 5]), key: true },
  { data: new Uint8Array([6, 7, 8]), key: false },
  { data: new Uint8Array([9, 10]), key: false },
  { data: new Uint8Array([11, 12, 13, 14]), key: true },
  { data: new Uint8Array([15]), key: false },
];
const make = (/** @type {object} */ extra = {}) => Buffer.concat(writeMp4({ width: 1920, height: 1080, fps: 60, avcC, samples, ...extra }));

test('lays out ftyp, moov, then mdat, so playback can start before the download ends', () => {
  const tree = boxes(make());
  assert.deepEqual(
    tree.map((b) => b.type),
    ['ftyp', 'moov', 'mdat'],
  );
  assert.equal(find(tree, 'ftyp').body.toString('latin1', 0, 4), 'isom');
});

test('points the chunk offset at the first sample, with every sample after it in order', () => {
  const file = make();
  const tree = boxes(file);
  const stco = find(tree, 'moov/trak/mdia/minf/stbl/stco').body;
  assert.equal(stco.readUInt32BE(4), 1, 'one chunk');
  const offset = stco.readUInt32BE(8);
  const mdat = find(tree, 'mdat');
  assert.equal(offset, mdat.start + 8);
  const expected = Buffer.concat(samples.map((s) => s.data));
  assert.deepEqual(file.subarray(offset, offset + expected.length), expected);
  assert.equal(mdat.size, expected.length + 8);
});

test('indexes every sample size and marks the key frames', () => {
  const tree = boxes(make());
  const stsz = find(tree, 'moov/trak/mdia/minf/stbl/stsz').body;
  assert.equal(stsz.readUInt32BE(4), 0, 'sizes vary');
  assert.equal(stsz.readUInt32BE(8), samples.length);
  assert.deepEqual(
    samples.map((_, i) => stsz.readUInt32BE(12 + i * 4)),
    samples.map((s) => s.data.length),
  );
  const stss = find(tree, 'moov/trak/mdia/minf/stbl/stss').body;
  assert.equal(stss.readUInt32BE(4), 2);
  assert.deepEqual([stss.readUInt32BE(8), stss.readUInt32BE(12)], [1, 4], 'key frames are numbered from 1');
  const stsc = find(tree, 'moov/trak/mdia/minf/stbl/stsc').body;
  assert.deepEqual([stsc.readUInt32BE(4), stsc.readUInt32BE(8), stsc.readUInt32BE(12)], [1, 1, samples.length], 'all samples in chunk 1');
});

test('gives every frame the same length and the movie the right duration', () => {
  const tree = boxes(make({ fps: 30 }));
  const mdhd = find(tree, 'moov/trak/mdia/mdhd').body;
  assert.equal(mdhd.readUInt32BE(12), 30_000, 'timescale');
  assert.equal(mdhd.readUInt32BE(16), samples.length * 1000, 'media duration in ticks');
  const stts = find(tree, 'moov/trak/mdia/minf/stbl/stts').body;
  assert.deepEqual([stts.readUInt32BE(4), stts.readUInt32BE(8), stts.readUInt32BE(12)], [1, samples.length, 1000]);
  const mvhd = find(tree, 'moov/mvhd').body;
  assert.equal(mvhd.readUInt32BE(12), 1000, 'movie timescale');
  assert.equal(mvhd.readUInt32BE(16), Math.round((samples.length * 1000) / 30), 'movie duration in ms');
  const tkhd = find(tree, 'moov/trak/tkhd').body;
  assert.equal(tkhd.readUInt32BE(76), 1920 * 65536, 'track width, 16.16 fixed point');
  assert.equal(tkhd.readUInt32BE(80), 1080 * 65536, 'track height');
});

test('describes the picture: size, decoder configuration and colour', () => {
  const tree = boxes(make());
  assert.equal(find(tree, 'moov/trak/mdia/hdlr').body.toString('latin1', 8, 12), 'vide');
  const stsd = find(tree, 'moov/trak/mdia/minf/stbl/stsd').body;
  assert.equal(stsd.readUInt32BE(4), 1, 'one sample description');
  const [avc1] = boxes(stsd, 8);
  assert.equal(avc1.type, 'avc1');
  assert.deepEqual([avc1.body.readUInt16BE(24), avc1.body.readUInt16BE(26)], [1920, 1080]);
  const inside = boxes(avc1.body, 78);
  assert.deepEqual(
    inside.map((b) => b.type),
    ['avcC', 'colr', 'pasp'],
  );
  assert.deepEqual(new Uint8Array(inside[0].body), avcC, 'the encoder description is stored as is');
  const colr = inside[1].body;
  assert.equal(colr.toString('latin1', 0, 4), 'nclx');
  assert.deepEqual([colr.readUInt16BE(4), colr.readUInt16BE(6), colr.readUInt16BE(8), colr[10]], [1, 1, 1, 0], 'BT.709, limited range by default');
});

test('stores the colour space the encoder reported', () => {
  const tree = boxes(make({ colour: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'rgb', fullRange: true } }));
  const stsd = find(tree, 'moov/trak/mdia/minf/stbl/stsd').body;
  const [avc1] = boxes(stsd, 8);
  const colr = boxes(avc1.body, 78)[1].body;
  assert.deepEqual([colr.readUInt16BE(4), colr.readUInt16BE(6), colr.readUInt16BE(8), colr[10]], [1, 13, 0, 0x80]);
});

test('refuses a video with no frames, or one that does not start on a key frame', () => {
  assert.throws(() => writeMp4({ width: 64, height: 64, fps: 30, avcC, samples: [] }), /No video samples/);
  assert.throws(() => writeMp4({ width: 64, height: 64, fps: 30, avcC, samples: [{ data: new Uint8Array([1]), key: false }] }), /key frame/);
});
