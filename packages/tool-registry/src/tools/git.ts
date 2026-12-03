import { execFile } from 'node:child_process';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { ToolDefinition, InvocationContext } from '../registry.js';

interface GitOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}
type ExecError = Error & { code?: number | string; killed?: boolean };

function runGit(args: string[], cwd: string, timeoutMs: number): Promise<Result<GitOutput>> {
  return new Promise((resolvePromise) => {
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      const e = error as ExecError | null;
      if (e?.killed === true) {
        resolvePromise(err(ErrorCode.TIMEOUT, `git timed out after ${timeoutMs}ms`));
        return;
      }
      if (e !== null && typeof e.code !== 'number') {
        // spawn failure (git not installed, etc.)
        resolvePromise(err(ErrorCode.INTERNAL, `git failed to run: ${e.message}`));
        return;
      }
      resolvePromise(ok({ stdout: String(stdout), stderr: String(stderr), exitCode: typeof e?.code === 'number' ? e.code : 0 }));
    });
  });
}

function needWorkspace(ctx: InvocationContext): Result<string> {
  return ctx.workspaceDir === undefined ? err(ErrorCode.INVALID_INPUT, 'git tools require a workspace') : ok(ctx.workspaceDir);
}

const TIMEOUT = 15_000;

export const gitStatusTool: ToolDefinition<Record<string, never>, GitOutput> = {
  id: 'git.status',
  description: 'Show the working-tree status (git status --short).',
  inputSchema: z.object({}),
  outputSchema: z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: TIMEOUT,
  async exec(_input, ctx) {
    const ws = needWorkspace(ctx);
    return ws.ok ? runGit(['status', '--short'], ws.data, TIMEOUT) : ws;
  },
};

export const gitDiffTool: ToolDefinition<{ staged?: boolean }, GitOutput> = {
  id: 'git.diff',
  description: 'Show unstaged changes, or staged changes when staged=true.',
  inputSchema: z.object({ staged: z.boolean().optional() }),
  outputSchema: z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: TIMEOUT,
  async exec(input, ctx) {
    const ws = needWorkspace(ctx);
    if (!ws.ok) return ws;
    return runGit(input.staged === true ? ['diff', '--staged'] : ['diff'], ws.data, TIMEOUT);
  },
};

export const gitLogTool: ToolDefinition<{ limit?: number }, GitOutput> = {
  id: 'git.log',
  description: 'Show recent commits (git log --oneline), newest first.',
  inputSchema: z.object({ limit: z.number().int().positive().max(200).optional() }),
  outputSchema: z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: TIMEOUT,
  async exec(input, ctx) {
    const ws = needWorkspace(ctx);
    if (!ws.ok) return ws;
    return runGit(['log', '--oneline', `-n`, String(input.limit ?? 20)], ws.data, TIMEOUT);
  },
};

export const gitCommitTool: ToolDefinition<{ message: string }, GitOutput> = {
  id: 'git.commit',
  description: 'Stage all changes (git add -A) and commit with the given message.',
  inputSchema: z.object({ message: z.string().min(1) }),
  outputSchema: z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: true,
  timeoutMs: TIMEOUT,
  async exec(input, ctx) {
    const ws = needWorkspace(ctx);
    if (!ws.ok) return ws;
    const add = await runGit(['add', '-A'], ws.data, TIMEOUT);
    if (!add.ok) return add;
    return runGit(['commit', '-m', input.message], ws.data, TIMEOUT);
  },
};
