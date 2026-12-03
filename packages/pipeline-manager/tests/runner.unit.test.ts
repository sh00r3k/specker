/**
 * @spec US-001 (docs/user-stories.md)
 * @spec BR-003 (docs/business-rules.md)
 * @verifies Sequential pipeline runner — per-stage retry/backoff, onFailure
 *           (fail-pipeline halts; skip/continue keep going), the succeeded-invariant,
 *           previous-output threading; returns a Result and never throws (CR-4).
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, isOk } from '@specker/contracts';
import { createPipelineRunner, suspend, isSuspend, type StageSpec } from '../src/runner.js';

const retry = (maxAttempts = 1) => ({ maxAttempts, backoffMs: 10, backoffMultiplier: 2 });
const stage = (name: string, over: Partial<StageSpec> = {}): StageSpec => ({
  name,
  retry: retry(),
  onFailure: 'fail-pipeline',
  ...over,
});
const noSleep = async (): Promise<void> => {};

describe('pipeline-manager :: createPipelineRunner', () => {
  it('runs stages in order and succeeds', async () => {
    const seen: string[] = [];
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s) => {
        seen.push(s.name);
        return ok(`${s.name}-out`);
      },
    });
    const r = await runner.run([stage('a'), stage('b'), stage('c')]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('succeeded');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    }
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('retries a failing stage up to maxAttempts, with backoff sleeps, then fails the pipeline', async () => {
    const runStage = vi.fn(async () => err(ErrorCode.TIMEOUT, 'slow'));
    const sleep = vi.fn(async () => {});
    const runner = createPipelineRunner({ runStage, sleep });
    const r = await runner.run([stage('a', { retry: retry(3) })]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('failed');
      expect(r.data.stages[0]?.attempts).toBe(3);
    }
    expect(runStage).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('succeeds on a later retry attempt', async () => {
    let n = 0;
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async () => (++n < 2 ? err(ErrorCode.TIMEOUT, 'x') : ok('done')),
    });
    const r = await runner.run([stage('a', { retry: retry(3) })]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('succeeded');
      expect(r.data.stages[0]?.attempts).toBe(2);
    }
  });

  it('fail-pipeline halts: later stages do not run', async () => {
    const seen: string[] = [];
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s) => {
        seen.push(s.name);
        return s.name === 'b' ? err(ErrorCode.INTERNAL, 'boom') : ok('ok');
      },
    });
    const r = await runner.run([stage('a'), stage('b'), stage('c')]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('failed');
    expect(seen).toEqual(['a', 'b']);
  });

  it('skip: failed skip-stage recorded skipped, pipeline still succeeds', async () => {
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s) => (s.name === 'b' ? err(ErrorCode.INTERNAL, 'x') : ok('ok')),
    });
    const r = await runner.run([stage('a'), stage('b', { onFailure: 'skip' }), stage('c')]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('succeeded');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'skipped', 'succeeded']);
    }
  });

  it('continue: failed continue-stage recorded failed, pipeline still succeeds', async () => {
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s) => (s.name === 'b' ? err(ErrorCode.INTERNAL, 'x') : ok('ok')),
    });
    const r = await runner.run([stage('a'), stage('b', { onFailure: 'continue' }), stage('c')]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('succeeded');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'failed', 'succeeded']);
    }
  });

  // ── BR-407: a stage may suspend the pipeline (Wave 2 on-gpu freeze → pending pool) ──
  it('suspend halts the pipeline as suspended, records suspendedAt, runs no later stage, no retry', async () => {
    const seen: string[] = [];
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s) => {
        seen.push(s.name);
        return s.name === 'b' ? ok(suspend('frozen, awaiting GpuSession')) : ok('ok');
      },
    });
    const r = await runner.run([stage('a'), stage('b', { retry: retry(3) }), stage('c')]);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('suspended');
      expect(r.data.suspendedAt).toBe('b');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'suspended']);
      expect(r.data.stages[1]?.attempts).toBe(1); // suspend is not retried
    }
    expect(seen).toEqual(['a', 'b']); // 'c' never runs
  });

  it('isSuspend distinguishes a suspend signal from ordinary outputs', () => {
    expect(isSuspend(suspend('x'))).toBe(true);
    expect(isSuspend('done')).toBe(false);
    expect(isSuspend({ reason: 'x' })).toBe(false);
    expect(isSuspend(null)).toBe(false);
  });

  it('threads previous stage outputs into later stages', async () => {
    const seenCtx: Array<Record<string, unknown>> = [];
    const runner = createPipelineRunner({
      sleep: noSleep,
      runStage: async (s, ctx) => {
        seenCtx.push({ ...ctx.previousOutputs });
        return ok(`${s.name}-v`);
      },
    });
    await runner.run([stage('a'), stage('b')]);
    expect(seenCtx[0]).toEqual({});
    expect(seenCtx[1]).toEqual({ a: 'a-v' });
  });
});
