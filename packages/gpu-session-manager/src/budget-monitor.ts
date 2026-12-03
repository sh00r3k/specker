import { ok, type Result } from '@specker/contracts';
import type { GpuSessionId, GpuTerminationReason } from '@specker/contracts';
import type { BudgetMonitor, GpuSessionStore } from './types.js';

/** A cancellable scheduled poll. Injectable so tests drive ticks deterministically. */
export interface ScheduleHandle {
  cancel(): void;
}

export interface BudgetMonitorDeps {
  readonly store: GpuSessionStore;
  /** Called once when used ≥ 90% of budget (BR-408 — transition to draining, no new dispatches). */
  readonly onDrain: (sessionId: GpuSessionId, reason: GpuTerminationReason) => Promise<Result<void>>;
  /** Called once when used ≥ 100% of budget (BR-408 — hard kill: in-flight stages fail, gpu-down). */
  readonly onKill: (sessionId: GpuSessionId) => Promise<Result<void>>;
  /** Epoch-ms clock (injectable for deterministic tests). */
  readonly now: () => number;
  /** Scheduler seam; defaults to setInterval. Injected in tests to capture + step the tick fn. */
  readonly schedule?: (fn: () => void, ms: number) => ScheduleHandle;
  readonly pollIntervalMs?: number;
}

const DEFAULT_POLL_MS = 30_000;
const DRAIN_THRESHOLD = 0.9;

interface Watch {
  handle: ScheduleHandle;
  drained: boolean;
  killed: boolean;
}

/**
 * Wall-clock budget watchdog (BR-408). Polls each watched session's elapsed time against its
 * `wallclockBudgetMs`: at ≥90% fires `onDrain` once (draining — no new dispatches); at ≥100% fires
 * `onKill` once (hard kill) and stops polling. `extendBudget` raises the cap and clears the drain latch
 * so a session can continue. Never throws (CR-4).
 */
export function createBudgetMonitor(deps: BudgetMonitorDeps): BudgetMonitor {
  const pollMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number): ScheduleHandle => {
      const h = setInterval(fn, ms);
      // Don't keep the event loop alive just for the poll.
      (h as { unref?: () => void }).unref?.();
      return { cancel: (): void => clearInterval(h) };
    });

  const watches = new Map<string, Watch>();

  const tick = (sessionId: GpuSessionId): void => {
    void (async (): Promise<void> => {
      const w = watches.get(sessionId);
      if (w === undefined) return;
      const session = await deps.store.getSession(sessionId);
      if (!session.ok) return; // transient read error — try again next tick
      const activatedAt = session.data.activatedAt;
      if (activatedAt === undefined) return; // not yet active
      const usedMs = deps.now() - activatedAt.getTime();
      const budget = session.data.wallclockBudgetMs;

      if (usedMs >= budget && !w.killed) {
        w.killed = true;
        w.handle.cancel();
        watches.delete(sessionId);
        await deps.onKill(sessionId);
        return;
      }
      if (usedMs >= budget * DRAIN_THRESHOLD && !w.drained) {
        w.drained = true;
        await deps.onDrain(sessionId, 'budget_exhausted' satisfies GpuTerminationReason);
      }
    })();
  };

  return {
    async watch(sessionId: GpuSessionId): Promise<Result<void>> {
      const existing = watches.get(sessionId);
      if (existing !== undefined) existing.handle.cancel();
      const handle = schedule(() => tick(sessionId), pollMs);
      watches.set(sessionId, { handle, drained: false, killed: false });
      return ok(undefined);
    },

    async unwatch(sessionId: GpuSessionId): Promise<Result<void>> {
      const w = watches.get(sessionId);
      if (w !== undefined) {
        w.handle.cancel();
        watches.delete(sessionId);
      }
      return ok(undefined);
    },

    async extendBudget(sessionId: GpuSessionId, additionalMs: number): Promise<Result<void>> {
      const session = await deps.store.getSession(sessionId);
      if (!session.ok) return session;
      const updated = await deps.store.updateSession(sessionId, {
        wallclockBudgetMs: session.data.wallclockBudgetMs + additionalMs,
      });
      if (!updated.ok) return updated;
      // Clear the drain latch so the (now larger) budget lets the session keep dispatching.
      const w = watches.get(sessionId);
      if (w !== undefined) w.drained = false;
      return ok(undefined);
    },
  };
}
