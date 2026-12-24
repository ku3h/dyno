// @ts-check
/** Terminal output: quiet, aligned, coloured only when the terminal supports it (and NO_COLOR isn't set). */

const colour = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

/**
 * @param {number} open
 * @param {number} close
 * @returns {(text: string | number) => string}
 */
const paint = (open, close) => (text) => (colour ? `\x1b[${open}m${text}\x1b[${close}m` : String(text));

export const bold = paint(1, 22);
export const dim = paint(2, 22);
export const green = paint(32, 39);
export const red = paint(31, 39);
export const yellow = paint(33, 39);

/** @param {string} message */
export const ok = (message) => console.log(`  ${green('✓')} ${message}`);
/** @param {string} message */
export const note = (message) => console.log(`  ${dim('·')} ${message}`);
/** @param {string} message */
export const warn = (message) => console.log(`  ${yellow('!')} ${message}`);
/** @param {string} message */
export const fail = (message) => console.error(`  ${red('✗')} ${message}`);

/**
 * Text made safe to print: a script or a page could hold escape codes, which a terminal acts on instead of
 * showing (ESC [2J clears the screen, ESC ]52 writes to the clipboard, U+202E reverses what follows).
 * @param {unknown} text
 */
export const printable = (text) =>
  String(text)
    .replace(/[\t\n\v\f\r]/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

/** @param {string} title */
export const heading = (title) => console.log(`\n  ${bold(title)}\n`);

/** @param {number} bytes */
export const size = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} KB`);

/** @param {number} seconds */
export const duration = (seconds) => `${seconds.toFixed(1)} s`;
