import { resolve, relative, isAbsolute, sep } from 'node:path';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { ToolDefinition, InvocationContext } from '../registry.js';

function inWorkspace(workspaceDir: string, p: string): Result<string> {
  const abs = resolve(workspaceDir, p);
  const rel = relative(workspaceDir, abs);
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
    return err(ErrorCode.TOOL_DENIED, `path escapes the workspace: ${p}`);
  }
  return ok(abs);
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage']);

async function walk(absRoot: string, rel = ''): Promise<string[]> {
  const entries = await readdir(resolve(absRoot, rel), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const ent of entries) {
    if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
    const childRel = rel === '' ? ent.name : `${rel}/${ent.name}`;
    if (ent.isDirectory()) out.push(...(await walk(absRoot, childRel)));
    else if (ent.isFile()) out.push(childRel);
  }
  return out;
}

// ── glob ─────────────────────────────────────────────────────────────────────
export const globTool: ToolDefinition<{ pattern: string }, { files: string[] }> = {
  id: 'glob',
  description: 'List workspace files matching a glob (supports * and **). Skips node_modules/.git/dist.',
  inputSchema: z.object({ pattern: z.string().min(1) }),
  outputSchema: z.object({ files: z.array(z.string()) }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: 10_000,
  async exec(input, ctx: InvocationContext) {
    if (ctx.workspaceDir === undefined) return err(ErrorCode.INVALID_INPUT, 'glob requires a workspace');
    const re = globToRegExp(input.pattern);
    const all = await walk(ctx.workspaceDir);
    return ok({ files: all.filter((f) => re.test(f)).sort() });
  },
};

// ── grep ─────────────────────────────────────────────────────────────────────
interface GrepHit {
  file: string;
  line: number;
  text: string;
}
export const grepTool: ToolDefinition<{ pattern: string; glob?: string }, { hits: GrepHit[] }> = {
  id: 'grep',
  description: 'Search workspace file contents for a regex; optionally restrict files by a glob.',
  inputSchema: z.object({ pattern: z.string().min(1), glob: z.string().optional() }),
  outputSchema: z.object({ hits: z.array(z.object({ file: z.string(), line: z.number(), text: z.string() })) }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: false,
  timeoutMs: 15_000,
  async exec(input, ctx: InvocationContext) {
    if (ctx.workspaceDir === undefined) return err(ErrorCode.INVALID_INPUT, 'grep requires a workspace');
    let re: RegExp;
    try {
      re = new RegExp(input.pattern);
    } catch (e) {
      return err(ErrorCode.INVALID_INPUT, `invalid regex: ${e instanceof Error ? e.message : String(e)}`);
    }
    const fileRe = input.glob !== undefined ? globToRegExp(input.glob) : undefined;
    const files = (await walk(ctx.workspaceDir)).filter((f) => fileRe === undefined || fileRe.test(f));
    const hits: GrepHit[] = [];
    for (const f of files) {
      let content: string;
      try {
        content = await readFile(resolve(ctx.workspaceDir, f), 'utf8');
      } catch {
        continue;
      }
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const text = lines[i] as string;
        if (re.test(text)) hits.push({ file: f, line: i + 1, text: text.slice(0, 400) });
        if (hits.length >= 1000) return ok({ hits });
      }
    }
    return ok({ hits });
  },
};

// ── fs.edit_file ───────────────────────────────────────────────────────────────
export const editFileTool: ToolDefinition<{ path: string; oldString: string; newString: string }, { replaced: number }> = {
  id: 'fs.edit_file',
  description: 'Replace an exact substring in a workspace file. Errors if oldString is absent or not unique.',
  inputSchema: z.object({ path: z.string().min(1), oldString: z.string().min(1), newString: z.string() }),
  outputSchema: z.object({ replaced: z.number() }),
  requiresWorkspace: true,
  sandboxLevel: 'workspace-bound',
  sideEffecting: true,
  timeoutMs: 5_000,
  async exec(input, ctx: InvocationContext) {
    if (ctx.workspaceDir === undefined) return err(ErrorCode.INVALID_INPUT, 'fs.edit_file requires a workspace');
    const resolved = inWorkspace(ctx.workspaceDir, input.path);
    if (!resolved.ok) return resolved;
    let content: string;
    try {
      content = await readFile(resolved.data, 'utf8');
    } catch (e) {
      return err(ErrorCode.INTERNAL, `read failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    const occurrences = content.split(input.oldString).length - 1;
    if (occurrences === 0) return err(ErrorCode.INVALID_INPUT, 'oldString not found in file');
    if (occurrences > 1) return err(ErrorCode.INVALID_INPUT, `oldString is not unique (${occurrences} matches)`);
    try {
      await writeFile(resolved.data, content.replace(input.oldString, input.newString), 'utf8');
      return ok({ replaced: 1 });
    } catch (e) {
      return err(ErrorCode.INTERNAL, `write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
};
