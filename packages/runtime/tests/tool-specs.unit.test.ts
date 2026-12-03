import { describe, test, expect } from 'vitest';
import type { Result } from '@specker/contracts';
import { createChat } from '../src/chat.js';
import { buildDefaultToolSpecs, toWireToolName } from '../src/registry-helper.js';

/**
 * Guards B1: the registry's tools must actually be advertised to the model, and the model's
 * tool-call (wire name) must map back to the real registry id. The pre-existing fake-transport
 * tests missed this because they fabricated tool_calls without ever inspecting the request body.
 */
describe('buildDefaultToolSpecs', () => {
  const specs = buildDefaultToolSpecs();

  test('covers the native tools and sanitizes dotted ids to OpenAI-legal names', () => {
    expect(Object.keys(specs)).toEqual(
      expect.arrayContaining(['fs.write_file', 'fs.read_file', 'glob', 'grep', 'exec', 'git.commit']),
    );
    expect(specs['fs.write_file']?.name).toBe('fs_write_file');
    expect(toWireToolName('git.commit')).toBe('git_commit');
    for (const s of Object.values(specs)) {
      expect(s.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
  });

  test('parameters are a JSON-Schema object derived from the Zod inputSchema', () => {
    const p = specs['fs.write_file']?.parameters as Record<string, unknown>;
    expect(p['type']).toBe('object');
    expect(p['$schema']).toBeUndefined();
    expect((p['properties'] as Record<string, unknown>)['path']).toBeDefined();
    expect((p['properties'] as Record<string, unknown>)['content']).toBeDefined();
  });
});

describe('createChat tool wiring', () => {
  test('sends tools + tool_choice and maps the wire tool name back to the registry id', async () => {
    let captured: Record<string, unknown> | undefined;
    const fakeChat = async (args: { body: unknown }): Promise<Result<unknown>> => {
      captured = args.body as Record<string, unknown>;
      return {
        ok: true,
        data: {
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: 'c1', function: { name: 'fs_write_file', arguments: '{"path":"docs/x.md","content":"hi"}' } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        },
      };
    };

    const chat = createChat({
      modelMap: { reason: { model: 'm', baseUrl: 'http://x' } },
      apiKey: 'k',
      toolSpecs: buildDefaultToolSpecs(),
      chat: fakeChat as never,
    });

    const res = await chat({ llmRole: 'reason', tools: ['fs.write_file'], messages: [{ role: 'user', content: 'go' }] });

    // request body actually advertised the tool
    const toolsSent = captured?.['tools'] as Array<{ function: { name: string } }> | undefined;
    expect(toolsSent?.[0]?.function.name).toBe('fs_write_file');
    expect(captured?.['tool_choice']).toBe('auto');

    // response wire name mapped back to the real registry id
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.toolCalls[0]?.name).toBe('fs.write_file');
  });

  test('omits tools + tool_choice when the stage lists none', async () => {
    let captured: Record<string, unknown> | undefined;
    const fakeChat = async (args: { body: unknown }): Promise<Result<unknown>> => {
      captured = args.body as Record<string, unknown>;
      return { ok: true, data: { choices: [{ message: { content: 'done' } }], usage: {} } };
    };
    const chat = createChat({
      modelMap: { reason: { model: 'm', baseUrl: 'http://x' } },
      apiKey: 'k',
      toolSpecs: buildDefaultToolSpecs(),
      chat: fakeChat as never,
    });
    await chat({ llmRole: 'reason', tools: [], messages: [{ role: 'user', content: 'hi' }] });
    expect(captured?.['tools']).toBeUndefined();
    expect(captured?.['tool_choice']).toBeUndefined();
  });
});
