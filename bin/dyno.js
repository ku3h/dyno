#!/usr/bin/env node
// @ts-check
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { doctor } from '../src/doctor.js';
import { fail } from '../src/log.js';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `
  dyno ${pkg.version}: polished demo videos of your web app, from a short script.

  Usage
    dyno doctor              check this machine can record

  Options
    --chrome <path>          record with this Chrome, Chromium, Edge or Brave
    -h, --help               show this help
    -v, --version            show the version
`;

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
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
const [command] = positionals;

try {
  if (values.version) {
    console.log(pkg.version);
  } else if (values.help || !command) {
    console.log(HELP);
  } else if (command === 'doctor') {
    const healthy = await doctor({ chrome: values.chrome });
    process.exitCode = healthy ? 0 : 1;
  } else {
    fail(`Unknown command "${command}".`);
    console.log(HELP);
    process.exitCode = 2;
  }
} catch (error) {
  // Plain message by default; DYNO_DEBUG=1 shows where it came from.
  fail(error instanceof Error ? error.message : String(error));
  if (process.env.DYNO_DEBUG && error instanceof Error) console.error(error.stack);
  process.exitCode = 1;
}
