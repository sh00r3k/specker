/**
 * @spec US-005 (docs/user-stories.md)
 * @spec BR-303 (docs/business-rules.md)
 * @verifies Runtime chat wiring — OpenAI response → harness ChatTurn adapter (defensive, LR-3),
 *           and createChat (router → body → HTTP → adapter) with an injected fake transport.
 */
import { describe, it, expect } from 'vitest';
import { ok, err, ErrorCode, isOk, isErr, type Result } from '@specker/contracts';
import { toChatTurn, createChat } from '../src/chat.js';

const MODEL_MAP = { reason: { model: 'qwen', baseUrl: 'http://host/x' } };

describe('runtime :: toChatTurn (OpenAI → ChatTurn adapter)', () => {
  it('maps a content-only response', () => {
    const r = toChatTurn({
      choices: [{ message: { content: 'hello' } }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.content).toBe('hello');
      expect(r.data.toolCalls).toEqual([]);
      expect(r.data.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
    }
  });

  it('parses tool_calls with JSON arguments', () => {
    const r = toChatTurn({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'fs.read', arguments: '{"path":"a.ts"}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 5 },
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.content).toBeNull();
      expect(r.data.toolCalls).toEqual([{ id: 'c1', name: 'fs.read', args: { path: 'a.ts' } }]);
    }
  });

  it('rejects a non-object / choiceless response → LLM_INVALID_OUTPUT', () => {
    expect(isErr(toChatTurn(null))).toBe(true);
    const r = toChatTurn({ choices: [] });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.LLM_INVALID_OUTPUT);
  });

  it('rejects a tool_call with non-JSON arguments → LLM_INVALID_OUTPUT', () => {
    const r = toChatTurn({
      choices: [{ message: { tool_calls: [{ id: 'x', function: { name: 'exec', arguments: 'not json' } }] } }],
    });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.LLM_INVALID_OUTPUT);
  });

  it('defaults missing usage to zeros', () => {
    const r = toChatTurn({ choices: [{ message: { content: 'x' } }] });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });
});

describe('runtime :: createChat', () => {
  it('routes, calls the transport, and returns a ChatTurn', async () => {
    const seen: Array<{ baseUrl: string; body: unknown }> = [];
    const fakeChat = async (args: { baseUrl: string; apiKey: string; body: unknown }): Promise<Result<unknown>> => {
      seen.push({ baseUrl: args.baseUrl, body: args.body });
      return ok({ choices: [{ message: { content: 'routed-ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    };
    const chat = createChat({ modelMap: MODEL_MAP, apiKey: 'k', chat: fakeChat });
    const r = await chat({ messages: [{ role: 'user', content: 'hi' }], tools: [], llmRole: 'reason' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.content).toBe('routed-ok');
    expect(seen[0]?.baseUrl).toBe('http://host/x');
    expect((seen[0]?.body as { model?: string }).model).toBe('qwen');
  });

  it('includes tool specs in the request body when the stage exposes tools', async () => {
    let sentBody: { tools?: unknown[] } = {};
    const fakeChat = async (args: { body: unknown }): Promise<Result<unknown>> => {
      sentBody = args.body as { tools?: unknown[] };
      return ok({ choices: [{ message: { content: 'x' } }] });
    };
    const chat = createChat({
      modelMap: MODEL_MAP,
      apiKey: 'k',
      chat: fakeChat,
      toolSpecs: { 'fs.read': { name: 'fs.read', description: 'read a file', parameters: { type: 'object' } } },
    });
    await chat({ messages: [], tools: ['fs.read'], llmRole: 'reason' });
    expect(Array.isArray(sentBody.tools)).toBe(true);
    expect(sentBody.tools).toHaveLength(1);
  });

  it('propagates a transport error', async () => {
    const fakeChat = async (): Promise<Result<unknown>> => err(ErrorCode.LLM_RATE_LIMIT, '429');
    const chat = createChat({ modelMap: MODEL_MAP, apiKey: 'k', chat: fakeChat });
    const r = await chat({ messages: [], tools: [], llmRole: 'reason' });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.LLM_RATE_LIMIT);
  });
});
