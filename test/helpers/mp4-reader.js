// @ts-check
// A small MP4 reader for the tests: walks the boxes so a test can check what the writer produced.
import assert from 'node:assert/strict';

/** Boxes that hold other boxes (and nothing else). */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'dinf', 'stbl']);

/**
 * @typedef {{ type: string, start: number, size: number, body: Buffer, children?: Box[] }} Box
 * @param {Buffer} buf @param {number} [start] @param {number} [end]
 * @returns {Box[]}
 */
export function boxes(buf, start = 0, end = buf.length) {
  /** @type {Box[]} */
  const out = [];
  for (let at = start; at < end; ) {
    const size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    assert.ok(size >= 8 && at + size <= end, `the ${type} box fits inside its parent`);
    /** @type {Box} */
    const box = { type, start: at, size, body: buf.subarray(at + 8, at + size) };
    if (CONTAINERS.has(type)) box.children = boxes(buf, at + 8, at + size);
    out.push(box);
    at += size;
  }
  return out;
}

/**
 * @param {Box[]} tree @param {string} path e.g. "moov/trak/mdia/mdhd"
 * @returns {Box}
 */
export function find(tree, path) {
  let list = tree;
  /** @type {Box | undefined} */
  let box;
  for (const type of path.split('/')) {
    box = list.find((b) => b.type === type);
    assert.ok(box, `the file has ${path}`);
    list = box.children ?? [];
  }
  return /** @type {Box} */ (box);
}
