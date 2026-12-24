// @ts-check
import { Session } from './cdp.js';

/** @param {number} ms */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One browser tab, sized to the viewport, with the helpers a recording needs: navigate and wait for the page to
 * settle, and run code in it.
 */
export class Page extends Session {
  /** @type {Set<string>} */
  #inFlight = new Set();
  #lastNetwork = Date.now();

  /**
   * @param {import('./cdp.js').Connection} connection
   * @param {string} sessionId
   * @param {string} targetId
   */
  constructor(connection, sessionId, targetId) {
    super(connection, sessionId);
    this.targetId = targetId;
    /** @param {{ requestId: string }} params */
    const settle = ({ requestId }) => {
      this.#inFlight.delete(requestId);
      this.#lastNetwork = Date.now();
    };
    this.on('Network.requestWillBeSent', ({ requestId }) => {
      this.#inFlight.add(requestId);
      this.#lastNetwork = Date.now();
    });
    this.on('Network.loadingFinished', settle);
    this.on('Network.loadingFailed', settle);
    // An alert, confirm or prompt stops the page until someone answers it, and the video never shows it, so
    // press OK, as the person in the demo would. Unanswered, the recording would wait forever.
    this.on('Page.javascriptDialogOpening', () => {
      this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
    });
  }

  /**
   * Open a new tab and attach to it.
   * @param {import('./cdp.js').Connection} connection
   * @param {{ width: number, height: number, scale: number, theme?: 'light' | 'dark' }} options
   */
  static async open(connection, { width, height, scale, theme }) {
    // The window's size comes from --window-size when the browser starts; the viewport is set exactly below.
    const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(connection, sessionId, targetId);
    await Promise.all([page.send('Page.enable'), page.send('Runtime.enable'), page.send('Network.enable')]);
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    if (theme) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    return page;
  }

  /**
   * Go to a URL and wait for it to load and for its network to go quiet.
   * @param {string} url
   * @param {{ timeout?: number }} [options]
   */
  async goto(url, { timeout = 30_000 } = {}) {
    const loaded = this.once('Page.loadEventFired', { timeout });
    // A slow server can keep Page.navigate waiting past the timeout. Handled here, the timeout's rejection
    // waits for the await below instead of going off with nothing listening, which would end Node.
    loaded.catch(() => undefined);
    const { errorText } = await this.send('Page.navigate', { url });
    if (errorText) throw new Error(`Couldn't open ${url} (${errorText}). Is the site running?`);
    try {
      await loaded;
    } catch {
      throw new Error(`Couldn't open ${url}: it didn't finish loading within ${timeout / 1000} s.`);
    }
    await this.idle();
  }

  /**
   * Resolve once no request has been in flight for `quiet` ms, or after `timeout` (some pages never stop
   * polling, and that's fine).
   * @param {{ quiet?: number, timeout?: number }} [options]
   */
  async idle({ quiet = 500, timeout = 10_000 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.#inFlight.size === 0 && Date.now() - this.#lastNetwork >= quiet) return;
      await sleep(50);
    }
  }

  /**
   * Run a function (or an expression) in the page and return its JSON-serialisable result.
   * @template T
   * @param {((...args: any[]) => T | Promise<T>) | string} fn
   * @param {...any} args passed to `fn` as JSON
   * @returns {Promise<T>}
   */
  async evaluate(fn, ...args) {
    const expression = typeof fn === 'function' ? `(${fn})(...${JSON.stringify(args)})` : fn;
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
}
