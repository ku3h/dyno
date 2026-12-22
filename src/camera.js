// @ts-check
/**
 * The camera: when to zoom in, on what, and how it gets there. Plain functions with no Node or DOM, so the
 * compositor can run them in the browser.
 *
 * Each click, hover or burst of typing becomes a "focus moment" that starts as the cursor sets off towards its
 * target, so the camera arrives with it. Moments close together become one shot that pans from target to target
 * instead of bouncing out and back in. Scrolling and page loads always go wide, because the page is moving under
 * the camera. Critically damped springs follow the plan, so every move eases in and settles without overshoot.
 */

export const DEFAULT_ZOOM = 1.7;
/** Moments this close (in seconds) share one zoomed-in shot. */
const GAP = 1.6;
/** The least time (in seconds) an action stays in close-up before a scroll pulls the camera back. */
const HOLD = 0.6;

/**
 * @typedef {false | true | number} Zoom
 * @typedef {{ t: number, zoom: number, x: number, y: number }} Shot  from time t, aim at page point (x, y) at this zoom
 * @typedef {{ start: number, end: number }} Span
 * @typedef {{ start: number, end: number, zoom: number, x: number, y: number }} Moment
 * @typedef {{ zoom: number, x: number, y: number }} View
 */

/** @param {Zoom} zoom */
const amount = (zoom) => (zoom === false ? 1 : zoom === true ? DEFAULT_ZOOM : zoom);

/**
 * How far to zoom on a target: as far as asked, but never so far that the target (plus some room around it)
 * leaves the frame. Barely-zoomed shots are dropped; they read as a wobble, not a zoom.
 * @param {[number, number, number, number] | null} rect
 * @param {{ width: number, height: number }} viewport
 * @param {number} wanted
 */
export function fitZoom(rect, viewport, wanted) {
  if (wanted <= 1) return 1;
  const fit = rect ? Math.min(viewport.width / (rect[2] + 240), viewport.height / (rect[3] + 180)) : wanted;
  const zoom = Math.min(wanted, fit);
  return zoom < 1.15 ? 1 : zoom;
}

/**
 * Turn a timeline's actions into the camera's plan.
 * @param {{ viewport: { width: number, height: number }, events: any[], cursor: { moves: { t0: number, t1: number }[] } }} timeline
 * @returns {{ shots: Shot[], wide: Span[] }}
 */
