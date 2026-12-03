/**
 * @spec US-001 (docs/user-stories.md)
 * @verifies `specker run` CLI core — usage/config validation, template load, end-to-end run with
 *           an injected fake LLM transport, and exit codes (api.md §9). Fully offline.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, type Result } from '@specker/contracts';
import { createMemoryRunStore, type RunStore } from '@specker/runtime';
import { runCli, type CliIO } from '../src/cli.js';

const TEMPLATE = `
id: demo
stages:
  - name: work
    role: reason
    prompt: do work
    onFailure: fail-pipeline
`;

const finalMsg = (content: string): unknown => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});

function makeIO(over: Partial<CliIO> = {}): CliIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    readFile: async () => TEMPLATE,
    out: (l) => stdout.push(l),
    err: (l) => stderr.push(l),
    chat: async (): Promise<Result<unknown>> => ok(finalMsg('done')),
    logger: { warn: () => {} },
    store: createMemoryRunStore(),
    ...over,
  };
}

// Loopback so the BR-301/BR-304 endpoint guard passes; the chat transport is faked via io.chat.
const ENV = { LLM_BASE_URL: 'http://127.0.0.1:8000/x', LLM_API_KEY: 'k', LLM_MODEL_REASON: 'm' };

describe('cli :: runCli', () => {
  it('no subcommand → exit 4 (usage)', async () => {
    const io = makeIO();
    expect(await runCli([], ENV, io)).toBe(4);
    expect(io.stderr.join('')).toContain('usage');
  });

  it('missing LLM env → exit 5 (config)', async () => {
    const io = makeIO();
    expect(await runCli(['run', 't.yaml'], {}, io)).toBe(5);
  });

  it('BR-301: non-allowlisted remote LLM endpoint → exit 5 (config)', async () => {
    const io = makeIO();
    const badEnv = { LLM_BASE_URL: 'https://203.0.113.8/v1', LLM_API_KEY: 'k', LLM_MODEL_REASON: 'm' };
    expect(await runCli(['run', 't.yaml'], badEnv, io)).toBe(5);
    expect(io.stderr.join('')).toContain('endpoint rejected');
  });

  it('runs a template end-to-end → exit 0', async () => {
    const io = makeIO();
    const code = await runCli(['run', 't.yaml', '--project', '/tmp/p'], ENV, io);
    expect(code).toBe(0);
    expect(io.stdout.join('\n')).toContain('pipeline succeeded');
  });

  it('empty-stages template → exit 4', async () => {
    const io = makeIO({ readFile: async () => 'id: x\nstages: []\n' });
    expect(await runCli(['run', 't.yaml'], ENV, io)).toBe(4);
  });

  it('unreadable template → exit 5', async () => {
    const io = makeIO({
      readFile: async () => {
        throw new Error('ENOENT');
      },
    });
    expect(await runCli(['run', 'missing.yaml'], ENV, io)).toBe(5);
  });

  it('failed pipeline → exit 2', async () => {
    const tplFail = `
id: demo
stages:
  - name: loop
    role: reason
    budget: { maxIterations: 1 }
    onFailure: fail-pipeline
`;
    // model keeps requesting a denylisted command → harness denies (no spawn), iteration budget trips
    const toolForever = (): unknown => ({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: 'c', type: 'function', function: { name: 'exec', arguments: '{"command":"rm -rf /"}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    const io = makeIO({ readFile: async () => tplFail, chat: async () => ok(toolForever()) });
    expect(await runCli(['run', 't.yaml', '--project', '/tmp/p'], ENV, io)).toBe(2);
  });
});

describe('cli :: tool list', () => {
  it('lists native tools (no LLM env needed) → exit 0', async () => {
    const io = makeIO();
    const code = await runCli(['tool', 'list'], {}, io);
    expect(code).toBe(0);
    expect(io.stdout.join('\n')).toContain('fs.write_file');
  });

  it('unknown tool subcommand → exit 4', async () => {
    const io = makeIO();
    expect(await runCli(['tool', 'frobnicate'], {}, io)).toBe(4);
  });
});

describe('cli :: pipeline', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'specker-cli-pipe-'));
    await writeFile(join(dir, 'top.yaml'), 'id: top\nname: Top\nstages:\n  - name: s1\n    role: reason\n');
    await mkdir(join(dir, 'sub'), { recursive: true });
    await writeFile(join(dir, 'sub', 'nested.yaml'), 'id: nested\nstages:\n  - name: s1\n    role: reason\n');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('pipeline list shows top-level AND nested (recursive) → exit 0', async () => {
    const io = makeIO();
    const code = await runCli(['pipeline', 'list'], { PIPELINES_DIR: dir }, io);
    expect(code).toBe(0);
    const out = io.stdout.join('\n');
    expect(out).toContain('top');
    expect(out).toContain('nested');
  });

  it('pipeline show <id> prints stages → exit 0', async () => {
    const io = makeIO();
    const code = await runCli(['pipeline', 'show', 'nested'], { PIPELINES_DIR: dir }, io);
    expect(code).toBe(0);
    expect(io.stdout.join('\n')).toContain('stages');
  });

  it('pipeline show unknown id → exit 1', async () => {
    const io = makeIO();
    expect(await runCli(['pipeline', 'show', 'nope'], { PIPELINES_DIR: dir }, io)).toBe(1);
  });

  it('bare pipeline (no subcommand) → usage exit 4', async () => {
    const io = makeIO();
    expect(await runCli(['pipeline'], { PIPELINES_DIR: dir }, io)).toBe(4);
  });
});

describe('cli :: trace', () => {
  it('persists a run; trace finds it by id', async () => {
    const store: RunStore = createMemoryRunStore();
    const runIo = makeIO({ store });
    await runCli(['run', 't.yaml', '--project', '/tmp/p'], ENV, runIo);
    const runId = runIo.stdout.join('\n').match(/run ([0-9a-f-]{36})/)?.[1] ?? '';
    expect(runId).not.toBe('');

    const traceIo = makeIO({ store });
    const code = await runCli(['trace', runId], ENV, traceIo);
    expect(code).toBe(0);
    expect(traceIo.stdout.join('\n')).toContain(runId);
  });

  it('trace of an unknown run → exit 1', async () => {
    const io = makeIO({ store: createMemoryRunStore() });
    expect(await runCli(['trace', 'does-not-exist'], ENV, io)).toBe(1);
  });

  it('trace without a runId → usage exit 4', async () => {
    const io = makeIO();
    expect(await runCli(['trace'], ENV, io)).toBe(4);
  });
});
