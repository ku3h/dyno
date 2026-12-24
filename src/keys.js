// @ts-check
/** The keys a script can press, and how to read one like "Enter", "a", "Meta+K" or "Meta++". */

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
 * @typedef {object} Key  what Chrome needs to press it
 * @property {string} key
 * @property {string} code
 * @property {number} keyCode
 * @property {number} modifiers  Alt 1, Control 2, Meta 4, Shift 8
 * @property {string | undefined} text  what the key types, if anything
 */

/**
 * Read a key. The last part is the key and the parts before it are modifiers, so a "+" on its own, or at the
 * end ("Meta++"), is the plus key.
 * @param {string} combo
 * @returns {Key}
 */
export function parseKey(combo) {
  const [, prefix = '', name = ''] = /^((?:[^+]+\+)*)(.+)$/.exec(combo) ?? [];
  let modifiers = 0;
  for (const part of prefix.split('+').filter(Boolean)) {
    const bit = MODIFIERS[part.toLowerCase()];
    if (!bit) throw new Error(`Unknown modifier "${part}" in "${combo}". Use Shift, Control, Alt or Meta.`);
    modifiers |= bit;
  }
  const known = KEYS[name];
  const single = [...name].length === 1 ? name : null;
  if (!known && !single) throw new Error(`Unknown key "${name}". Use a single character or one of: ${Object.keys(KEYS).join(', ')}.`);
  return {
    key: known?.key ?? name,
    code: known?.code ?? (single && /[a-z]/i.test(single) ? `Key${single.toUpperCase()}` : ''),
    keyCode: known?.keyCode ?? (single ? single.toUpperCase().charCodeAt(0) : 0),
    modifiers,
    // Text is only typed for unmodified (or shifted) keys; shortcuts like Meta+K send no text.
    text: modifiers & ~8 ? undefined : (known?.text ?? single ?? undefined),
  };
}
