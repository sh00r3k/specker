/**
 * @spec US-008 (docs/user-stories.md)
 * @verifies Tool Registry register/list/invoke — Zod input validation, per-tool timeout,
 *           workspace gating, and Result-typed errors that never throw across the boundary (CR-4).
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { isOk, isErr, ok, err, ErrorCode } from '@specker/contracts';
import { createToolRegistry, type ToolDefinition } from '../src/registry.js';

function makeTool(
  overrides: Partial<ToolDefinition<{ x: number }, number>> = {},
): ToolDefinition<{ x: number }, number> {
  return {
    id: 'double',
    description: 'doubles x',
    inputSchema: z.object({ x: z.number() }),
    outputSchema: z.number(),
    requiresWorkspace: false,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs: 1000,
    async exec(input) {
      return ok(input.x * 2);
    },
    ...overrides,
  };
}

describe('tool-registry :: createToolRegistry', () => {
  it('registers and lists a tool as a summary (no exec / schemas)', () => {
    const reg = createToolRegistry();
    reg.register(makeTool());
    const list = reg.list();
    expect(list.map((t) => t.id)).toEqual(['double']);
    expect(list.some((t) => 'exec' in t || 'inputSchema' in t)).toBe(false);
  });

  it('has() reflects registration', () => {
    const reg = createToolRegistry();
    expect(reg.has('double')).toBe(false);
    reg.register(makeTool());
    expect(reg.has('double')).toBe(true);
  });

  it('throws on duplicate registration', () => {
    const reg = createToolRegistry();
    reg.register(makeTool());
    expect(() => reg.register(makeTool())).toThrow();
  });

  it('invokes with valid input → ok(result)', async () => {
    const reg = createToolRegistry();
    reg.register(makeTool());
    const r = await reg.invoke('double', { x: 21 }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data).toBe(42);
  });

  it('unknown tool → err(INVALID_INPUT)', async () => {
    const reg = createToolRegistry();
    const r = await reg.invoke('nope', {}, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('invalid input (Zod fail) → err(INVALID_INPUT)', async () => {
    const reg = createToolRegistry();
    reg.register(makeTool());
    const r = await reg.invoke('double', { x: 'nope' }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('requiresWorkspace without a workspaceDir → err(INVALID_INPUT)', async () => {
    const reg = createToolRegistry();
    reg.register(makeTool({ id: 'ws', requiresWorkspace: true }));
    const denied = await reg.invoke('ws', { x: 1 }, {});
    expect(isErr(denied)).toBe(true);
    const allowed = await reg.invoke('ws', { x: 1 }, { workspaceDir: '/tmp/p' });
    expect(isOk(allowed)).toBe(true);
  });

  it('slow tool → err(TIMEOUT)', async () => {
    const reg = createToolRegistry();
    reg.register(
      makeTool({
        id: 'slow',
        timeoutMs: 10,
        async exec(input) {
          await new Promise((res) => setTimeout(res, 200));
          return ok(input.x);
        },
      }),
    );
    const r = await reg.invoke('slow', { x: 1 }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TIMEOUT);
  });

  it('propagates a tool-returned error Result unchanged', async () => {
    const reg = createToolRegistry();
    reg.register(makeTool({ id: 'fails', async exec() { return err(ErrorCode.TOOL_DENIED, 'nope'); } }));
    const r = await reg.invoke('fails', { x: 1 }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
  });

  it('a thrown exec becomes err(INTERNAL) — never throws across the boundary', async () => {
    const reg = createToolRegistry();
    reg.register(makeTool({ id: 'boom', async exec() { throw new Error('kaboom'); } }));
    const r = await reg.invoke('boom', { x: 1 }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INTERNAL);
  });
});
