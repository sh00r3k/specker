/**
 * @spec US-008 (docs/user-stories.md)
 * @verifies git tools — status/diff/log/commit over a real temp repo, workspace-gated, Result-typed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { gitStatusTool, gitDiffTool, gitLogTool, gitCommitTool } from '../src/tools/git.js';

const sh = promisify(execFile);
let ws: string;
beforeEach(async () => {
  ws = await mkdtemp(join(tmpdir(), 'specker-git-'));
  await sh('git', ['init', '-q'], { cwd: ws });
  await sh('git', ['config', 'user.email', 't@e.st'], { cwd: ws });
  await sh('git', ['config', 'user.name', 'Test'], { cwd: ws });
});
afterEach(async () => {
  await rm(ws, { recursive: true, force: true });
});

describe('tools :: git', () => {
  it('status shows an untracked file', async () => {
    await writeFile(join(ws, 'a.txt'), 'x');
    const r = await gitStatusTool.exec({}, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.stdout).toContain('a.txt');
  });

  it('commit stages + commits; log shows it', async () => {
    await writeFile(join(ws, 'a.txt'), 'x');
    const c = await gitCommitTool.exec({ message: 'add a' }, { workspaceDir: ws });
    expect(isOk(c)).toBe(true);
    if (isOk(c)) expect(c.data.exitCode).toBe(0);
    const log = await gitLogTool.exec({ limit: 5 }, { workspaceDir: ws });
    expect(isOk(log)).toBe(true);
    if (isOk(log)) expect(log.data.stdout).toContain('add a');
  });

  it('diff --staged shows staged content', async () => {
    await writeFile(join(ws, 'a.txt'), 'one\n');
    await sh('git', ['add', '-A'], { cwd: ws });
    const r = await gitDiffTool.exec({ staged: true }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.stdout).toContain('one');
  });

  it('requires a workspace → INVALID_INPUT', async () => {
    const r = await gitStatusTool.exec({}, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('commit with nothing to commit → non-zero exit (Result still ok)', async () => {
    const r = await gitCommitTool.exec({ message: 'empty' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.exitCode).not.toBe(0);
  });
});
