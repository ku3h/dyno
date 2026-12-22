#!/usr/bin/env node
// @ts-check
import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { doctor } from '../src/doctor.js';
import { dim, duration, fail, heading, note, ok } from '../src/log.js';
import { record } from '../src/record.js';
import { loadScript, ScriptError } from '../src/script.js';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `
  dyno ${pkg.version}: polished demo videos of your web app, from a short script.

  Usage
    dyno record <script.json>    play the script in a headless browser and capture it
    dyno doctor                  check this machine can record

  Options
    -o, --out <folder>           where the capture goes (default: out/<script>-<theme>)
    --theme <light|dark|both>    override the script's theme
    --size <width>x<height>      override the script's viewport, e.g. 1440x900
    --chrome <path>              record with this Chrome, Chromium, Edge or Brave
    -h, --help                   show this help
    -v, --version                show the version
`;

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      theme: { type: 'string' },
      size: { type: 'string' },
      chrome: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  console.log(HELP);
  process.exit(2);
}

const { values, positionals } = args;
const [command, file] = positionals;

try {
  if (values.version) {
    console.log(pkg.version);
  } else if (values.help || !command) {
    console.log(HELP);
  } else if (command === 'doctor') {
    const healthy = await doctor({ chrome: values.chrome });
    process.exitCode = healthy ? 0 : 1;
  } else if (command === 'record') {
    await recordCommand();
  } else {
    fail(`Unknown command "${command}".`);
    console.log(HELP);
    process.exitCode = 2;
  }
} catch (error) {
  // Plain message by default; DYNO_DEBUG=1 shows where it came from.
  fail(error instanceof Error ? error.message : String(error));
  if (process.env.DYNO_DEBUG && error instanceof Error && !(error instanceof ScriptError)) console.error(error.stack);
  process.exitCode = 1;
}

async function recordCommand() {
  if (!file) throw new ScriptError('Which script? For example: dyno record demo.json');
  const script = await loadScript(file);
  if (values.theme) {
    if (!['light', 'dark', 'both'].includes(values.theme)) throw new ScriptError('--theme is light, dark or both.');
    script.theme = /** @type {'light' | 'dark' | 'both'} */ (values.theme);
  }
  if (values.size) {
    const match = values.size.match(/^(\d+)x(\d+)$/);
    if (!match) throw new ScriptError('--size is <width>x<height>, e.g. 1440x900.');
    script.viewport = { width: Number(match[1]), height: Number(match[2]) };
  }

  const themes = script.theme === 'both' ? /** @type {const} */ (['light', 'dark']) : [script.theme];
  for (const theme of themes) {
    const dir = values.out ? resolve(values.out + (themes.length > 1 ? `-${theme}` : '')) : resolve('out', `${script.name}-${theme}`);
    heading(`dyno record ${relative(process.cwd(), script.file)} ${dim(`(${theme})`)}`);
    const timeline = await record(script, {
      theme,
      dir,
      chrome: values.chrome,
      onStep: (line, n, of) => note(`${dim(`${n}/${of}`)} ${line}`),
    });
    ok(`Captured ${timeline.frames.length} frames over ${duration(timeline.duration)} in ${relative(process.cwd(), dir)}`);
  }
  console.log('');
}
