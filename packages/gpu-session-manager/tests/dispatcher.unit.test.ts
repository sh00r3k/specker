/**
 * @spec BR-407 — dispatch pending on-gpu stages into the active session (FIFO).
 * @spec ADR-0017 — digest match → bind; staleness mismatch → skip (stay queued); DL-0021 #7 isolation.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, isOk, type Result } from '@specker/contracts';
import type { GpuSessionId, StageRunId } from '@specker/contracts';
import { createDispatcher } from '../src/dispatcher.js';
import type { GpuSessionStore, PendingOnGpuStage, StalenessResult } from '../src/types.js';

const sess = 'gs-1' as GpuSessionId;
const pending = (name: string, t: number): PendingOnGpuStage => ({
  stageRunId: `sr-${name}` as StageRunId,
  stageName: name,
  pipelineRunId: 'pr-1',
  queuedAt: new Date(t),
});

function storeOf(
  list: PendingOnGpuStage[],
  bind: (id: StageRunId) => Result<void> = () => ok(undefined),
): { store: GpuSessionStore; bound: StageRunId[] } {
  const bound: StageRunId[] = [];
  const store = {
    async listPendingOnGpuStages(): Promise<Result<PendingOnGpuStage[]>> { return ok(list); },
    async bindStageToSession(id: StageRunId): Promise<Result<void>> {
      const r = bind(id);
      if (r.ok) bound.push(id);
      return r;
    },
  } as unknown as GpuSessionStore;
  return { store, bound };
}
const fresh = (fresh: boolean): { checkStaleness: (id: StageRunId) => Promise<Result<StalenessResult>> } => ({
  checkStaleness: async (): Promise<Result<StalenessResult>> => ok({ fresh, staleSources: [] }),
});

describe('gpu-session-manager :: createDispatcher', () => {
  it('binds fresh pending stages FIFO and counts them', async () => {
    const { store, bound } = storeOf([pending('b', 2), pending('a', 1)]);
    const d = createDispatcher({ store, capsule: fresh(true) });
    const r = await d.dispatchPending(sess);
    expect(isOk(r) && r.data).toBe(2);
    expect(bound).toEqual(['sr-a', 'sr-b']); // FIFO by queuedAt
  });

  it('skips a stale capsule (stays queued, not bound)', async () => {
    const { store, bound } = storeOf([pending('a', 1)]);
    const d = createDispatcher({ store, capsule: fresh(false) });
    const r = await d.dispatchPending(sess);
    expect(isOk(r) && r.data).toBe(0);
    expect(bound).toEqual([]);
  });

  it('per-stage isolation: a bind error on one stage does not abort the sweep', async () => {
    const bindFn = vi.fn((id: StageRunId) => (id === ('sr-a' as StageRunId) ? err(ErrorCode.INTERNAL, 'db') : ok(undefined)));
    const { store, bound } = storeOf([pending('a', 1), pending('b', 2)], bindFn);
    const d = createDispatcher({ store, capsule: fresh(true) });
    const r = await d.dispatchPending(sess);
    expect(isOk(r) && r.data).toBe(1); // only b dispatched
    expect(bound).toEqual(['sr-b']);
  });

  it('enqueue is a no-op (pool is DB-derived)', async () => {
    const { store } = storeOf([]);
    const d = createDispatcher({ store, capsule: fresh(true) });
    expect(isOk(await d.enqueue('sr-x' as StageRunId))).toBe(true);
  });
});
