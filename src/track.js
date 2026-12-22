// @ts-check
import { createCamera } from './camera.js';

/**
 * @typedef {object} Track  what a web page needs to follow along with a video: saved next to it with --timeline
 * @property {1} version
 * @property {number} duration  seconds
 * @property {{ width: number, height: number }} viewport  the page's size in CSS pixels
 * @property {{ line: string, t0: number, t1: number }[]} steps  each step of the script, and when it ran
 * @property {{ rate: number, zoom: number[] }} camera  the camera's zoom, sampled `rate` times a second from 0
 */

/**
 * Describe a recording for a web page: when each step ran (to highlight the script as the video plays, or to
 * seek to a step) and how far the camera was zoomed in over time (to draw it). Times match the video's.
 * @param {import('./record.js').Timeline} timeline
 * @param {{ rate?: number }} [options]
 * @returns {Track}
 */
export function makeTrack(timeline, { rate = 30 } = {}) {
  const camera = createCamera(timeline);
  const count = Math.ceil(timeline.duration * rate) + 1;
  const zoom = Array.from({ length: count }, (_, i) => Math.round(camera(i / rate).zoom * 1000) / 1000);
  return {
    version: 1,
    duration: timeline.duration,
    viewport: { width: timeline.viewport.width, height: timeline.viewport.height },
    steps: (timeline.steps ?? []).map(({ line, t0, t1 }) => ({ line, t0, t1 })),
    camera: { rate, zoom },
  };
}
