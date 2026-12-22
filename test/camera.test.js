// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCamera, DEFAULT_ZOOM, fitZoom, planShots } from '../src/camera.js';

const viewport = { width: 1280, height: 800 };
/** @param {[number, number]} from @param {[number, number]} to */
const move = (t0, t1, from, to) => ({ t0, t1, from, to, bend: 0 });
/** @param {number} t @param {[number, number]} at */
const click = (t, at, zoom = /** @type {boolean | number} */ (true)) => ({ type: 'click', t, x: at[0], y: at[1], rect: [at[0] - 40, at[1] - 16, 80, 32], zoom, cursor: 'pointer' });

test('zooms as far as asked, unless the target would no longer fit', () => {
  assert.equal(fitZoom([0, 0, 80, 32], viewport, 1.7), 1.7);
  assert.equal(fitZoom([0, 0, 80, 32], viewport, 1), 1);
  assert.equal(fitZoom([0, 0, 1200, 700], viewport, 1.7), 1, 'a target nearly as big as the page gets no zoom');
  const medium = fitZoom([0, 0, 600, 300], viewport, 2.5);
  assert.ok(medium > 1.15 && medium < 2.5);
});

test('a click is framed from the moment the cursor sets off for it', () => {
  const plan = planShots({ viewport, events: [click(2, [900, 200])], cursor: { moves: [move(1.2, 1.9, [600, 500], [900, 200])] } });
  assert.deepEqual(plan.shots[0], { t: 0, zoom: 1, x: 640, y: 400 }, 'starts wide');
  assert.deepEqual(plan.shots[1], { t: 1.2, zoom: DEFAULT_ZOOM, x: 900, y: 200 });
  assert.equal(plan.shots[2].zoom, 1, 'then goes back to wide');
  assert.ok(plan.shots[2].t > 2.9, 'after a moment on the result');
});

test('nearby actions share one shot, panning instead of zooming out and back in', () => {
  const plan = planShots({
    viewport,
    events: [click(2, [300, 200]), click(3.2, [900, 260])],
    cursor: { moves: [move(1.3, 1.9, [600, 500], [300, 200]), move(2.6, 3.1, [300, 200], [900, 260])] },
  });
  assert.deepEqual(
    plan.shots.map((s) => s.zoom),
    [1, DEFAULT_ZOOM, DEFAULT_ZOOM, 1],
  );
});

test('scrolling is always seen wide, after the last action has had its moment', () => {
  /** @param {number} t0 when the scroll starts, a little after a click at 2 s */
  const planWith = (t0) =>
    planShots({
      viewport,
      events: [click(2, [300, 200]), { type: 'scroll', t0, t1: t0 + 0.9 }],
      cursor: { moves: [move(1.3, 1.9, [600, 500], [300, 200])] },
    });
  const close = (/** @type {number} */ a, /** @type {number} */ b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
  close(planWith(5).wide[0].start, 4.5); // plenty of time: pull back half a second before the page moves
  close(planWith(2.9).wide[0].start, 2.6); // soon after: hold the click for 0.6 s first
  close(planWith(2.3).wide[0].start, 2.2); // straight after: never still zoomed in once the page moves

  const plan = planWith(2.9);
  const zoomed = plan.shots.find((s) => s.zoom > 1);
  const back = plan.shots.find((s) => zoomed && s.t > zoomed.t && s.zoom === 1);
  assert.ok(back && back.t <= plan.wide[0].start + 1e-9, 'the close-up ends where the wide shot begins');
});

test('zoom: false keeps the camera still', () => {
  const plan = planShots({ viewport, events: [click(2, [300, 200], false)], cursor: { moves: [] } });
  assert.deepEqual(plan.shots, [{ t: 0, zoom: 1, x: 640, y: 400 }]);
});

test('the camera glides to each shot without jumps or overshoot', () => {
  const camera = createCamera({ viewport, events: [click(2, [900, 200])], cursor: { moves: [move(1.2, 1.9, [600, 500], [900, 200])] } });
  let last = camera(0);
  let peak = 1;
  for (let i = 1; i <= 6 * 60; i++) {
    const view = camera(i / 60);
    assert.ok(Math.abs(view.zoom - last.zoom) < 0.08, `no jump in zoom at ${(i / 60).toFixed(2)} s`);
    assert.ok(Math.hypot(view.x - last.x, view.y - last.y) < 40, 'no jump in position');
    assert.ok(view.zoom >= 1, 'never zooms out past the whole page');
    peak = Math.max(peak, view.zoom);
    last = view;
  }
  assert.ok(peak <= DEFAULT_ZOOM + 1e-6, 'no overshoot');
  assert.ok(peak > DEFAULT_ZOOM - 0.01, 'reaches the shot');
  assert.ok(Math.abs(last.zoom - 1) < 0.01, 'and settles back to wide');
});
