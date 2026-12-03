import { ok, type Result } from '@specker/contracts';
import type { GpuSessionId, StageRunId } from '@specker/contracts';
import type { Dispatcher, PendingOnGpuStage, GpuSessionStore, CapsuleFreezer } from './types.js';

export interface DispatcherDeps {
  readonly store: GpuSessionStore;
  readonly capsule: Pick<CapsuleFreezer, 'checkStaleness'>;
}

/**
 * Pulls pending on-gpu stages and dispatches them into the active session (Cap 1.4.2, FIFO +
 * per-pipeline batching). Eligibility is DB-derived (status='queued' AND execution_mode='on-gpu' AND
 * gpu_session_id IS NULL) via the store, so `enqueue` is a no-op marker. Per-stage isolation
 * (DL-0021 #7): one stage's staleness or bind error never aborts the sweep. Never throws (CR-4).
 */
export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  return {
    async enqueue(_stageRunId: StageRunId): Promise<Result<void>> {
      // The pending pool is read from the DB on every sweep, so there is no in-memory queue to push to.
      return ok(undefined);
    },

    async dispatchPending(sessionId: GpuSessionId): Promise<Result<number>> {
      const pending = await deps.store.listPendingOnGpuStages();
      if (!pending.ok) return pending;
      const fifo = [...pending.data].sort((a, b) => a.queuedAt.getTime() - b.queuedAt.getTime());

      let dispatched = 0;
      for (const stage of fifo) {
        // ADR-0017 staleness gate: a drifted capsule stays queued (re-freeze is a separate concern).
        const staleness = await deps.capsule.checkStaleness(stage.stageRunId);
        if (!staleness.ok || !staleness.data.fresh) continue;
        const bound = await deps.store.bindStageToSession(stage.stageRunId, sessionId);
        if (bound.ok) dispatched++;
        // bind error → per-stage isolation (DL-0021 #7): skip this stage, keep draining the rest.
      }
      return ok(dispatched);
    },

    async listPending(): Promise<Result<PendingOnGpuStage[]>> {
      return deps.store.listPendingOnGpuStages();
    },
  };
}
