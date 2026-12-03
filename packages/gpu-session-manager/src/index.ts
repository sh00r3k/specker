import { type Result } from '@specker/contracts';
import type { GpuSession, GpuSessionId, StageRunId } from '@specker/contracts';
import type {
  GpuSessionManager,
  GpuSessionManagerDeps,
  PendingOnGpuStage,
  ProvisionOpts,
} from './types.js';

/**
 * GPU Session Orchestration entry (Cap 1.4, architecture §4.7b). Single writer for GpuSession
 * lifecycle. Composes the injected collaborators (lifecycle / dispatcher / budget-monitor) and
 * the persistence + allowlist seams. Every method returns `Result<T>` and never throws (CR-4).
 *
 * STUB composition — the collaborator bodies are scaffolded stubs; phase-C agents fill them and
 * may expand the orchestration here. The wiring shape is the contract phase-C implements against.
 */
export function createGpuSessionManager(deps: GpuSessionManagerDeps): GpuSessionManager {
  const { lifecycle, dispatcher, budgetMonitor, store } = deps;

  return {
    async provision(opts: ProvisionOpts): Promise<Result<GpuSessionId>> {
      // provision the box (lifecycle), then start budget monitoring (BR-408) + drain pending pool.
      const provisioned = await lifecycle.provision(opts);
      if (!provisioned.ok) {
        return provisioned;
      }
      const watched = await budgetMonitor.watch(provisioned.data);
      if (!watched.ok) {
        return watched;
      }
      const dispatched = await dispatcher.dispatchPending(provisioned.data);
      if (!dispatched.ok) {
        return dispatched;
      }
      return provisioned;
    },

    async extend(sessionId: GpuSessionId, additionalMs: number): Promise<Result<void>> {
      return budgetMonitor.extendBudget(sessionId, additionalMs);
    },

    async stop(sessionId: GpuSessionId, reason: 'manual_stop'): Promise<Result<void>> {
      const drained = await lifecycle.drain(sessionId, reason);
      if (!drained.ok) {
        return drained;
      }
      return lifecycle.teardown(sessionId, reason);
    },

    async listActive(): Promise<Result<GpuSession[]>> {
      return store.listActiveSessions();
    },

    async getPendingOnGpuStages(): Promise<Result<PendingOnGpuStage[]>> {
      return dispatcher.listPending();
    },

    async enqueueStage(stageRunId: StageRunId): Promise<Result<void>> {
      return dispatcher.enqueue(stageRunId);
    },
  };
}

export { createLifecycle } from './lifecycle.js';
export { createDispatcher } from './dispatcher.js';
export { createBudgetMonitor } from './budget-monitor.js';
export { createFingerprintCapturer } from './fingerprint.js';
export { createCapsuleFreezer } from './capsule.js';
export { createVastAiProvider } from './provider/vastai.js';

export type {
  GpuSessionManager,
  GpuSessionManagerDeps,
  ProvisionOpts,
  PendingOnGpuStage,
  GpuSessionStore,
  EphemeralAllowlist,
  Lifecycle,
  Dispatcher,
  BudgetMonitor,
  Provider,
  ProvisionedBox,
  ProviderStatus,
  FingerprintCapturer,
  CapsuleFreezer,
  FrozenCapsule,
  StalenessResult,
} from './types.js';

export type { LifecycleDeps } from './lifecycle.js';
export type { DispatcherDeps } from './dispatcher.js';
export type { BudgetMonitorDeps } from './budget-monitor.js';
export type { FingerprintCapturerDeps } from './fingerprint.js';
export type { CapsuleFreezerDeps } from './capsule.js';
export type { VastAiProviderDeps } from './provider/vastai.js';
