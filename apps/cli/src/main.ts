#!/usr/bin/env -S node --import tsx
import { readFile } from 'node:fs/promises';
import { runCli } from './cli.js';

const code = await runCli(process.argv.slice(2), process.env, {
  readFile: (path) => readFile(path, 'utf8'),
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
});

process.exit(code);
