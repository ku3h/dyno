// @ts-check
import { sleep } from './page.js';
import { bendFor, minimumJerk, moveDuration, pointOnMove } from './path.js';

/** Wall-clock seconds: the clock Chrome stamps screencast frames with, so events and frames line up. */
export const now = () => Date.now() / 1000;

/**
 * @typedef {{ x: number, y: number, w: number, h: number, cursor: string }} Box  an element's box in CSS pixels
 * @typedef {[number, number, number, number]} Rect  x, y, width, height
 * @typedef {{ type: 'click' | 'hover', t: number, x: number, y: number, rect: Rect, zoom: import('./script.js').Zoom, cursor: string }
 *   | { type: 'type', t0: number, t1: number, rect: Rect | null, zoom: import('./script.js').Zoom }
 *   | { type: 'scroll', t0: number, t1: number }
 *   | { type: 'open', t: number }} TimelineEvent
 */

/**
 * Runs in the page: find an element by CSS selector, or by its text with "text=...", and return its box.
 * Text matching prefers an exact match, then something clickable, then the smallest element.
 * @param {string} selector
 * @returns {Box | { error: string } | null}
 */
function locate(selector) {
  /** @param {Element} el */
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.02;
  };
  /** @type {Element | null} */
  let found = null;
  if (selector.startsWith('text=')) {
    const want = selector.slice(5).trim().replace(/\s+/g, ' ').toLowerCase();
    const clickable = 'a, button, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], summary, label, input, select, textarea';
    let bestScore = Infinity;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = /** @type {HTMLElement} */ (node);
      const label = (el.getAttribute('aria-label') ?? '').trim().toLowerCase();
      const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? `${el.value} ${el.placeholder}` : '';
      // textContent is cheap, so use it to skip most elements; innerText (what's actually shown) only for the rest.
      if (!label.includes(want) && !(el.textContent ?? '').toLowerCase().includes(want) && !field.toLowerCase().includes(want)) continue;
      if (!visible(el)) continue;
      const text = (field || el.innerText || '').trim().replace(/\s+/g, ' ').toLowerCase();
      if (!text.includes(want) && !label.includes(want)) continue;
      const r = el.getBoundingClientRect();
      const exact = text === want || label === want ? 0 : 1;
      const interactive = el.matches(clickable) ? 0 : 1;
      const score = exact * 4e12 + interactive * 2e12 + r.width * r.height;
      if (score < bestScore) [found, bestScore] = [el, score];
    }
  } else {
    try {
      found = [...document.querySelectorAll(selector)].find(visible) ?? null;
    } catch {
      return { error: `"${selector}" isn't a valid CSS selector` };
    }
  }
  if (!found) return null;
  const r = found.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height, cursor: getComputedStyle(found).cursor };
}

/**
 * Runs in the page: jump an element into view (for pages that ignore the mouse wheel).
 * @param {string} selector
 */
function jumpTo(selector) {
  const el = selector.startsWith('text=') ? null : document.querySelector(selector);
  el?.scrollIntoView({ block: 'center', behavior: 'instant' });
}

/** @type {Record<string, { code: string, keyCode: number, key?: string, text?: string }>} */
const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Space: { code: 'Space', keyCode: 32, key: ' ', text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
};
/** @type {Record<string, number>} */
const MODIFIERS = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/**
 * Plays steps with real mouse and keyboard input, the way a person would: the cursor travels on curved paths,
 * clicks press and release, typing has a rhythm, scrolling uses the wheel (so smooth-scroll libraries behave).
 * It records every cursor move and action, for the compositor to draw the cursor and aim the camera.
 */
export class Driver {
  /**
   * @param {import('./page.js').Page} page
   * @param {{ width: number, height: number }} viewport
   */
  constructor(page, viewport) {
    this.page = page;
    this.viewport = viewport;
    /** Where the cursor rests when recording starts: lower right, out of the way. @type {[number, number]} */
    this.start = [Math.round(viewport.width * 0.66), Math.round(viewport.height * 0.72)];
    /** @type {[number, number]} */
    this.cursor = [...this.start];
    /** @type {import('./path.js').Move[]} */
    this.moves = [];
    /** @type {TimelineEvent[]} */
    this.events = [];
  }

  /** Put the real mouse where the drawn cursor starts. */
  async place() {
    await this.mouse('mouseMoved', this.cursor);
  }

