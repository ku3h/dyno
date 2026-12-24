// @ts-check
/**
 * A small Chrome DevTools Protocol client on the WebSocket built into Node 22+, so Dyno needs no packages.
 * One connection talks to the whole browser; each tab is a "flat" session on it (Target.attachToTarget with
 * flatten: true), and every message for that tab carries its session id.
 */

/** @typedef {{ resolve: (value: any) => void, reject: (error: Error) => void, method: string, timer: ReturnType<typeof setTimeout> }} Pending */

export class Connection {
  /** @type {WebSocket} */
  #ws;
  #nextId = 0;
  /** @type {Map<number, Pending>} */
  #pending = new Map();
  /** @type {Map<string, Set<(params: any) => void>>} */
  #listeners = new Map();
  #closed = false;
  #timeout;

  /**
   * @param {WebSocket} ws
   * @param {{ timeout?: number }} [options] how long to wait for any one answer, in ms. Every call Dyno makes is
   *   quick, so one that takes a minute never comes back: a page stuck in a loop blocks the browser's answers.
   */
  constructor(ws, { timeout = 60_000 } = {}) {
    this.#ws = ws;
    this.#timeout = timeout;
    ws.addEventListener('message', (event) => this.#receive(event));
    ws.addEventListener('close', () => this.#shut());
  }

  /** @param {string} url the browser's ws:// endpoint @param {{ timeout?: number }} [options] */
  static async open(url, options) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error(`Could not connect to the browser at ${url}`)), { once: true });
    });
    return new Connection(ws, options);
  }

  /** @param {MessageEvent} event */
  #receive(event) {
    const message = JSON.parse(String(event.data));
    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        const detail = message.error.data ? ` (${message.error.data})` : '';
        pending.reject(new Error(`${pending.method} failed: ${message.error.message}${detail}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    const listeners = this.#listeners.get(`${message.sessionId ?? ''} ${message.method}`);
    if (listeners) for (const listener of [...listeners]) listener(message.params);
  }

  #shut() {
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`The browser closed the connection during ${pending.method}`));
    }
    this.#pending.clear();
  }

  /**
   * Call a protocol method and wait for its result.
   * @param {string} method e.g. 'Page.navigate'
   * @param {object} [params]
   * @param {string} [sessionId] the tab to send it to; none means the browser itself
   * @returns {Promise<any>}
   */
  send(method, params = {}, sessionId) {
    if (this.#closed) return Promise.reject(new Error(`The browser is closed (${method})`));
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`The browser didn't answer ${method} within ${this.#timeout / 1000} s. A page stuck in a loop can do that.`));
      }, this.#timeout);
      this.#pending.set(id, { resolve, reject, method, timer });
      this.#ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  /**
   * Listen for an event.
   * @param {string} method e.g. 'Page.loadEventFired'
   * @param {(params: any) => void} listener
   * @param {string} [sessionId]
   * @returns {() => void} call to stop listening
   */
  on(method, listener, sessionId = '') {
    const key = `${sessionId} ${method}`;
    let listeners = this.#listeners.get(key);
    if (!listeners) this.#listeners.set(key, (listeners = new Set()));
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  close() {
    this.#ws.close();
  }
}

/** One tab: the same calls as the connection, already addressed to the tab. */
export class Session {
  /**
   * @param {Connection} connection
   * @param {string} id the session id from Target.attachToTarget
   */
  constructor(connection, id) {
    this.connection = connection;
    this.id = id;
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @returns {Promise<any>}
   */
  send(method, params) {
    return this.connection.send(method, params, this.id);
  }

  /**
   * @param {string} method
   * @param {(params: any) => void} listener
   */
  on(method, listener) {
    return this.connection.on(method, listener, this.id);
  }

  /**
   * Wait for the next event of a kind (optionally the next one that passes `test`).
   * @param {string} method
   * @param {{ test?: (params: any) => boolean, timeout?: number }} [options]
   * @returns {Promise<any>}
   */
  once(method, { test = () => true, timeout = 30_000 } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out after ${timeout} ms waiting for ${method}`));
      }, timeout);
      const off = this.on(method, (params) => {
        if (!test(params)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }
}
