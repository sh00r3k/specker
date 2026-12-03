import { resolve, relative, isAbsolute } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { ToolDefinition } from '../registry.js';

/** Resolve `p` under `workspaceDir`, refusing any path that escapes the workspace (SR-5). */
function resolveInWorkspace(workspaceDir: string, p: string): Result<string> {
  const abs = resolve(workspaceDir, p);
  const rel = relative(workspaceDir, abs);
  if (rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith('..\\') || isAbsolute(rel)) {
    return err(ErrorCode.TOOL_DENIED, `path escapes the workspace: ${p}`);
  }
  return ok(abs);
}

/**
 * Map an fs error to a Result. EISDIR / ENOENT are the model's fault (wrong path) and are
 * model-correctable from the feedback, so they surface as INVALID_INPUT — NOT INTERNAL. This
 * keeps the circuit breaker (BR-406, infra-only) from tripping when a weak model probes a
 * directory or a missing file; the harness feeds the hint back and the model corrects.
 */
function fsError(verb: 'read' | 'write', path: string, e: unknown): Result<never> {
  const code = e !== null && typeof e === 'object' && 'code' in e ? (e as { code: unknown }).code : undefined;
  if (code === 'EISDIR') {
    return err(ErrorCode.INVALID_INPUT, `'${path}' is a directory, not a file — use glob to list files`);
  }
  if (code === 'ENOENT') {
    return verb === 'write'
      ? err(ErrorCode.INVALID_INPUT, `cannot write '${path}': parent directory does not exist (create it first)`)
      : err(ErrorCode.INVALID_INPUT, `file not found: '${path}'`);
  }
  return err(ErrorCode.INTERNAL, `${verb} failed: ${e instanceof Error ? e.message : String(e)}`);
}

export const readFileTool: ToolDefinition<{ path: string }, { content: string }> = {
  id: 'fs.read_file',
  description: 'Read a UTF-8 text file by path, relative to the project workspace.',
  inputSchema: z.object({ path: z.string().min(1) }),
  outputSchema: z.object({ content: z.string() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: 5000,
  async exec(input, ctx) {
    if (ctx.workspaceDir === undefined) return err(ErrorCode.INVALID_INPUT, 'fs.read_file requires a workspace');
    const resolved = resolveInWorkspace(ctx.workspaceDir, input.path);
    if (!resolved.ok) return resolved;
    try {
      return ok({ content: await readFile(resolved.data, 'utf8') });
    } catch (e) {
      return fsError('read', input.path, e);
    }
  },
};

export const writeFileTool: ToolDefinition<{ path: string; content: string }, { bytesWritten: number }> = {
  id: 'fs.write_file',
  description: 'Write a UTF-8 text file (create or overwrite), relative to the project workspace.',
  inputSchema: z.object({ path: z.string().min(1), content: z.string() }),
  outputSchema: z.object({ bytesWritten: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: true,
  timeoutMs: 5000,
  async exec(input, ctx) {
    if (ctx.workspaceDir === undefined) return err(ErrorCode.INVALID_INPUT, 'fs.write_file requires a workspace');
    const resolved = resolveInWorkspace(ctx.workspaceDir, input.path);
    if (!resolved.ok) return resolved;
    try {
      await writeFile(resolved.data, input.content, 'utf8');
      return ok({ bytesWritten: Buffer.byteLength(input.content, 'utf8') });
    } catch (e) {
      return fsError('write', input.path, e);
    }
  },
};