export function planShots({ viewport, events, cursor }) {
  const centre = { x: viewport.width / 2, y: viewport.height / 2 };
  /** @type {Moment[]} */
  let moments = [];
  /** @type {Span[]} */
  const wide = [];

  for (const e of events) {
    if (e.type === 'click' || e.type === 'hover') {
      const zoom = fitZoom(e.rect, viewport, amount(e.zoom));
      if (zoom <= 1) continue;
      // Start when the cursor sets off for this target (its last move before the action), so the camera travels with it.
      const move = [...cursor.moves].reverse().find((m) => m.t1 <= e.t + 0.05 && m.t1 >= e.t - 1);
      const start = move ? Math.max(move.t0, e.t - 1) : e.t - 0.45;
      moments.push({ start, end: e.t + (e.type === 'hover' ? 1 : 1.3), zoom, x: e.x, y: e.y });
    } else if (e.type === 'type') {
      const zoom = fitZoom(e.rect, viewport, amount(e.zoom));
      if (zoom <= 1) continue;
      const [x, y, w, h] = e.rect ?? [centre.x, centre.y, 0, 0];
      moments.push({ start: e.t0 - 0.3, end: e.t1 + 1.1, zoom, x: x + w / 2, y: y + h / 2 });
    } else if (e.type === 'scroll') {
      // Pull back a beat before the page moves, so the scroll is seen from the wide shot, but only once the
      // last action has had a moment on screen.
      const before = events.filter((a) => (a.t ?? a.t1) < e.t0).map((a) => (a.type === 'scroll' ? a.t1 : a.t ?? a.t1));
      const last = before.length ? Math.max(...before) : -Infinity;
      wide.push({ start: Math.min(e.t0 - 0.1, Math.max(e.t0 - 0.5, last + HOLD)), end: e.t1 + 0.1 });
    } else if (e.type === 'open') {
      wide.push({ start: e.t - 0.1, end: e.t + 0.9 });
    }
  }

  // No moment overlaps a wide span: one that starts during it waits for it to end, one that runs into it stops there.
  for (const m of moments) {
    for (const w of wide) {
      if (m.start >= w.start && m.start < w.end) m.start = w.end;
      if (m.start < w.start && m.end > w.start) m.end = w.start;
    }
  }
  moments = moments.filter((m) => m.end - m.start > 0.25).sort((a, b) => a.start - b.start);

  // Group moments into shots: close together and with no scroll or page load in between.
  /** @type {{ items: Moment[], end: number }[]} */
  const groups = [];
  for (const m of moments) {
    const last = groups.at(-1);
    const interrupted = last && wide.some((w) => w.start >= last.end - 1e-6 && w.start <= m.start);
    if (last && m.start - last.end <= GAP && !interrupted) {
      last.items.push(m);
      last.end = Math.max(last.end, m.end);
    } else {
      groups.push({ items: [m], end: m.end });
    }
  }

  /** @type {Shot[]} */
  const shots = [{ t: 0, zoom: 1, ...centre }];
  for (const group of groups) {
    for (const m of group.items) shots.push({ t: m.start, zoom: m.zoom, x: m.x, y: m.y });
    shots.push({ t: group.end, zoom: 1, ...centre });
  }
  shots.sort((a, b) => a.t - b.t);
  return { shots, wide };
}

/**
 * Where the camera wants to be at time t (before smoothing).
 * @param {{ shots: Shot[], wide: Span[] }} plan
 * @param {{ x: number, y: number }} centre
 * @param {number} t
 * @returns {View}
 */
export function targetAt({ shots, wide }, centre, t) {
  if (wide.some((w) => t >= w.start && t < w.end)) return { zoom: 1, ...centre };
  let current = shots[0];
  for (const shot of shots) {
    if (shot.t > t) break;
    current = shot;
  }
  return { zoom: current.zoom, x: current.x, y: current.y };
}

/**
 * A camera that follows the plan with critically damped springs. Call it with increasing times (it integrates
 * as it goes); it returns the zoom and the page point at the centre of the view.
 * @param {{ viewport: { width: number, height: number }, events: any[], cursor: { moves: { t0: number, t1: number }[] } }} timeline
 * @param {{ zoomIn?: number, zoomOut?: number, pan?: number }} [stiffness] spring rates in rad/s (higher is snappier)
 * @returns {(t: number) => View}
 */
export function createCamera(timeline, { zoomIn = 6.5, zoomOut = 4.2, pan = 6 } = {}) {
  const plan = planShots(timeline);
  const centre = { x: timeline.viewport.width / 2, y: timeline.viewport.height / 2 };
  const s = { t: 0, zoom: 1, x: centre.x, y: centre.y, vz: 0, vx: 0, vy: 0 };
  const STEP = 1 / 240;
  return (t) => {
    while (s.t < t - 1e-9) {
      const h = Math.min(STEP, t - s.t);
      const goal = targetAt(plan, centre, s.t);
      // Zoom in briskly, ease back out more gently.
      const w = goal.zoom >= s.zoom ? zoomIn : zoomOut;
      s.vz += (w * w * (goal.zoom - s.zoom) - 2 * w * s.vz) * h;
      s.zoom += s.vz * h;
      s.vx += (pan * pan * (goal.x - s.x) - 2 * pan * s.vx) * h;
      s.x += s.vx * h;
      s.vy += (pan * pan * (goal.y - s.y) - 2 * pan * s.vy) * h;
      s.y += s.vy * h;
      s.t += h;
    }
    return { zoom: Math.max(1, s.zoom), x: s.x, y: s.y };
  };
}
