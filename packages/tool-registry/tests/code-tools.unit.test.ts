/**
 * @spec US-008 (docs/user-stories.md)
 * @verifies Native code tools — glob (* / **), grep (regex over contents, optional glob filter),
 *           fs.edit_file (unique exact substring replace), all workspace-confined.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { globTool, grepTool, editFileTool } from '../src/tools/code.js';

let ws: string;
beforeEach(async () => {
  ws = await mkdtemp(join(tmpdir(), 'specker-code-'));
  await mkdir(join(ws, 'src'), { recursive: true });
  await writeFile(join(ws, 'src', 'a.ts'), 'export const a = 1;\nconst secret = 2;\n');
  await writeFile(join(ws, 'src', 'b.ts'), 'export const b = 3;\n');
  await writeFile(join(ws, 'readme.md'), '# hello\n');
});
afterEach(async () => {
  await rm(ws, { recursive: true, force: true });
});

describe('tools :: glob', () => {
  it('matches **/*.ts recursively', async () => {
    const r = await globTool.exec({ pattern: '**/*.ts' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.files).toEqual(['src/a.ts', 'src/b.ts']);
  });
  it('matches *.md at the root only', async () => {
    const r = await globTool.exec({ pattern: '*.md' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.files).toEqual(['readme.md']);
  });
});

describe('tools :: grep', () => {
  it('returns matching lines with file + line number', async () => {
    const r = await grepTool.exec({ pattern: 'secret' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.hits).toHaveLength(1);
      expect(r.data.hits[0]?.file).toBe('src/a.ts');
      expect(r.data.hits[0]?.line).toBe(2);
    }
  });
  it('restricts the search by a glob', async () => {
    const r = await grepTool.exec({ pattern: 'export', glob: '**/b.ts' }, { workspaceDir: ws });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.hits.every((h) => h.file === 'src/b.ts')).toBe(true);
  });
  it('invalid regex → INVALID_INPUT', async () => {
    const r = await grepTool.exec({ pattern: '[unterminated' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
});

describe('tools :: fs.edit_file', () => {
  it('replaces a unique substring', async () => {
    const r = await editFileTool.exec(
      { path: 'src/b.ts', oldString: 'const b = 3', newString: 'const b = 99' },
      { workspaceDir: ws },
    );
    expect(isOk(r)).toBe(true);
    const check = await grepTool.exec({ pattern: 'b = 99', glob: '**/b.ts' }, { workspaceDir: ws });
    if (isOk(check)) expect(check.data.hits).toHaveLength(1);
  });
  it('absent oldString → INVALID_INPUT', async () => {
    const r = await editFileTool.exec({ path: 'src/b.ts', oldString: 'nope', newString: 'x' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
  });
  it('non-unique oldString → INVALID_INPUT', async () => {
    await writeFile(join(ws, 'dup.ts'), 'x\nx\n');
    const r = await editFileTool.exec({ path: 'dup.ts', oldString: 'x', newString: 'y' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
  it('path escape → TOOL_DENIED', async () => {
    const r = await editFileTool.exec({ path: '../x', oldString: 'a', newString: 'b' }, { workspaceDir: ws });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
  });
});
