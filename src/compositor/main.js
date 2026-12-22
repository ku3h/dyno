// @ts-check
/**
 * The compositor runs in a headless Chrome page. For every frame of the video it draws the backdrop, the window,
 * the captured page, the cursor and click ripples, aims the camera, and hands the picture to the browser's own
 * H.264 encoder (WebCodecs). Node collects the encoded samples and writes the MP4 (src/mp4.js).
 */
import { createCamera } from '/lib/camera.js';
import { cursorAt } from '/lib/path.js';

/**
 * @param {string} path
 * @param {BodyInit} body
 */
const post = (path, body) => fetch(path, { method: 'POST', body });

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} Box
 * @typedef {{ scale: number, win: Box, content: Box, bar: number, radius: number }} Layout
 */

/** @param {any} job */
async function render({ timeline, output }) {
  const { width: W, height: H, fps, bitrate, frame, posterAt, cursorSize } = output;
  const look = palette(timeline.theme === 'dark');
  const L = layout(W, H, timeline.viewport, frame);
  const canvas = new OffscreenCanvas(W, H);
  const g = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
  const backdrop = frame === 'none' ? null : makeBackdrop(W, H, look);
  const camera = createCamera(timeline);
  const clicks = timeline.events.filter((/** @type {any} */ e) => e.type === 'click');
  const frames = timeline.frames;
  const total = Math.max(1, Math.ceil(timeline.duration * fps));

  // Encoder. Chunks come back in order (no B-frames), each already in the length-prefixed form MP4 stores.
  const codec = codecFor(W, H, fps);
  /** @type {{ data: Uint8Array, key: boolean }[]} */
  const chunks = [];
  /** @type {Uint8Array | null} */
  let description = null;
  /** @type {any} */
  let colour = null;
  /** @type {Error | null} */
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const config = meta?.decoderConfig;
      if (config?.description) {
        const d = config.description;
        description = new Uint8Array(d instanceof ArrayBuffer ? d.slice(0) : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
      }
      if (config?.colorSpace) colour = config.colorSpace;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, key: chunk.type === 'key' });
    },
    error: (error) => {
      failure = error;
    },
  });
  encoder.configure({ codec, width: W, height: H, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' });

  // Captured frames, decoded a few ahead of where we are and released once passed.
  /** @type {Map<number, Promise<ImageBitmap>>} */
  const images = new Map();
  /** @param {number} i */
  const load = (i) => {
    let image = images.get(i);
    if (!image) {
      image = fetch(`/frames/${frames[i].file}`)
        .then((r) => r.blob())
        .then((blob) => createImageBitmap(blob));
      images.set(i, image);
    }
    return image;
  };

  const posterFrame = posterAt == null ? -1 : Math.min(total - 1, Math.round(posterAt * fps));
  let source = 0;
  for (let i = 0; i < total; i++) {
    const t = i / fps;
    while (source + 1 < frames.length && frames[source + 1].t <= t) source++;
    for (const [k, image] of images) {
      if (k < source) {
        image.then((b) => b.close());
        images.delete(k);
      }
    }
    for (let k = source; k < Math.min(frames.length, source + 4); k++) load(k);
    const image = await load(source);

    // Backdrop stays put; everything else moves with the camera.
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (backdrop) g.drawImage(backdrop, 0, 0);
    else {
      g.fillStyle = look.bar;
      g.fillRect(0, 0, W, H);
    }
    aim(g, camera(t), L, W, H);
    drawWindow(g, L, image, look, frame, timeline.address);
    const [cx, cy] = cursorAt(timeline.cursor.moves, timeline.cursor.start, t);
    const px = L.content.x + cx * L.scale;
    const py = L.content.y + cy * L.scale;
    drawRipples(g, clicks, t, L, look);
    drawCursor(g, px, py, L.scale * cursorSize * pressAt(clicks, t));

    const picture = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(picture, { keyFrame: i % (fps * 2) === 0 });
    picture.close();
    if (failure) throw failure;
    while (encoder.encodeQueueSize > 4) await new Promise((resolve) => encoder.addEventListener('dequeue', resolve, { once: true }));

    if (i === posterFrame) await post('/poster', await canvas.convertToBlob({ type: 'image/png' }));
    if (i % 15 === 0 || i === total - 1) post('/progress', JSON.stringify({ done: i + 1, total }));
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  if (!description) throw new Error('The encoder gave no decoder configuration.');

  // One package for Node: magic, sizes, a JSON header, the decoder configuration, then every sample in order.
  const meta = new TextEncoder().encode(JSON.stringify({ codec, colour, sizes: chunks.map((c) => c.data.byteLength), keys: chunks.flatMap((c, i) => (c.key ? [i] : [])) }));
  const head = new DataView(new ArrayBuffer(12));
  head.setUint32(0, 0x44594e4f); // "DYNO"
  head.setUint32(4, meta.byteLength);
  head.setUint32(8, /** @type {Uint8Array} */ (description).byteLength);
  await post('/done', new Blob([head.buffer, meta, /** @type {Uint8Array} */ (description), ...chunks.map((c) => c.data)]));
}

/**
 * H.264 High profile at the lowest level that fits the size and frame rate, so players don't balk.
 * @param {number} W @param {number} H @param {number} fps
 */
function codecFor(W, H, fps) {
  const blocks = Math.ceil(W / 16) * Math.ceil(H / 16);
  const levels = [
    [0x28, 8192, 245760], // 4.0
    [0x2a, 8704, 522240], // 4.2
    [0x32, 22080, 589824], // 5.0
    [0x33, 36864, 983040], // 5.1
    [0x34, 36864, 2073600], // 5.2
  ];
  const level = levels.find(([, frame, rate]) => blocks <= frame && blocks * fps <= rate) ?? levels[levels.length - 1];
  return `avc1.6400${level[0].toString(16).padStart(2, '0')}`;
}

/**
 * Where the window sits in the video. 'none' fills the frame with the page.
 * @param {number} W @param {number} H
 * @param {{ width: number, height: number }} viewport
 * @param {'browser' | 'plain' | 'none'} frame
 * @returns {Layout}
 */
function layout(W, H, viewport, frame) {
  if (frame === 'none') {
    const scale = Math.min(W / viewport.width, H / viewport.height);
    const w = viewport.width * scale;
    const h = viewport.height * scale;
    const box = { x: (W - w) / 2, y: (H - h) / 2, w, h };
    return { scale, win: box, content: box, bar: 0, radius: 0 };
  }
  const pad = Math.round(H * 0.075);
  const bar = Math.round(H * (frame === 'browser' ? 0.04 : 0.026));
  const scale = Math.min((W - pad * 2) / viewport.width, (H - pad * 2 - bar) / viewport.height);
  const w = viewport.width * scale;
  const h = viewport.height * scale;
  const x = (W - w) / 2;
  const y = (H - (h + bar)) / 2;
  return { scale, win: { x, y, w, h: h + bar }, content: { x, y: y + bar, w, h }, bar, radius: Math.round(H * 0.014) };
}

/** @param {boolean} dark */
function palette(dark) {
  return dark
    ? { top: '#17181d', bottom: '#0b0c0f', glow: 'rgba(150, 160, 190, 0.10)', bar: '#1f2026', pill: 'rgba(255, 255, 255, 0.07)', pillText: '#a4a8b2', hairline: 'rgba(255, 255, 255, 0.07)', edge: 'rgba(255, 255, 255, 0.10)', shadow: 'rgba(0, 0, 0, 0.62)', ripple: '255, 255, 255' }
    : { top: '#f2f3f6', bottom: '#e0e3e9', glow: 'rgba(255, 255, 255, 0.75)', bar: '#ebebee', pill: 'rgba(0, 0, 0, 0.055)', pillText: '#5d616b', hairline: 'rgba(0, 0, 0, 0.08)', edge: 'rgba(0, 0, 0, 0.10)', shadow: 'rgba(24, 29, 44, 0.30)', ripple: '18, 18, 22' };
}

/**
 * A soft studio backdrop: a vertical gradient with light from above, plus a touch of grain so the gradient
 * doesn't band after compression.
 * @param {number} W @param {number} H @param {ReturnType<typeof palette>} look
 */
function makeBackdrop(W, H, look) {
  const canvas = new OffscreenCanvas(W, H);
  const g = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const fall = g.createLinearGradient(0, 0, 0, H);
  fall.addColorStop(0, look.top);
  fall.addColorStop(1, look.bottom);
  g.fillStyle = fall;
  g.fillRect(0, 0, W, H);
  const light = g.createRadialGradient(W / 2, -H * 0.15, 0, W / 2, -H * 0.15, H * 1.15);
  light.addColorStop(0, look.glow);
  light.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = light;
  g.fillRect(0, 0, W, H);
  const pixels = g.getImageData(0, 0, W, H);
  let seed = 7;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const n = ((seed >>> 24) / 255 - 0.5) * 3;
    pixels.data[i] += n;
    pixels.data[i + 1] += n;
    pixels.data[i + 2] += n;
  }
  g.putImageData(pixels, 0, 0);
  return canvas;
}

/**
 * Point the camera: zoom about the page point it's aiming at, but keep the view inside the frame. When wide,
 * the view is the whole video; once zoomed in far enough to fill it, the view stays inside the window, so the
 * backdrop never peeks in at the edges.
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {{ zoom: number, x: number, y: number }} view
 * @param {Layout} L @param {number} W @param {number} H
 */
function aim(g, view, L, W, H) {
  const z = view.zoom;
  const fx = L.content.x + view.x * L.scale;
  const fy = L.content.y + view.y * L.scale;
  // Fully zoomed, stay just inside the window so its border and rounded corners never show at the edge.
  const inset = L.radius * 0.3 + 1.5;
  const inner = { x: L.win.x + inset, y: L.win.y + inset, w: L.win.w - inset * 2, h: L.win.h - inset * 2 };
  const filled = Math.max(W / inner.w, H / inner.h);
  const k = smoothstep(1, filled, z);
  const box = { x: lerp(0, inner.x, k), y: lerp(0, inner.y, k), w: lerp(W, inner.w, k), h: lerp(H, inner.h, k) };
  const hw = W / (2 * z);
  const hh = H / (2 * z);
  const cx = within(fx, box.x + hw, box.x + box.w - hw);
  const cy = within(fy, box.y + hh, box.y + box.h - hh);
  g.setTransform(z, 0, 0, z, W / 2 - cx * z, H / 2 - cy * z);
}

/**
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {Layout} L
 * @param {ImageBitmap} image
 * @param {ReturnType<typeof palette>} look
 * @param {'browser' | 'plain' | 'none'} frame
 * @param {string} address
 */
function drawWindow(g, L, image, look, frame, address) {
  const { win, content, bar, radius } = L;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  if (frame === 'none') {
    g.drawImage(image, content.x, content.y, content.w, content.h);
    return;
  }
  g.save();
  g.shadowColor = look.shadow;
  g.shadowBlur = 90;
  g.shadowOffsetY = 30;
  rounded(g, win, radius);
  g.fillStyle = look.bar;
  g.fill();
  g.restore();

  g.save();
  rounded(g, win, radius);
  g.clip();
  g.fillStyle = look.bar;
  g.fillRect(win.x, win.y, win.w, bar);
  drawTitleBar(g, L, look, frame, address);
  g.drawImage(image, content.x, content.y, content.w, content.h);
  g.fillStyle = look.hairline;
  g.fillRect(win.x, content.y - 1, win.w, 1);
  g.restore();

  g.save();
  rounded(g, { x: win.x + 0.5, y: win.y + 0.5, w: win.w - 1, h: win.h - 1 }, radius);
  g.strokeStyle = look.edge;
  g.lineWidth = 1;
  g.stroke();
  g.restore();
}

/**
 * Traffic lights and, for the browser frame, an address pill.
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {Layout} L
 * @param {ReturnType<typeof palette>} look
 * @param {'browser' | 'plain' | 'none'} frame
 * @param {string} address
 */
function drawTitleBar(g, L, look, frame, address) {
  const { win, bar } = L;
  const r = bar * 0.135;
  const cy = win.y + bar / 2;
  const x0 = win.x + bar * 0.5;
  ['#ff5f57', '#febc2e', '#28c840'].forEach((colour, i) => {
    g.beginPath();
    g.arc(x0 + i * r * 3.3, cy, r, 0, Math.PI * 2);
    g.fillStyle = colour;
    g.fill();
  });
  if (frame !== 'browser') return;
  const pw = Math.min(win.w * 0.4, bar * 13);
  const ph = bar * 0.6;
  rounded(g, { x: win.x + (win.w - pw) / 2, y: cy - ph / 2, w: pw, h: ph }, ph / 2);
  g.fillStyle = look.pill;
  g.fill();
  g.fillStyle = look.pillText;
  g.font = `500 ${Math.round(bar * 0.31)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(address, win.x + win.w / 2, cy + 0.5, pw - ph);
}

/**
 * The classic arrow pointer, tip at (0, 0), in CSS pixels.
 */
const ARROW = new Path2D('M0 0 L0 17.5 L4.25 13.55 L7.15 20.15 L9.95 18.95 L7.1 12.55 L12.6 12.55 Z');

/**
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {number} x @param {number} y @param {number} size canvas pixels per arrow unit
 */
function drawCursor(g, x, y, size) {
  g.save();
  g.translate(x, y);
  g.scale(size, size);
  g.lineJoin = 'round';
  g.shadowColor = 'rgba(0, 0, 0, 0.32)';
  g.shadowBlur = 6;
  g.shadowOffsetY = 2;
  g.lineWidth = 2.4;
  g.strokeStyle = '#ffffff';
  g.stroke(ARROW);
  g.shadowColor = 'transparent';
  g.fillStyle = '#0a0a0c';
  g.fill(ARROW);
  g.restore();
}

/**
 * The cursor dips as the button goes down and springs back after.
 * @param {{ t: number }[]} clicks @param {number} t
 */
function pressAt(clicks, t) {
  let scale = 1;
  for (const { t: at } of clicks) {
    const d = t - at;
    if (d <= -0.08 || d >= 0.24) continue;
    const depth = d < 0 ? (d + 0.08) / 0.08 : 1 - expoOut(d / 0.24);
    scale = Math.min(scale, 1 - 0.15 * depth);
  }
  return scale;
}

/**
 * A ring that opens out from each click and fades.
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {{ t: number, x: number, y: number }[]} clicks
 * @param {number} t @param {Layout} L
 * @param {ReturnType<typeof palette>} look
 */
function drawRipples(g, clicks, t, L, look) {
  for (const click of clicks) {
    const p = (t - click.t) / 0.6;
    if (p < 0 || p >= 1) continue;
    const grow = expoOut(p);
    const x = L.content.x + click.x * L.scale;
    const y = L.content.y + click.y * L.scale;
    g.beginPath();
    g.arc(x, y, (7 + 26 * grow) * L.scale, 0, Math.PI * 2);
    g.fillStyle = `rgba(${look.ripple}, ${0.1 * (1 - p)})`;
    g.fill();
    g.lineWidth = 2 * L.scale;
    g.strokeStyle = `rgba(${look.ripple}, ${0.4 * (1 - p)})`;
    g.stroke();
  }
}

/**
 * @param {OffscreenCanvasRenderingContext2D} g
 * @param {Box} b @param {number} r
 */
function rounded(g, b, r) {
  g.beginPath();
  g.roundRect(b.x, b.y, b.w, b.h, r);
}

/** @param {number} p */
const expoOut = (p) => (p >= 1 ? 1 : 1 - 2 ** (-10 * p));
/** @param {number} a @param {number} b @param {number} k */
const lerp = (a, b, k) => a + (b - a) * k;
/** @param {number} v @param {number} lo @param {number} hi */
const within = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
/** @param {number} a @param {number} b @param {number} x */
function smoothstep(a, b, x) {
  if (b <= a) return x >= b ? 1 : 0;
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

// Start once everything above is defined.
try {
  const job = await (await fetch('/job.json')).json();
  await render(job);
} catch (error) {
  await post('/error', error instanceof Error ? error.stack ?? error.message : String(error));
}
