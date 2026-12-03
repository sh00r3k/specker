/**
 * @spec LR-5 (docs/constitution.md)
 * @verifies Structured logger emits one JSON line per call carrying the closed-taxonomy `event`
 *           field, across info/warn/error, plus the toWarnSink adapter for loose emitters.
 */
import { describe, it, expect } from 'vitest';
import { createLogger, toWarnSink } from '../src/logger.js';

function capture(): { stream: { write(c: string): void }; lines: string[] } {
  const lines: string[] = [];
  return { stream: { write: (c: string) => void lines.push(c) }, lines };
}

describe('observability :: createLogger', () => {
  it('emits a JSON line with the event + payload fields', () => {
    const c = capture();
    createLogger({ stream: c.stream }).info({ event: 'llm.routing.fallback', requested: 'magic', used: 'reason' });
    expect(c.lines).toHaveLength(1);
    const parsed = JSON.parse(c.lines[0] as string) as Record<string, unknown>;
    expect(parsed.event).toBe('llm.routing.fallback');
    expect(parsed.requested).toBe('magic');
  });

  it('supports warn and error', () => {
    const c = capture();
    const log = createLogger({ stream: c.stream, level: 'info' });
    log.warn({ event: 'tool.breaker.opened', toolId: 'exec', failureCount: 5 });
    log.error({ event: 'tool.denied', toolId: 'exec', pattern: 'rm -rf' }, 'denied', new Error('x'));
    expect(c.lines).toHaveLength(2);
    expect((JSON.parse(c.lines[0] as string) as { event: string }).event).toBe('tool.breaker.opened');
    expect((JSON.parse(c.lines[1] as string) as { event: string }).event).toBe('tool.denied');
  });

  it('toWarnSink forwards bare taxonomy objects', () => {
    const c = capture();
    const sink = toWarnSink(createLogger({ stream: c.stream }));
    sink.warn({ event: 'tool.denied', toolId: 'exec', pattern: 'rm -rf' });
    expect((JSON.parse(c.lines[0] as string) as { event: string }).event).toBe('tool.denied');
  });
});
