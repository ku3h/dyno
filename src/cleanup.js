// @ts-check
/**
 * What to undo if Dyno is stopped part way, by Ctrl-C or a kill from a script, a terminal closing or CI: quit
 * the browser and delete the temp folders. Without this, Node stops on the spot. Its finally blocks never run,
 * so the frames and the browser profile stay on disk, and a browser that wasn't sent the same signal (a
 * terminal's Ctrl-C reaches it, a kill from elsewhere doesn't) keeps running headless with no one to quit it.
 */

/** @type {Set<() => void>} */
const tasks = new Set();
let listening = false;

/** Exit codes a shell gives a program stopped by each signal: 128 plus the signal's number. */
const SIGNALS = /** @type {const} */ ([
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
]);

/**
 * Run `task` if Dyno is stopped before the returned function is called.
 * @param {() => void} task synchronous: nothing can be waited for once a stop signal arrives
 * @returns {() => void} call when the task is no longer needed
 */
export function onStop(task) {
  if (!listening) {
    listening = true;
    for (const [signal, code] of SIGNALS) {
      process.once(signal, () => {
        for (const run of tasks) {
          try {
            run();
          } catch {
            // Clean up what can be; one failure shouldn't keep the rest from running.
          }
        }
        process.exit(code);
      });
    }
  }
  tasks.add(task);
  return () => void tasks.delete(task);
}
