/**
 * @spec US-040 (docs/user-stories.md) — batch on-gpu stages in one rented session
 * @spec BR-407 (docs/business-rules.md) — cross-session resume / dispatch into active session
 * @spec BR-408 (docs/business-rules.md) — budget monitor started on provision
 * @verifies createGpuSessionManager composition (architecture §4.7b): provision wires
 *           lifecycle.provision → budgetMonitor.watch → dispatcher.dispatchPending in order,
 *           short-circuiting on the first Result error; stop drains then tears down;
 *           the thin pass-throughs (extend/listActive/getPendingOnGpuStages/enqueueStage)
 *           delegate to the right collaborator. Every method returns Result, never throws (CR-4).
 *
 * NOTE: the collaborator bodies (lifecycle/dispatcher/budget-monitor) are stubs on disk; this
 * suite tests the REAL orchestration logic in src/index.ts against fully-mocked, Result-returning
 * collaborators (project test style — see pipeline-manager/tests/BR-305-dispatch-guard.unit.test.ts).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ok,
  err,
  ErrorCode,
  isOk,
  isErr,
  type Result,
  type GpuSession,
  type GpuSessionId,
  type StageRunId,
} from '@specker/contracts';

import { createGpuSessionManager } from '../src/index.js';
import type {
  GpuSessionManagerDeps,
  Lifecycle,
  Dispatcher,
  BudgetMonitor,
  GpuSessionStore,
  EphemeralAllowlist,
  ProvisionOpts,
  PendingOnGpuStage,
} from '../src/types.js';

const sid = (s: string): GpuSessionId => s as unknown as GpuSessionId;
const stageId = (s: string): StageRunId => s as unknown as StageRunId;

const okVoid = (): Result<void> => ok(undefined);

const provisionOpts: ProvisionOpts = { provider: 'vast.ai', triggeredBy: 'manual' };

/** Build a fully-mocked dep bundle; override pieces per test. */
function makeDeps(over: {
  lifecycle?: Partial<Lifecycle>;
  dispatcher?: Partial<Dispatcher>;
  budgetMonitor?: Partial<BudgetMonitor>;
  store?: Partial<GpuSessionStore>;
  allowlist?: Partial<EphemeralAllowlist>;
} = {}): GpuSessionManagerDeps {
  const lifecycle: Lifecycle = {
    provision: vi.fn(async () => ok(sid('gs-1'))),
    drain: vi.fn(async () => okVoid()),
    teardown: vi.fn(async () => okVoid()),
    ...over.lifecycle,
  };
  const dispatcher: Dispatcher = {
    enqueue: vi.fn(async () => okVoid()),
    dispatchPending: vi.fn(async () => ok(0)),
    listPending: vi.fn(async () => ok([] as PendingOnGpuStage[])),
    ...over.dispatcher,
  };
  const budgetMonitor: BudgetMonitor = {
    watch: vi.fn(async () => okVoid()),
    unwatch: vi.fn(async () => okVoid()),
    extendBudget: vi.fn(async () => okVoid()),
    ...over.budgetMonitor,
  };
  const store: GpuSessionStore = {
    insertSession: vi.fn(async () => ok(sid('gs-1'))),
    getSession: vi.fn(async () => err(ErrorCode.INTERNAL, 'unused')),
    updateSession: vi.fn(async () => okVoid()),
    listActiveSessions: vi.fn(async () => ok([] as GpuSession[])),
    listPendingOnGpuStages: vi.fn(async () => ok([] as PendingOnGpuStage[])),
    bindStageToSession: vi.fn(async () => okVoid()),
    ...over.store,
  };
  const allowlist: EphemeralAllowlist = {
    add: vi.fn(async () => okVoid()),
    remove: vi.fn(async () => okVoid()),
    ...over.allowlist,
  };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as GpuSessionManagerDeps['logger'];

  return { lifecycle, dispatcher, budgetMonitor, store, allowlist, logger };
}