  /**
   * @param {'mouseMoved' | 'mousePressed' | 'mouseReleased'} type
   * @param {[number, number]} at
   * @param {object} [extra]
   */
  mouse(type, [x, y], extra = {}) {
    return this.page.send('Input.dispatchMouseEvent', { type, x, y, pointerType: 'mouse', ...extra });
  }

  /**
   * Find an element, waiting for it to appear.
   * @param {string} selector
   * @param {{ timeout?: number }} [options]
   * @returns {Promise<Box>}
   */
  async find(selector, { timeout = 5_000 } = {}) {
    const start = Date.now();
    for (;;) {
      const box = await this.page.evaluate(locate, selector);
      if (box && 'error' in box) throw new Error(box.error);
      if (box) return box;
      if (Date.now() - start > timeout) throw new Error(`Couldn't find ${selector} on the page (waited ${Math.round(timeout / 1000)} s).`);
      await sleep(100);
    }
  }

  /**
   * Find an element and, if it's off screen, scroll it into view like a person would.
   * @param {string} selector
   */
  async reveal(selector) {
    let box = await this.find(selector);
    const { height } = this.viewport;
    if (box.y >= 64 && box.y + box.h <= height - 48) return box;
    await this.scrollBy(box.y + box.h / 2 - height * 0.45);
    box = await this.find(selector);
    if (box.y + box.h < 0 || box.y > height) {
      await this.page.evaluate(jumpTo, selector);
      await sleep(300);
      box = await this.find(selector);
    }
    return box;
  }

  /**
   * Glide the real mouse to a point along a curved, eased path.
   * @param {[number, number]} to
   */
  async moveTo(to) {
    const from = this.cursor;
    const distance = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (distance < 2) return;
    const seconds = moveDuration(distance);
    const t0 = now();
    const move = { t0, t1: t0 + seconds, from, to, bend: bendFor(from, to) };
    this.moves.push(move);
    for (;;) {
      const u = Math.min(1, (now() - t0) / seconds);
      const point = pointOnMove(move, minimumJerk(u));
      await this.mouse('mouseMoved', point);
      if (u >= 1) break;
      await sleep(6);
    }
    this.cursor = to;
  }

  /**
   * Move to an element's centre; returns the box and the point.
   * @param {string} selector
   */
  async approach(selector) {
    const box = await this.reveal(selector);
    const x = Math.round(Math.min(Math.max(box.x + box.w / 2, 2), this.viewport.width - 2));
    const y = Math.round(Math.min(Math.max(box.y + box.h / 2, 2), this.viewport.height - 2));
    await this.moveTo([x, y]);
    return { box, point: /** @type {[number, number]} */ ([x, y]) };
  }

  /** @param {Box} box @returns {Rect} */
  static rect(box) {
    return [box.x, box.y, box.w, box.h];
  }

  /**
   * @param {{ target: string, zoom: import('./script.js').Zoom, pause: number }} step
   * @param {boolean} [settle] wait the step's pause afterwards
   */
  async click({ target, zoom, pause }, settle = true) {
    const { box, point } = await this.approach(target);
    await sleep(80); // a beat before pressing, as people do
    const t = now();
    await this.mouse('mousePressed', point, { button: 'left', buttons: 1, clickCount: 1 });
    await sleep(70);
    await this.mouse('mouseReleased', point, { button: 'left', buttons: 0, clickCount: 1 });
    this.events.push({ type: 'click', t, x: point[0], y: point[1], rect: Driver.rect(box), zoom, cursor: box.cursor });
    if (settle) await sleep(pause);
  }

  /** @param {{ target: string, zoom: import('./script.js').Zoom, pause: number }} step */
  async hover({ target, zoom, pause }) {
    const { box, point } = await this.approach(target);
    this.events.push({ type: 'hover', t: now(), x: point[0], y: point[1], rect: Driver.rect(box), zoom, cursor: box.cursor });
    await sleep(pause);
  }

