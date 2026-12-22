// @ts-check
import { Connection } from './cdp.js';
import { findChrome, launch } from './chrome.js';
import { fail, heading, ok } from './log.js';
import { Page } from './page.js';
import { reply, startServer } from './server.js';

/**
 * Check that this machine can record: a recent Node, a Chrome-family browser that starts headless, and H.264
 * encoding inside it (that's how Dyno makes the MP4, so nothing else needs installing).
 * @param {{ chrome?: string }} [options]
 * @returns {Promise<boolean>} whether everything passed
 */
export async function doctor({ chrome } = {}) {
  heading('dyno doctor');
  let healthy = true;

  const [major] = process.versions.node.split('.').map(Number);
  if (major >= 22) ok(`Node ${process.versions.node}`);
  else {
    fail(`Node ${process.versions.node}: Dyno needs Node 22 or newer.`);
    healthy = false;
  }

  let executable;
  try {
    executable = findChrome(chrome);
    ok(`Browser: ${executable}`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return false;
  }

  const browser = await launch({ chrome: executable, width: 800, height: 600, scale: 2 });
  const server = await startServer();
  server.route('GET', '/', (_req, res) => reply(res, 200, '<!doctype html><title>dyno</title>', 'text/html; charset=utf-8'));
  try {
    const connection = await Connection.open(browser.wsUrl);
    const { product } = await connection.send('Browser.getVersion');
    ok(`Starts headless (${product})`);
    const page = await Page.open(connection, { width: 800, height: 600, scale: 2 });
    await page.goto(`${server.origin}/`);
    const h264 = await page.evaluate(async () => {
      if (typeof VideoEncoder === 'undefined') return false;
      const { supported } = await VideoEncoder.isConfigSupported({
        codec: 'avc1.64002a',
        width: 1920,
        height: 1080,
        bitrate: 12e6,
        framerate: 60,
        avc: { format: 'avc' },
      });
      return Boolean(supported);
    });
    if (h264) ok('Encodes H.264 video (WebCodecs)');
    else {
      fail("This browser can't encode H.264 video. Update it, or try Google Chrome.");
      healthy = false;
    }
    connection.close();
  } finally {
    await server.close();
    await browser.close();
  }

  console.log(healthy ? '\n  Ready to record.\n' : '\n  Fix the items above, then run dyno doctor again.\n');
  return healthy;
}
