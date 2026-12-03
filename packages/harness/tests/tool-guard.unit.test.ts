/**
 * @spec BR-405 BR-406 (docs/business-rules.md)
 * @spec ADR-0011
 * @verifies Tool guard — exactly-once dedup for side-effecting tools (BR-405) and a per-tool
 *           circuit breaker (BR-406): open after N consecutive failures, half-open after cooldown.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, isOk, isErr } from '@specker/contracts';
import { createToolGuard } from '../src/tool-guard.js';

describe('harness :: createToolGuard', () => {
  it('BR-405: a side-effecting tool runs once; the same call returns the cached result', async () => {
    const invoke = vi.fn(async () => ok({ pushed: true }));
    const events: unknown[] = [];
    const guard = createToolGuard({
      invoke,
      isSideEffecting: () => true,
      logger: { warn: (e) => events.push(e) },
    });
    const a = await guard('git.commit', { message: 'm' });
    const b = await guard('git.commit', { message: 'm' });
    expect(isOk(a) && isOk(b)).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual(expect.objectContaining({ event: 'tool.retry.deduped', toolId: 'git.commit' }));
  });

  it('does NOT dedup read-only tools', async () => {
    const invoke = vi.fn(async () => ok('data'));
    const guard = createToolGuard({ invoke, isSideEffecting: () => false });
    await guard('fs.read_file', { path: 'a' });
    await guard('fs.read_file', { path: 'a' });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('dedups per (toolId, args) — different args run again', async () => {
    const invoke = vi.fn(async () => ok('x'));
    const guard = createToolGuard({ invoke, isSideEffecting: () => true });
    await guard('exec', { command: 'a' });
    await guard('exec', { command: 'b' });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('BR-406: opens the circuit after N consecutive failures, then fails fast', async () => {
    const invoke = vi.fn(async () => err(ErrorCode.LLM_RATE_LIMIT, '429'));
    let clock = 1000;
    const events: unknown[] = [];
    const guard = createToolGuard({
      invoke,
      isSideEffecting: () => false,
      breakerThreshold: 3,
      breakerCooldownMs: 5000,
      now: () => clock,
      logger: { warn: (e) => events.push(e) },
    });
    for (let i = 0; i < 3; i++) await guard('flaky', {});
    expect(invoke).toHaveBeenCalledTimes(3);
    // circuit now open → next call fails fast without invoking
    const fast = await guard('flaky', {});
    expect(isErr(fast)).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(events).toContainEqual(expect.objectContaining({ event: 'tool.breaker.opened', toolId: 'flaky' }));
  });

  it('BR-406: after cooldown the breaker allows a probe again', async () => {
    const invoke = vi.fn(async () => err(ErrorCode.TIMEOUT, 't'));
    let clock = 0;
    const guard = createToolGuard({
      invoke,
      isSideEffecting: () => false,
      breakerThreshold: 2,
      breakerCooldownMs: 1000,
      now: () => clock,
    });
    await guard('x', {});
    await guard('x', {}); // opens at clock=0, openUntil=1000
    clock = 500;
    await guard('x', {}); // still open → no invoke
    expect(invoke).toHaveBeenCalledTimes(2);
    clock = 1500; // past cooldown
    await guard('x', {}); // probe → invokes
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('BR-406: input-level errors (INVALID_INPUT) never open the breaker', async () => {
    // A weak model probing a directory / missing file returns INVALID_INPUT each time — that is
    // model-correctable, not infra flakiness, so the tool must stay usable (regression: spec-init
    // qwen3-coder read a directory → EISDIR×N → breaker opened → stage failed).
    const invoke = vi.fn(async () => err(ErrorCode.INVALID_INPUT, "'docs/' is a directory"));
    const events: unknown[] = [];
    const guard = createToolGuard({
      invoke,
      isSideEffecting: () => false,
      breakerThreshold: 3,
      now: () => 0,
      logger: { warn: (e) => events.push(e) },
    });
    for (let i = 0; i < 6; i++) await guard('fs.read_file', { path: 'docs/' });
    expect(invoke).toHaveBeenCalledTimes(6); // never fast-failed
    expect(events).not.toContainEqual(expect.objectContaining({ event: 'tool.breaker.opened' }));
  });

  it('TOOL_DENIED does not open the breaker either', async () => {
    const invoke = vi.fn(async () => err(ErrorCode.TOOL_DENIED, 'denied'));
    const guard = createToolGuard({ invoke, isSideEffecting: () => false, breakerThreshold: 2, now: () => 0 });
    for (let i = 0; i < 4; i++) await guard('exec', { command: 'x' });
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it('a success resets the failure count', async () => {
    let fail = true;
    const invoke = vi.fn(async () => (fail ? err(ErrorCode.TIMEOUT, 't') : ok('ok')));
    const guard = createToolGuard({ invoke, isSideEffecting: () => false, breakerThreshold: 2, now: () => 0 });
    await guard('x', {}); // fail (1)
    fail = false;
    await guard('x', {}); // success → reset
    fail = true;
    await guard('x', {}); // fail (1 again, not 2) → not open
    const r = await guard('x', {}); // fail (2) → opens now, but this call still invoked
    expect(invoke).toHaveBeenCalledTimes(4);
  });
});
