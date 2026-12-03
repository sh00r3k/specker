import { randomUUID } from 'node:crypto';
import { ok, err, ErrorCode, GpuSessionIdSchema, type Result } from '@specker/contracts';
import type { GpuSession, GpuSessionId, GpuTerminationReason } from '@specker/contracts';
import type { Logger } from '@specker/observability';
import type {
  Lifecycle,
  ProvisionOpts,
  Provider,
  FingerprintCapturer,
  GpuSessionStore,
  EphemeralAllowlist,
  BudgetMonitor,
} from './types.js';

const TWO_HOURS_MS = 2 * 3600 * 1000;

export interface LifecycleDeps {
  readonly provider: Provider;
  readonly fingerprint: FingerprintCapturer;
  readonly store: GpuSessionStore;
  readonly allowlist: EphemeralAllowlist;
  readonly budgetMonitor: Pick<BudgetMonitor, 'watch' | 'unwatch'>;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** Hard wall-clock cap when `ProvisionOpts.wallclockBudgetMs` is absent (GPU_SESSION_MAX_HOURS). */
  readonly defaultBudgetMs?: number;
}

/**
 * GpuSession lifecycle state-machine (provisioning → active → draining → ended; domain-model § GpuSession).
 * `provision` brings a rented box up, captures its fingerprint (BR-407 sovereignty floor), registers its
 * endpoint in the dynamic ephemeral allowlist (BR-301 amendment), persists the session `active`, and starts
 * the budget monitor (BR-408). `teardown` runs gpu-down, removes the endpoint, and marks the session ended.
 * Result-typed, never throws (CR-4).
 */
export function createLifecycle(deps: LifecycleDeps): Lifecycle {
  const now = deps.now ?? ((): Date => new Date());
  const base = (): { timestamp: string; level: 'info'; correlationId: string } => ({
    timestamp: now().toISOString(),
    level: 'info',
    correlationId: '',
  });

  return {
    async provision(opts: ProvisionOpts): Promise<Result<GpuSessionId>> {
      deps.logger.info({ event: 'gpu.session.provisioning', gpuSessionId: '' as GpuSessionId, provider: opts.provider, ...base() });

      const box = await deps.provider.gpuUp(opts);
      if (!box.ok) return box;

      const fp = await deps.fingerprint.capture(box.data);
      if (!fp.ok) {
        // Sovereignty floor unmet — destroy the box and fail (domain-model: ended 'provider_failure').
        await deps.provider.gpuDown(box.data.providerInstanceId);
        return err(ErrorCode.INTERNAL, `provider_failure: fingerprint capture failed — ${fp.error}`);
      }

      const id = GpuSessionIdSchema.parse(randomUUID());
      const startedAt = now();
      const session: GpuSession = {
        id,
        provider: opts.provider,
        instanceFingerprint: fp.data,
        endpointUrl: box.data.endpointUrl,
        triggeredBy: opts.triggeredBy,
        ...(opts.triggerActor !== undefined ? { triggerActor: opts.triggerActor } : {}),
        status: 'active',
        startedAt,
        activatedAt: startedAt,
        wallclockBudgetMs: opts.wallclockBudgetMs ?? deps.defaultBudgetMs ?? TWO_HOURS_MS,
        wallclockUsedMs: 0,
        stageRunsExecutedCount: 0,
      };

      // Register the endpoint BEFORE persisting active (BR-301: a session is only `active` once its
      // endpoint is in the dynamic allowlist). Roll back the box on any failure.
      const added = await deps.allowlist.add(id, session.endpointUrl);
      if (!added.ok) {
        await deps.provider.gpuDown(box.data.providerInstanceId);
        return added;
      }
      const inserted = await deps.store.insertSession(session);
      if (!inserted.ok) {
        await deps.allowlist.remove(id);
        await deps.provider.gpuDown(box.data.providerInstanceId);
        return inserted;
      }

      // Best-effort: start the budget watchdog (BR-408). A monitor that fails to start does not waste a
      // provisioned box — the operator can still `gpu stop` manually; the session is up and usable.
      await deps.budgetMonitor.watch(id);

      deps.logger.info({ event: 'gpu.session.active', gpuSessionId: id, endpointUrl: session.endpointUrl, ...base() });
      return ok(id);
    },

    async drain(sessionId: GpuSessionId, reason: GpuTerminationReason): Promise<Result<void>> {
      const updated = await deps.store.updateSession(sessionId, { status: 'draining', drainingStartedAt: now() });
      if (!updated.ok) return updated;
      deps.logger.info({ event: 'gpu.session.draining', gpuSessionId: sessionId, reason, ...base() });
      return ok(undefined);
    },

    async teardown(sessionId: GpuSessionId, reason: GpuTerminationReason): Promise<Result<void>> {
      // Look up the provider instance id to destroy the right box (best-effort if the row is gone).
      const session = await deps.store.getSession(sessionId);
      if (session.ok) {
        await deps.provider.gpuDown(session.data.instanceFingerprint.providerInstanceId);
      }
      await deps.allowlist.remove(sessionId);
      await deps.budgetMonitor.unwatch(sessionId);
      const ended = await deps.store.updateSession(sessionId, {
        status: 'ended',
        endedAt: now(),
        terminationReason: reason,
      });
      if (!ended.ok) return ended;
      deps.logger.info({ event: 'gpu.session.ended', gpuSessionId: sessionId, terminationReason: reason, ...base() });
      return ok(undefined);
    },
  };
}
