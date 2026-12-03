/**
 * @spec BR-203 (docs/business-rules.md)
 * @spec SR-2 (docs/constitution.md)
 * @verifies buildSecretScrubber — env secret values (LLM key, REST token) are replaced by
 *           [SECRET:<KEY>] markers before a tool input is persisted (BR-203), even when embedded.
 */
import { describe, it, expect } from 'vitest';
import { buildSecretScrubber } from '../src/secrets.js';
import { createTelemetryCollector } from '../src/telemetry.js';

describe('runtime :: buildSecretScrubber', () => {
  it('replaces the LLM key embedded in a tool input', () => {
    const sampleKey = 'fake-llm-key';
    const scrub = buildSecretScrubber({ LLM_API_KEY: sampleKey });
    const out = scrub({ command: `curl -H "Authorization: Bearer ${sampleKey}" x` }) as { command: string };
    expect(out.command).toBe('curl -H "Authorization: Bearer [SECRET:LLM_API_KEY]" x');
  });

  it('scrubs the REST token too, nested in objects/arrays', () => {
    const scrub = buildSecretScrubber({ REST_API_AUTH_TOKEN: 'tok-xyz' });
    const out = scrub({ args: ['--token', 'tok-xyz'], meta: { t: 'tok-xyz' } });
    expect(JSON.stringify(out)).not.toContain('tok-xyz');
    expect(JSON.stringify(out)).toContain('[SECRET:REST_API_AUTH_TOKEN]');
  });

  it('is a no-op when no secrets are set (identity)', () => {
    const scrub = buildSecretScrubber({});
    expect(scrub({ a: 1, b: 'hello' })).toEqual({ a: 1, b: 'hello' });
  });

  it('wires into the telemetry collector — persisted tool input is scrubbed', () => {
    const c = createTelemetryCollector({ scrubInput: buildSecretScrubber({ LLM_API_KEY: 'ghp_abc' }) });
    c.setStage('s');
    c.recordTool({ toolId: 'exec', input: { command: 'echo ghp_abc' }, output: '', status: 'succeeded', durationMs: 1 });
    expect(JSON.stringify(c.toolInvocations[0]?.input)).toContain('[SECRET:LLM_API_KEY]');
    expect(JSON.stringify(c.toolInvocations[0]?.input)).not.toContain('ghp_abc');
  });
});
