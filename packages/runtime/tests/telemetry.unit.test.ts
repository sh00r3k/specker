/**
 * @spec BR-302 (docs/business-rules.md)
 * @spec BR-203 (docs/business-rules.md)
 * @verifies Telemetry collector — captures LlmCall + ToolInvocation rows tagged with the current
 *           stage, hashes tool output (sha256, 64 hex), and routes input through the BR-203 scrub seam.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { createTelemetryCollector } from '../src/telemetry.js';

describe('runtime :: createTelemetryCollector', () => {
  it('records an LLM call tagged with the current stage (BR-302)', () => {
    const c = createTelemetryCollector();
    c.setStage('draft_product');
    c.recordLlm({ role: 'reason', model: 'glm', promptTokens: 10, completionTokens: 5, latencyMs: 42, status: 'succeeded' });
    expect(c.llmCalls).toEqual([
      { stageName: 'draft_product', role: 'reason', modelName: 'glm', promptTokens: 10, completionTokens: 5, latencyMs: 42, status: 'succeeded' },
    ]);
  });

  it('records a tool invocation with a 64-hex sha256 output hash', () => {
    const c = createTelemetryCollector();
    c.setStage('work');
    c.recordTool({ toolId: 'fs.write_file', input: { path: 'a.txt', content: 'x' }, output: { bytesWritten: 1 }, status: 'succeeded', durationMs: 3 });
    const [t] = c.toolInvocations;
    expect(t?.toolId).toBe('fs.write_file');
    expect(t?.stageName).toBe('work');
    expect(t?.outputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(t?.outputHash).toBe(createHash('sha256').update(JSON.stringify({ bytesWritten: 1 })).digest('hex'));
  });

  it('hashes undefined output as sha256("") and keeps denyReason for denied calls', () => {
    const c = createTelemetryCollector();
    c.recordTool({ toolId: 'exec', input: { command: 'rm -rf /' }, status: 'denied', durationMs: 0, denyReason: 'rm -rf /' });
    const [t] = c.toolInvocations;
    expect(t?.status).toBe('denied');
    expect(t?.denyReason).toBe('rm -rf /');
    expect(t?.outputHash).toBe(createHash('sha256').update('').digest('hex'));
  });

  it('routes tool input through the BR-203 scrub seam', () => {
    const c = createTelemetryCollector({ scrubInput: () => ({ scrubbed: true }) });
    c.recordTool({ toolId: 'exec', input: { command: 'echo $SECRET' }, output: '', status: 'succeeded', durationMs: 1 });
    expect(c.toolInvocations[0]?.input).toEqual({ scrubbed: true });
  });

  it('re-tags records when the stage changes', () => {
    const c = createTelemetryCollector();
    c.setStage('one');
    c.recordLlm({ role: 'reason', model: 'm', promptTokens: 1, completionTokens: 1, latencyMs: 1, status: 'succeeded' });
    c.setStage('two');
    c.recordLlm({ role: 'reason', model: 'm', promptTokens: 1, completionTokens: 1, latencyMs: 1, status: 'succeeded' });
    expect(c.llmCalls.map((x) => x.stageName)).toEqual(['one', 'two']);
  });
});