describe('gpu-session-manager :: createGpuSessionManager.provision', () => {
  it('wires lifecycle.provision → budgetMonitor.watch → dispatcher.dispatchPending and returns the session id', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.provision(provisionOpts);

    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data).toBe(sid('gs-1'));
    expect(deps.lifecycle.provision).toHaveBeenCalledWith(provisionOpts);
    expect(deps.budgetMonitor.watch).toHaveBeenCalledWith(sid('gs-1'));
    expect(deps.dispatcher.dispatchPending).toHaveBeenCalledWith(sid('gs-1'));
  });

  it('short-circuits if lifecycle.provision fails (no watch, no dispatch)', async () => {
    const deps = makeDeps({
      lifecycle: { provision: vi.fn(async () => err(ErrorCode.INTERNAL, 'provider_failure')) },
    });
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.provision(provisionOpts);

    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INTERNAL);
    expect(deps.budgetMonitor.watch).not.toHaveBeenCalled();
    expect(deps.dispatcher.dispatchPending).not.toHaveBeenCalled();
  });

  it('short-circuits if budgetMonitor.watch fails (no dispatch)', async () => {
    const deps = makeDeps({
      budgetMonitor: { watch: vi.fn(async () => err(ErrorCode.INTERNAL, 'watch failed')) },
    });
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.provision(provisionOpts);

    expect(isErr(r)).toBe(true);
    expect(deps.lifecycle.provision).toHaveBeenCalledTimes(1);
    expect(deps.dispatcher.dispatchPending).not.toHaveBeenCalled();
  });

  it('propagates a dispatcher.dispatchPending failure', async () => {
    const deps = makeDeps({
      dispatcher: { dispatchPending: vi.fn(async () => err(ErrorCode.INTERNAL, 'dispatch failed')) },
    });
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.provision(provisionOpts);

    expect(isErr(r)).toBe(true);
    expect(deps.budgetMonitor.watch).toHaveBeenCalledTimes(1);
  });
});

describe('gpu-session-manager :: createGpuSessionManager.stop', () => {
  it('drains then tears down with the manual_stop reason', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.stop(sid('gs-1'), 'manual_stop');

    expect(isOk(r)).toBe(true);
    expect(deps.lifecycle.drain).toHaveBeenCalledWith(sid('gs-1'), 'manual_stop');
    expect(deps.lifecycle.teardown).toHaveBeenCalledWith(sid('gs-1'), 'manual_stop');
  });

  it('does NOT tear down if drain fails', async () => {
    const deps = makeDeps({
      lifecycle: { drain: vi.fn(async () => err(ErrorCode.INTERNAL, 'drain failed')) },
    });
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.stop(sid('gs-1'), 'manual_stop');

    expect(isErr(r)).toBe(true);
    expect(deps.lifecycle.teardown).not.toHaveBeenCalled();
  });
});

describe('gpu-session-manager :: thin pass-throughs delegate to the right collaborator', () => {
  it('extend → budgetMonitor.extendBudget', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.extend(sid('gs-1'), 1_800_000);

    expect(isOk(r)).toBe(true);
    expect(deps.budgetMonitor.extendBudget).toHaveBeenCalledWith(sid('gs-1'), 1_800_000);
  });

  it('listActive → store.listActiveSessions', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.listActive();

    expect(isOk(r)).toBe(true);
    expect(deps.store.listActiveSessions).toHaveBeenCalledTimes(1);
  });

  it('getPendingOnGpuStages → dispatcher.listPending', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.getPendingOnGpuStages();

    expect(isOk(r)).toBe(true);
    expect(deps.dispatcher.listPending).toHaveBeenCalledTimes(1);
  });

  it('enqueueStage → dispatcher.enqueue', async () => {
    const deps = makeDeps();
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.enqueueStage(stageId('sr-1'));

    expect(isOk(r)).toBe(true);
    expect(deps.dispatcher.enqueue).toHaveBeenCalledWith(stageId('sr-1'));
  });

  it('propagates collaborator failures on pass-throughs (extend)', async () => {
    const deps = makeDeps({
      budgetMonitor: { extendBudget: vi.fn(async () => err(ErrorCode.RUN_NOT_FOUND, 'no such session')) },
    });
    const mgr = createGpuSessionManager(deps);

    const r = await mgr.extend(sid('missing'), 1000);

    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.RUN_NOT_FOUND);
  });
});
