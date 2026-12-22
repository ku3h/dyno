// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bendFor, cursorAt, minimumJerk, moveDuration, pointOnMove } from '../src/path.js';

const close = (/** @type {number} */ a, /** @type {number} */ b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('minimum-jerk easing starts still, ends still and passes the middle at half time', () => {
  close(minimumJerk(0), 0);
  close(minimumJerk(1), 1);
  close(minimumJerk(0.5), 0.5);
  let last = 0;
  for (let i = 1; i <= 100; i++) {
    const v = minimumJerk(i / 100);
    assert.ok(v >= last, 'never goes backwards');
    last = v;
  }
  assert.ok(minimumJerk(0.01) < 0.0001 && 1 - minimumJerk(0.99) < 0.0001, 'gentle at both ends');
});

test('moves take longer with distance, within sensible limits', () => {
  assert.equal(moveDuration(0), 0.35);
  assert.equal(moveDuration(100_000), 1.1);
  assert.ok(moveDuration(400) > moveDuration(100));
});

test('moves bow a little to one side, the same way every time', () => {
  const right = bendFor([100, 100], [600, 300]);
  const left = bendFor([600, 300], [100, 100]);
  assert.equal(right, bendFor([100, 100], [600, 300]), 'repeatable');
  assert.ok(right < 0 && left > 0, 'the side depends on the direction');
  for (const b of [right, left]) assert.ok(Math.abs(b) >= 0.05 && Math.abs(b) <= 0.11);
});

test('a move starts and ends exactly on its points', () => {
  const move = { t0: 0, t1: 1, from: /** @type {[number, number]} */ ([10, 20]), to: /** @type {[number, number]} */ ([300, 200]), bend: 0.08 };
  assert.deepEqual(pointOnMove(move, 0), [10, 20]);
  const [x, y] = pointOnMove(move, 1);
  close(x, 300);
  close(y, 200);
  const [mx, my] = pointOnMove({ ...move, bend: 0 }, 0.5);
  close(mx, 155);
  close(my, 110);
});

test('the cursor rests between moves and travels during them', () => {
  /** @type {[number, number]} */
  const start = [0, 0];
  const moves = [
    { t0: 1, t1: 2, from: start, to: /** @type {[number, number]} */ ([100, 0]), bend: 0 },
    { t0: 3, t1: 4, from: /** @type {[number, number]} */ ([100, 0]), to: /** @type {[number, number]} */ ([100, 100]), bend: 0 },
  ];
  assert.deepEqual(cursorAt(moves, start, 0.5), start, 'before the first move');
  const [x] = cursorAt(moves, start, 1.5);
  close(x, 50);
  assert.deepEqual(cursorAt(moves, start, 2.5), [100, 0], 'between moves');
  assert.deepEqual(cursorAt(moves, start, 9), [100, 100], 'after the last move');
});
