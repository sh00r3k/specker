/**
 * @spec US-001 US-008 (docs/user-stories.md)
 * @spec BR-404 (docs/business-rules.md)
 * @verifies Harness stage executor (ADR-0008): bounded reason loop with budgets + anti-spin,
 *           deny-checked tool dispatch, single-call classify, and Result-typed errors (never throws).
 */
import { describe, it, expect, vi } from 'vitest';
import { isOk, isErr, ok, err, ErrorCode, type Result } from '@specker/contracts';
import {
  createStageExecutor,
  type ChatTurn,
  type ChatRequest,
  type StageExecInput,
  type StageExecutorDeps,
} from '../src/stage-executor.js';

const BUDGET = { maxIterations: 12, maxToolCalls: 25, maxStageTokens: 100_000, timeoutMs: 60_000 };

function finalTurn(content: string): ChatTurn {
  return { content, toolCalls: [], usage: { promptTokens: 5, completionTokens: 3 } };
}
function toolTurn(name: string, args: unknown, id = 'tc1'): ChatTurn {
  return { content: null, toolCalls: [{ id, name, args }], usage: { promptTokens: 5, completionTokens: 5 } };
}

/** Returns the next scripted turn each call; repeats the last one once exhausted. */
function scriptChat(turns: Array<Result<ChatTurn>>): StageExecutorDeps['chat'] & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  let i = 0;
  const fn = async (req: ChatRequest): Promise<Result<ChatTurn>> => {
    calls.push(req);
    const turn = turns[Math.min(i, turns.length - 1)];
    i++;
    return turn ?? ok(finalTurn(''));
  };
  return Object.assign(fn, { calls });
}

function baseDeps(over: Partial<StageExecutorDeps> = {}): StageExecutorDeps {
  return {
    chat: scriptChat([ok(finalTurn('done'))]),
    invokeTool: async () => ok('tool-result'),
    isDenied: () => ({ denied: false }),
    ...over,
  };
}

function reasonInput(over: Partial<StageExecInput> = {}): StageExecInput {
  return {
    stageRole: 'reason',
    llmRole: 'reason',
    systemPrompt: 'you are a worker',
    history: [{ role: 'user', content: 'do the thing' }],
    tools: ['fs.read', 'exec'],
    budget: BUDGET,
    ...over,
  };
}

describe('harness :: createStageExecutor', () => {
  it('reason: returns the final answer when the model emits no tool calls', async () => {
    const exec = createStageExecutor(baseDeps());
    const r = await exec.execute(reasonInput());
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.content).toBe('done');
      expect(r.data.iterations).toBe(1);
      expect(r.data.toolCalls).toBe(0);
    }
  });

  it('reason: dispatches a tool call, then finishes', async () => {
    const invokeTool = vi.fn(async () => ok({ bytes: 42 }));
    const chat = scriptChat([ok(toolTurn('fs.read', { path: 'a.ts' })), ok(finalTurn('read it'))]);
    const exec = createStageExecutor(baseDeps({ chat, invokeTool }));
    const r = await exec.execute(reasonInput());
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.content).toBe('read it');
      expect(r.data.toolCalls).toBe(1);
    }
    expect(invokeTool).toHaveBeenCalledWith('fs.read', { path: 'a.ts' });
  });

  it('reason: a denied command is NOT executed; the model gets a DENIED tool result', async () => {
    const invokeTool = vi.fn(async () => ok('should not run'));
    const chat = scriptChat([ok(toolTurn('exec', { command: 'rm -rf /' })), ok(finalTurn('ok then'))]);
    const exec = createStageExecutor(
      baseDeps({ chat, invokeTool, isDenied: (cmd) => ({ denied: cmd.includes('rm -rf'), pattern: 'rm -rf' }) }),
    );
    const r = await exec.execute(reasonInput());
    expect(isOk(r)).toBe(true);
    expect(invokeTool).not.toHaveBeenCalled();
    const toolMsg = chat.calls.at(-1)?.messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('DENIED');
  });

  it('reason: a tool error Result is fed back to the model and the loop continues', async () => {
    const invokeTool = vi.fn(async () => err(ErrorCode.TIMEOUT, 'too slow'));
    const chat = scriptChat([ok(toolTurn('exec', { command: 'sleep 9' })), ok(finalTurn('recovered'))]);
    const exec = createStageExecutor(baseDeps({ chat, invokeTool }));
    const r = await exec.execute(reasonInput());
    expect(isOk(r)).toBe(true);
    const toolMsg = chat.calls.at(-1)?.messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('ERROR');
  });

  it('reason: stops with a budget error when maxIterations is exhausted (BR-404)', async () => {
    // model never stops calling distinct tools → iteration budget trips
    let n = 0;
    const chat: StageExecutorDeps['chat'] = async () => ok(toolTurn('fs.read', { path: `f${n++}.ts` }));
    const exec = createStageExecutor(baseDeps({ chat }));
    const r = await exec.execute(reasonInput({ budget: { ...BUDGET, maxIterations: 3 } }));
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect((r.details as { reason?: string }).reason).toBe('budget_exceeded');
  });

  it('reason: trips loop_stall when the same tool+args repeats (anti-spin, BR-404)', async () => {
    const invokeTool = vi.fn(async () => ok('same'));
    const chat: StageExecutorDeps['chat'] = async () => ok(toolTurn('exec', { foo: 'bar' }));
    const exec = createStageExecutor(baseDeps({ chat, invokeTool }));
    const r = await exec.execute(reasonInput());
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect((r.details as { reason?: string }).reason).toBe('loop_stall');
    expect(invokeTool.mock.calls.length).toBeLessThan(3);
  });

  it('reason: propagates an LLM error Result', async () => {
    const chat = scriptChat([err(ErrorCode.LLM_BACKEND_UNAVAILABLE, 'down')]);
    const exec = createStageExecutor(baseDeps({ chat }));
    const r = await exec.execute(reasonInput());
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
  });

  it('classify: makes a single call and returns content (no tools)', async () => {
    const chat = scriptChat([ok(finalTurn('category-A'))]);
    const exec = createStageExecutor(baseDeps({ chat }));
    const r = await exec.execute(reasonInput({ stageRole: 'classify', llmRole: 'classify' }));
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.content).toBe('category-A');
    expect(chat.calls[0]?.tools).toEqual([]);
  });

  it('unsupported stage role → err(INVALID_INPUT)', async () => {
    const exec = createStageExecutor(baseDeps());
    const r = await exec.execute(reasonInput({ stageRole: 'embed' }));
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
});