  /** @param {{ text: string, into: string | null, delay: number, zoom: import('./script.js').Zoom, pause: number }} step */
  async type({ text, into, delay, zoom, pause }) {
    if (into) await this.click({ target: into, zoom, pause: 0 }, false);
    await sleep(180);
    const rect = await this.page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    });
    const t0 = now();
    let i = 0;
    for (const char of text) {
      if (char === '\n') await this.press({ key: 'Enter', pause: 0 });
      else {
        await this.page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: char, text: char, unmodifiedText: char });
        await this.page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: char });
      }
      // A human rhythm: uneven gaps, a little longer after spaces and punctuation. Repeatable, not random.
      const jitter = 0.65 + 0.7 * Math.abs(Math.sin(++i * 2.39996));
      await sleep(delay * jitter + (char === ' ' ? 35 : 0) + (/[.,!?;:]/.test(char) ? 140 : 0));
    }
    this.events.push({ type: 'type', t0, t1: now(), rect: /** @type {Rect | null} */ (rect), zoom });
    await sleep(pause);
  }

  /** @param {{ key: string, pause: number }} step */
  async press({ key, pause }) {
    const parts = key.split('+');
    const name = parts.pop() ?? '';
    let modifiers = 0;
    for (const part of parts) {
      const bit = MODIFIERS[part.toLowerCase()];
      if (!bit) throw new Error(`Unknown modifier "${part}" in "${key}". Use Shift, Control, Alt or Meta.`);
      modifiers |= bit;
    }
    const known = KEYS[name];
    const single = name.length === 1 ? name : null;
    if (!known && !single) throw new Error(`Unknown key "${name}". Use a single character or one of: ${Object.keys(KEYS).join(', ')}.`);
    const code = known?.code ?? (single && /[a-z]/i.test(single) ? `Key${single.toUpperCase()}` : '');
    const keyCode = known?.keyCode ?? (single ? single.toUpperCase().charCodeAt(0) : 0);
    const keyName = known?.key ?? name;
    // Text is only typed for unmodified (or shifted) keys; shortcuts like Meta+K send no text.
    const text = modifiers & ~8 ? undefined : known?.text ?? single ?? undefined;
    const base = { key: keyName, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await this.page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, text, unmodifiedText: text });
    await sleep(60);
    await this.page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(pause);
  }

  /** @param {{ by: number | null, to: string | null, pause: number }} step */
  async scroll({ by, to, pause }) {
    if (by !== null) await this.scrollBy(by);
    else if (to === 'top') await this.scrollBy(-(await this.page.evaluate(() => window.scrollY)));
    else if (to === 'bottom') await this.scrollBy(await this.page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY));
    else if (to) {
      const box = await this.find(to);
      await this.scrollBy(box.y + box.h / 2 - this.viewport.height * 0.45);
    }
    await sleep(pause);
  }

  /**
   * Scroll with the mouse wheel, easing in and out, then wait until the page stops moving.
   * @param {number} delta CSS pixels, positive scrolls down
   */
  async scrollBy(delta) {
    const total = Math.abs(delta);
    if (total < 4) return;
    const seconds = Math.min(2.2, Math.max(0.55, total / 1100));
    const t0 = now();
    let sent = 0;
    for (;;) {
      const u = Math.min(1, (now() - t0) / seconds);
      const eased = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
      const step = eased * total - sent;
      if (step >= 1 || u >= 1) {
        await this.page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: this.cursor[0], y: this.cursor[1], deltaX: 0, deltaY: Math.sign(delta) * step, pointerType: 'mouse' });
        sent += step;
      }
      if (u >= 1) break;
      await sleep(16);
    }
    await this.settle();
    this.events.push({ type: 'scroll', t0, t1: now() });
  }

  /** Wait until the page's scroll position stops changing (smooth-scroll libraries keep gliding after the wheel stops). */
  async settle() {
    let last = NaN;
    let still = 0;
    const start = Date.now();
    while (Date.now() - start < 2_500) {
      const y = await this.page.evaluate(() => window.scrollY);
      still = Math.abs(y - last) < 0.5 ? still + 1 : 0;
      if (still >= 4) return;
      last = y;
      await sleep(50);
    }
  }

  /**
   * Play one step.
   * @param {import('./script.js').Step} step
   * @param {{ open: (url: string) => Promise<void> }} hooks
   */
  async run(step, hooks) {
    switch (step.kind) {
      case 'click':
        return this.click(step);
      case 'hover':
        return this.hover(step);
      case 'type':
        return this.type(step);
      case 'press':
        return this.press(step);
      case 'scroll':
        return this.scroll(step);
      case 'move':
        await this.moveTo(step.to);
        return sleep(step.pause);
      case 'wait':
        return sleep(step.ms);
      case 'waitFor':
        await this.find(step.target, { timeout: step.timeout });
        return;
      case 'open':
        this.events.push({ type: 'open', t: now() });
        return hooks.open(step.url);
    }
  }
}
