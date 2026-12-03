/**
 * @spec US-008 (docs/user-stories.md)
 * @spec BR-201 (docs/business-rules.md)
 * @verifies Native tools — fs read/write confined to the workspace (path-escape → TOOL_DENIED),
 *           exec with deny-list enforcement, exit-code capture, cwd=workspace, and timeout.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { readFileTool, writeFileTool, createExecTool } from '../src/tools/index.js';

let ws: string;
beforeEach(async () => {
  ws = await mkdtemp(join(tmpdir(), 'specker-tools-'));
});
afterEach(async () => {
  await rm(ws, { recursive: true, force: true });
});

describe('tools :: fs', () => {
  it('writes then reads a file within the workspace', async () => {
    const w = await writeFileTool.exec({ path: 'a.txt', content: 'hello' }, { workspaceDir: ws });
    expect(isOk(w)).toBe(true);
    const r = await readFileTool.exec({ path: 'a.txt' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.content).toBe('hello');
  });

  it('refuses a path that escapes the workspace → TOOL_DENIED', async () => {
    const r = await readFileTool.exec({ path: '../../etc/passwd' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
  });

  it('reading a missing file → INVALID_INPUT (model-correctable, not INTERNAL)', async () => {
    const r = await readFileTool.exec({ path: 'nope.txt' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    // INVALID_INPUT (not INTERNAL) so the circuit breaker stays shut and the model can correct.
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('reading a directory → INVALID_INPUT with a glob hint (EISDIR)', async () => {
    // The workspace root itself is a directory — qwen3-coder probed `docs/` like this in spec-init.
    const r = await readFileTool.exec({ path: '.' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.code).toBe(ErrorCode.INVALID_INPUT);
      expect(r.error).toContain('glob');
    }
  });

  it('requires a workspace → INVALID_INPUT', async () => {
    const r = await readFileTool.exec({ path: 'a.txt' }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
});

describe('tools :: exec', () => {
  const exec = createExecTool({ timeoutMs: 2000 });

  it('runs a command, returns stdout and exitCode 0', async () => {
    const r = await exec.exec({ command: 'echo specker' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.stdout.trim()).toBe('specker');
      expect(r.data.exitCode).toBe(0);
    }
  });

  it('captures a non-zero exit code', async () => {
    const r = await exec.exec({ command: 'exit 3' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.exitCode).toBe(3);
  });

  it('refuses a denylisted command — no process spawned → TOOL_DENIED', async () => {
    const r = await exec.exec({ command: 'rm -rf /' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
  });

  it('runs in the workspace cwd', async () => {
    await writeFileTool.exec({ path: 'marker.txt', content: 'x' }, { workspaceDir: ws });
    const r = await exec.exec({ command: 'ls' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.stdout).toContain('marker.txt');
  });

  it('times out a slow command → TIMEOUT', async () => {
    const fast = createExecTool({ timeoutMs: 50 });
    const r = await fast.exec({ command: 'sleep 2' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TIMEOUT);
  });
});
