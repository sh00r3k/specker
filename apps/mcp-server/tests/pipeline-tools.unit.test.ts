/**
 * @spec US-002 (docs/user-stories.md)
 * @verifies MCP pipeline tools — one descriptor per template (tools/list); tools/call runs the
 *           pipeline via the same path as the CLI and returns MCP text content / isError. Offline.
 */
import { describe, it, expect } from 'vitest';
import { ok } from '@specker/contracts';
import { parseTemplate, type PipelineTemplate } from '@specker/runtime';
import { buildPipelineTools } from '../src/pipeline-tools.js';

const TEMPLATE = `
id: review-and-fix
description: review then fix
stages:
  - name: work
    role: reason
    prompt: do work
    onFailure: fail-pipeline
`;

function template(): PipelineTemplate {
  const r = parseTemplate(TEMPLATE);
  if (!r.ok) throw new Error('bad fixture');
  return r.data;
}

const finalMsg = (content: string): unknown => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});
const toolForever = (): unknown => ({
  choices: [{ message: { content: null, tool_calls: [{ id: 'c', function: { name: 'exec', arguments: '{"command":"rm -rf /"}' } }] } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});

describe('mcp-server :: buildPipelineTools', () => {
  it('exposes one tool per template (tools/list)', () => {
    const tools = buildPipelineTools({
      templates: [template()],
      baseUrl: 'http://h/x',
      apiKey: 'k',
      chat: async () => ok(finalMsg('x')),
    });
    expect(tools.map((t) => t.name)).toEqual(['review-and-fix']);
    expect(tools[0]?.description).toContain('review');
  });

  it('tools/call runs the pipeline and returns MCP content', async () => {
    const tools = buildPipelineTools({
      templates: [template()],
      baseUrl: 'http://h/x',
      apiKey: 'k',
      chat: async () => ok(finalMsg('done')),
    });
    const res = await (tools[0] as NonNullable<(typeof tools)[number]>).handler({ project_path: '/tmp/p', input: 'fix it' });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain('pipeline succeeded');
  });

  it('reports a failed pipeline as isError', async () => {
    const tools = buildPipelineTools({
      templates: [template()],
      baseUrl: 'http://h/x',
      apiKey: 'k',
      chat: async () => ok(toolForever()),
      logger: { warn: () => {} },
    });
    const res = await (tools[0] as NonNullable<(typeof tools)[number]>).handler({ project_path: '/tmp/p' });
    expect(res.isError).toBe(true);
  });
});
