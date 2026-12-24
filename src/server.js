// @ts-check
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

/** @type {Record<string, string>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

/** @typedef {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void | Promise<void>} Handler */

/**
 * A small local web server on 127.0.0.1. That address counts as a secure origin, which WebCodecs (the video
 * encoder) needs. It serves folders under URL prefixes and takes extra routes, such as one for the compositor
 * to post the finished video back.
 *
 * It answers only Dyno's own pages. Any program on the machine can reach 127.0.0.1, and so can a page open in
 * your everyday browser: without the checks, one could post its own video in place of yours, or read your
 * site's files through a DNS name pointed at 127.0.0.1.
 */
export async function startServer() {
  /** @type {{ prefix: string, dir: string }[]} */
  const mounts = [];
  /** @type {Map<string, Handler>} */
  const routes = new Map();
  let host = '';
  let origin = '';

  const server = createServer(async (req, res) => {
    try {
      // Browsers always send the address they asked for, and the page's origin with a POST. A page from
      // anywhere else, or one reached through another name for this address, is turned away.
      if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== origin)) return reply(res, 403, 'Forbidden');
      const url = new URL(req.url ?? '/', origin);
      const route = routes.get(`${req.method} ${url.pathname}`);
      if (route) return void (await route(req, res));
      if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'Method not allowed');
      for (const { prefix, dir } of mounts) {
        if (!url.pathname.startsWith(prefix)) continue;
        let rel;
        try {
          rel = decodeURIComponent(url.pathname.slice(prefix.length));
        } catch {
          return reply(res, 400, 'Bad request');
        }
        if (rel === '' || rel.endsWith('/')) rel += 'index.html';
        // normalize() on a rooted path drops any "..", so a request can't climb out of the folder.
        const path = normalize(`/${rel}`);
        // Hidden files and folders (.env, .git) are no part of a site, so they're never served.
        if (rel.includes('\0') || path.split(/[\\/]/).some((part) => part.startsWith('.') && part !== '.well-known')) return reply(res, 404, 'Not found');
        const file = join(dir, path);
        const info = await stat(file).catch(() => null);
        if (!info) continue;
        if (info.isDirectory()) {
          res.writeHead(301, { location: `${url.pathname}/` });
          return void res.end();
        }
        res.writeHead(200, {
          'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'content-length': info.size,
          'cache-control': 'no-store',
        });
        if (req.method === 'HEAD') return void res.end();
        return void createReadStream(file).pipe(res);
      }
      reply(res, 404, 'Not found');
    } catch (error) {
      reply(res, 500, error instanceof Error ? error.message : String(error));
    }
  });

  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  host = `127.0.0.1:${port}`;
  origin = `http://${host}`;

  return {
    origin,
    /**
     * Serve a folder under a URL prefix ('/' for the whole site).
     * @param {string} prefix
     * @param {string} dir
     */
    mount(prefix, dir) {
      mounts.push({ prefix, dir: resolve(dir) });
      mounts.sort((a, b) => b.prefix.length - a.prefix.length);
    },
    /**
     * @param {'GET' | 'POST'} method
     * @param {string} path
     * @param {Handler} handler
     */
    route(method, path, handler) {
      routes.set(`${method} ${path}`, handler);
    },
    /** @returns {Promise<void>} */
    close() {
      return new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      });
    },
  };
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} body
 * @param {string} [type]
 */
export function reply(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

/**
 * Read a request's whole body.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Buffer>}
 */
export async function readBody(req) {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}
