import { execFile } from 'node:child_process';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { ToolDefinition } from '../registry.js';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '../deny.js';

interface ExecOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

type ExecError = Error & { code?: number | string; killed?: boolean; signal?: string };

/**
 * Shell exec tool (US-008, BR-201). Runs `command` via `/bin/sh -c` with cwd = the workspace,
 * a wall-clock timeout, and a bounded output buffer. The hard deny-list (BR-201) is enforced
 * here too (defense in depth): a denied command never spawns a process.
 */
export function createExecTool(
  opts: { extraDenyPatterns?: string[]; timeoutMs?: number; maxBufferBytes?: number } = {},
): ToolDefinition<{ command: string }, ExecOutput> {
  const patterns = [...CANONICAL_DENY_PATTERNS, ...(opts.extraDenyPatterns ?? [])];
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const maxBuffer = opts.maxBufferBytes ?? 1024 * 1024;

  return {
    id: 'exec',
    description: 'Run a shell command in the project workspace. Denylisted commands are refused (no process spawned).',
    inputSchema: z.object({ command: z.string().min(1) }),
    outputSchema: z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number() }),
    requiresWorkspace: true,
    sandboxLevel: 'workspace-bound',
    sideEffecting: true,
    timeoutMs,
    exec(input, ctx): Promise<Result<ExecOutput>> {
      const deny = matchDenyPattern(input.command, patterns);
      if (deny.denied) {
        return Promise.resolve(err(ErrorCode.TOOL_DENIED, `command denied by policy (pattern: ${deny.pattern})`));
      }
      if (ctx.workspaceDir === undefined) {
        return Promise.resolve(err(ErrorCode.INVALID_INPUT, 'exec requires a workspace'));
      }
      return new Promise<Result<ExecOutput>>((resolvePromise) => {
        execFile(
          '/bin/sh',
          ['-c', input.command],
          { cwd: ctx.workspaceDir, timeout: timeoutMs, maxBuffer, encoding: 'utf8' },
          (error, stdout, stderr) => {
            const e = error as ExecError | null;
            if (e?.killed === true) {
              resolvePromise(err(ErrorCode.TIMEOUT, `command timed out after ${timeoutMs}ms`));
              return;
            }
            const exitCode = typeof e?.code === 'number' ? e.code : e !== null ? 1 : 0;
            resolvePromise(ok({ stdout: String(stdout), stderr: String(stderr), exitCode }));
          },
        );
      });
    },
  };
}
