// @ts-check
/**
 * Cursor movement: how long a move takes and where the cursor is along it. The recorder drives the real mouse
 * with this, and the compositor (in the browser) draws the cursor with the very same maths, so the cursor in the
 * video is exactly where the page saw the mouse. Plain functions, no Node or DOM, so both sides can load it.
 */

/** @typedef {[number, number]} Point */
/** @typedef {{ t0: number, t1: number, from: Point, to: Point, bend: number }} Move  times in seconds */

/**
 * Minimum-jerk easing: the speed profile of a hand reaching for something (eases in, peaks mid-way, eases out).
 * @param {number} t 0..1
 */
export const minimumJerk = (t) => t * t * t * (10 + t * (-15 + 6 * t));

/**
 * Seconds for a move of `distance` CSS pixels. Grows with the square root of the distance (as reaching does),
 * so short hops are quick and long sweeps are never sluggish.
 * @param {number} distance
 */
export function moveDuration(distance) {
  return Math.min(1.1, Math.max(0.35, 0.28 + Math.sqrt(distance) * 0.022));
}

/**
 * How far a move bows off the straight line, as a fraction of its length (the sign picks the side). Hands
 * sweep in shallow arcs; this varies it a little between moves, deterministically, so a script records the
 * same way every time.
 * @param {Point} from
 * @param {Point} to
 */
export function bendFor(from, to) {
  const side = to[0] >= from[0] ? -1 : 1; // moving right arcs over the top, moving left under
  const wobble = Math.abs(Math.sin(from[0] * 12.9898 + to[1] * 78.233)); // 0..1, repeatable
  return side * (0.05 + 0.06 * wobble);
}

/**
 * A point along a move: a quadratic Bézier whose control point sits off the midpoint, perpendicular to the line.
 * @param {Move} move
 * @param {number} u eased progress, 0..1
 * @returns {Point}
 */
export function pointOnMove({ from, to, bend }, u) {
  const [x0, y0] = from;
  const [x1, y1] = to;
  const cx = (x0 + x1) / 2 - (y1 - y0) * bend;
  const cy = (y0 + y1) / 2 + (x1 - x0) * bend;
  const a = (1 - u) * (1 - u);
  const b = 2 * (1 - u) * u;
  const c = u * u;
  return [a * x0 + b * cx + c * x1, a * y0 + b * cy + c * y1];
}

/**
 * Where the cursor is at time `t`, given where it started and the moves since (in time order).
 * @param {Move[]} moves
 * @param {Point} start
 * @param {number} t
 * @returns {Point}
 */
export function cursorAt(moves, start, t) {
  let at = start;
  for (const move of moves) {
    if (t < move.t0) break;
    if (t < move.t1) return pointOnMove(move, minimumJerk((t - move.t0) / (move.t1 - move.t0)));
    at = move.to;
  }
  return at;
}
