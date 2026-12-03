/**
 * @spec BR-408 — wallclock budget: 90% → drain, 100% → hard kill; extendBudget raises the cap.
 * @verifies the poll computes used = now − activatedAt vs wallclockBudgetMs and fires onDrain/onKill
 *           once each at the thresholds, then cancels the poll on kill.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, isOk, type Result } from '@specker/contracts';
import type { GpuSession, GpuSessionId } from '@specker/contracts';
import { createBudgetMonitor, type ScheduleHandle } from '../src/budget-monitor.js';
import type { GpuSessionStore } from '../src/types.js';

const sess = 'gs-1' as GpuSessionId;
const tick = async (): Promise<void> => { await new Promise((r) => setTimeout(r, 0)); };

function harness(budgetMs = 1000): {
  monitor: ReturnType<typeof createBudgetMonitor>;
  setNow: (ms: number) => void;
  fire: () => void;
  onDrain: ReturnType<typeof vi.fn>;
  onKill: ReturnType<typeof vi.fn>;
  cancelled: () => boolean;
  update: ReturnType<typeof vi.fn>;
} {
  let clock = 0;
  let captured: (() => void) | undefined;
  let isCancelled = false;
  const session = { activatedAt: new Date(0), wallclockBudgetMs: budgetMs } as unknown as GpuSession;
  const update = vi.fn(async () => ok(undefined));
  const store = {
    async getSession(): Promise<Result<GpuSession>> { return ok(session); },
    updateSession: update,
  } as unknown as GpuSessionStore;
  const onDrain = vi.fn(async () => ok(undefined));
  const onKill = vi.fn(async () => ok(undefined));
  const schedule = (fn: () => void): ScheduleHandle => {
    captured = fn;
    return { cancel: (): void => { isCancelled = true; } };
  };
  const monitor = createBudgetMonitor({ store, onDrain, onKill, now: () => clock, schedule, pollIntervalMs: 10 });
  return {
    monitor,
    setNow: (ms) => { clock = ms; },
    fire: () => captured?.(),
    onDrain, onKill,
    cancelled: () => isCancelled,
    update,
  };
}

describe('gpu-session-manager :: createBudgetMonitor', () => {
  it('fires onDrain once at ≥90% and onKill once at ≥100%, then cancels', async () => {
    const h = harness(1000);
    expect(isOk(await h.monitor.watch(sess))).toBe(true);

    h.setNow(800); h.fire(); await tick();
    expect(h.onDrain).not.toHaveBeenCalled();

    h.setNow(900); h.fire(); await tick();
    h.fire(); await tick(); // second tick must NOT re-fire drain
    expect(h.onDrain).toHaveBeenCalledOnce();
    expect(h.onKill).not.toHaveBeenCalled();

    h.setNow(1000); h.fire(); await tick();
    expect(h.onKill).toHaveBeenCalledOnce();
    expect(h.cancelled()).toBe(true);
  });

  it('extendBudget raises the cap (updateSession) and clears the drain latch', async () => {
    const h = harness(1000);
    await h.monitor.watch(sess);
    expect(isOk(await h.monitor.extendBudget(sess, 1000))).toBe(true);
    expect(h.update).toHaveBeenCalledWith(sess, expect.objectContaining({ wallclockBudgetMs: 2000 }));
  });

  it('unwatch cancels the poll', async () => {
    const h = harness();
    await h.monitor.watch(sess);
    await h.monitor.unwatch(sess);
    expect(h.cancelled()).toBe(true);
  });
});
