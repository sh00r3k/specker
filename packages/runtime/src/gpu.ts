import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { stageRunsTable } from '@specker/db';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { GpuSessionId, StageRunId, InputDigestEntry } from '@specker/contracts';
import type { Logger } from '@specker/observability';
import { createGpuPool, type GpuPool } from './gpu-pool.js';
import type { GpuRouting, FrozenStageInput, SuspendedStageRecord } from './gpu-routing.js';
import {
  createGpuSessionManager,
  createLifecycle,
  createDispatcher,
  createBudgetMonitor,
  createFingerprintCapturer,
  createCapsuleFreezer,
  createVastAiProvider,
  type GpuSessionManager,
  type GpuSessionStore,
  type EphemeralAllowlist,
  type Lifecycle,
} from '@specker/gpu-session-manager';
import type { EphemeralAllowlist as LlmEphemeralAllowlist } from '@specker/llm-client';
import type { ContextAssembler } from '@specker/context-pipeline';
import { createPgGpuSessionStoreFromDb, type GpuDrizzleClient } from './pg-gpu-store.js';

/**
 * A shell-exec seam. The vast-ai Provider + FingerprintCapturer run shell (`gpu-up`/`gpu-down`/
 * `gpu-status`, `ssh-keyscan`, TLS probes) — but they go through the Tool Registry's `exec` tool,
 * NOT raw child_process (SR-3). The composition root injects a function that calls exec; this type
 * is the seam phase-C's widened Provider/Fingerprint Deps will consume.
 */
export type GpuExecFn = (command: string) => Promise<Result<{ stdout: string; exitCode: number }>>;

/**
 * External seams for the GPU Session Manager composition. Everything the manager cannot source
 * itself is injected here (AR-3): the DB client, the shell-exec fn, the off-GPU context assembler
 * (capsule freeze), the in-process ephemeral allowlist instance, and the logger.
 */
export interface GpuRuntimeDeps {
  /** Drizzle client over the agent's postgres pool — backs the `gpu_sessions` + `stage_runs` store. */
  readonly db: GpuDrizzleClient;
  /** Shell-exec via the Tool Registry's `exec` tool (the Provider + FingerprintCapturer shell out). */
  readonly exec: GpuExecFn;
  /** Off-GPU ContextAssembler the CapsuleFreezer uses to freeze a stage's input at enqueue (ADR-0017). */
  readonly contextAssembler: ContextAssembler;
  /**
   * The process-wide LLM-client ephemeral allowlist instance (BR-301 Wave 2 amendment). Created by
   * the agent via `createEphemeralAllowlist()` and shared with the endpoint guard. This composition
   * adapts it to the manager's async/Result-typed seam.
   */
  readonly ephemeralAllowlist: LlmEphemeralAllowlist;
  readonly logger: Logger;
  /**
   * Execute one frozen capsule against a rented session endpoint. The composition root wires this to
   * an LLM chat pointed at `endpointUrl`; gpu.ts stays decoupled from the llm-client. Returns the
   * stage output (the bounded MVP runs a single chat completion, not the full harness loop yet).
   */
  readonly executeCapsule: (endpointUrl: string, input: unknown) => Promise<Result<unknown>>;
  /** Override the GpuSession store (default: pg over `db`). For tests / advanced composition. */
  readonly store?: GpuSessionStore;
  /** Override the pending-pool persistence (default: pg over `db`). For tests / advanced composition. */
  readonly pool?: GpuPool;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => Date;
}

export interface GpuRuntime {
  readonly manager: GpuSessionManager;
  readonly store: GpuSessionStore;
  /**
   * Build a {@link GpuRouting} (RunPipelineDeps.gpu) bound to a run, enabling freeze-on-enqueue for
   * its on-gpu stages (the runner persists each to the pending pool instead of running it inline).
   */
  makeGpuRouting(runCtx: { pipelineRunId: string; templateId: string }): GpuRouting;
  /** Execute every stage bound to `sessionId` against its endpoint; returns how many completed. */
  executeSession(sessionId: GpuSessionId): Promise<Result<number>>;
}

/**
 * Adapt the llm-client {@link LlmEphemeralAllowlist} (sync `register(url, sessionId)` /
 * `unregister(sessionId)`) to the GPU Session Manager's {@link EphemeralAllowlist} seam
 * (`add(sessionId, url)` / `remove(sessionId)`, async + Result). An unparseable endpoint URL is
 * still treated as ok here — the endpoint guard rejects an unregistered host at call time (BR-301);
 * registration just declines to add it.
 */
export function adaptEphemeralAllowlist(llm: LlmEphemeralAllowlist): EphemeralAllowlist {
  return {
    async add(sessionId: GpuSessionId, endpointUrl: string): Promise<Result<void>> {
      llm.register(endpointUrl, sessionId);
      return ok(undefined);
    },
    async remove(sessionId: GpuSessionId): Promise<Result<void>> {
      llm.unregister(sessionId);
      return ok(undefined);
    },
  };
}

/**
 * Compose the @specker/gpu-session-manager runtime (Cap 1.4, architecture §4.7b). Builds the
 * collaborators — vast-ai provider, fingerprint capturer, capsule freezer, the pg store, and the
 * allowlist adapter — then lifecycle / dispatcher / budget-monitor, then the manager itself.
 *
 * The collaborator factories accept their injected deps; the external seams (`db`, `exec`,
 * `contextAssembler`, `ephemeralAllowlist`, `logger`) are sourced from {@link GpuRuntimeDeps} so the
 * CLI / REST agents wire one composition root and phase-C bodies receive real dependencies.
 */
export function createGpuRuntime(deps: GpuRuntimeDeps): GpuRuntime {
  const store = deps.store ?? createPgGpuSessionStoreFromDb(deps.db);
  const allowlist = adaptEphemeralAllowlist(deps.ephemeralAllowlist);

  // Low-level collaborators. Provider + fingerprint capturer shell out via `deps.exec` (SR-3 — never
  // raw child_process). The capsule freezer digests a stage's frozen `input` blob (see note below).
  const provider = createVastAiProvider({ exec: deps.exec, ...(deps.now !== undefined ? { now: deps.now } : {}) });
  const fingerprint = createFingerprintCapturer({ exec: deps.exec, ...(deps.now !== undefined ? { now: deps.now } : {}) });

  // Capsule source readers (ADR-0017). BOUNDED MVP: the digest is computed over the StageRun's stored
  // `input` jsonb (the frozen context blob), not the underlying workspace files. `input` is immutable
  // once a stage is `running` (BR-407), so staleness here detects a re-frozen-while-queued change, not
  // live file drift — full file-level source tracking (re-assembling via `deps.contextAssembler`) is a
  // documented follow-up. The contextAssembler seam is held for that next step.
  void deps.contextAssembler;
  const capsule = createCapsuleFreezer({
    assembleContext: async (stageRunId: StageRunId) => {
      try {
        const rows = await deps.db
          .select({ input: stageRunsTable.input })
          .from(stageRunsTable)
          .where(eq(stageRunsTable.id, stageRunId))
          .limit(1);
        const row = rows[0];
        if (row === undefined) return err(ErrorCode.RUN_NOT_FOUND, `capsule: stage_run ${stageRunId} not found`);
        return ok({
          input: row.input,
          sources: [{ sourceRef: `stage:${stageRunId}:input`, content: JSON.stringify(row.input) }],
          acceptance: [],
        });
      } catch (e) {
        return err(ErrorCode.INTERNAL, `capsule assembleContext: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    loadFrozenDigest: async (stageRunId: StageRunId): Promise<Result<readonly InputDigestEntry[] | null>> => {
      try {
        const rows = await deps.db
          .select({ inputDigest: stageRunsTable.inputDigest })
          .from(stageRunsTable)
          .where(eq(stageRunsTable.id, stageRunId))
          .limit(1);
        const row = rows[0];
        if (row === undefined || row.inputDigest === null) return ok(null);
        return ok(row.inputDigest as InputDigestEntry[]);
      } catch (e) {
        return err(ErrorCode.INTERNAL, `capsule loadFrozenDigest: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });

  const dispatcher = createDispatcher({ store, capsule });

  // Budget monitor ↔ lifecycle: the monitor's onDrain/onKill drive the lifecycle, while the lifecycle
  // starts the monitor on provision. Break the cycle with a holder assigned right after both exist.
  const lifecycleHolder: { current?: Lifecycle } = {};
  const budgetMonitor = createBudgetMonitor({
    store,
    now: () => (deps.now !== undefined ? deps.now().getTime() : Date.now()),
    onDrain: async (id, reason) => (lifecycleHolder.current ? lifecycleHolder.current.drain(id, reason) : ok(undefined)),
    // BR-408 100% hard-kill: tear the box down. Failing in-flight running StageRuns is a follow-up.
    onKill: async (id) => (lifecycleHolder.current ? lifecycleHolder.current.teardown(id, 'budget_exhausted') : ok(undefined)),
  });

  const lifecycle = createLifecycle({
    provider,
    fingerprint,
    store,
    allowlist,
    budgetMonitor,
    logger: deps.logger,
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  });
  lifecycleHolder.current = lifecycle;

  const manager = createGpuSessionManager({
    store,
    allowlist,
    lifecycle,
    dispatcher,
    budgetMonitor,
    logger: deps.logger,
    ...(deps.now !== undefined ? { now: deps.now } : {}),
  });

  const pool = deps.pool ?? createGpuPool(deps.db);
  const now = deps.now ?? ((): Date => new Date());

  const makeGpuRouting = (runCtx: { pipelineRunId: string; templateId: string }): GpuRouting => ({
    ephemeralMode: true,
    freezeAndEnqueue: async (frozen: FrozenStageInput): Promise<Result<SuspendedStageRecord>> => {
      // ADR-0017: digest the frozen sources, then persist the capsule as a queued on-gpu StageRun.
      const inputDigest: InputDigestEntry[] = frozen.sources.map((s) => ({
        sourceRef: s.sourceRef,
        sha256: createHash('sha256').update(s.content).digest('hex'),
      }));
      const enq = await pool.enqueueFrozenStage({
        pipelineRunId: runCtx.pipelineRunId,
        templateId: runCtx.templateId,
        stageName: frozen.stageName,
        attemptNumber: frozen.attemptNumber,
        input: frozen.input,
        inputDigest,
      });
      if (!enq.ok) return enq;
      return ok({ stageRunId: enq.data, frozenAt: now() });
    },
  });

  const executeSession = async (sessionId: GpuSessionId): Promise<Result<number>> => {
    const session = await store.getSession(sessionId);
    if (!session.ok) return session;
    const bound = await pool.loadBoundStages(sessionId);
    if (!bound.ok) return bound;
    let done = 0;
    for (const stage of bound.data) {
      // Run the capsule against the rented endpoint; record the terminal outcome either way (per-stage
      // isolation — one capsule's failure does not abort the rest of the session, DL-0021 #7).
      const out = await deps.executeCapsule(session.data.endpointUrl, stage.input);
      const completed = out.ok
        ? await pool.completeStage(stage.stageRunId, 'succeeded', out.data)
        : await pool.completeStage(stage.stageRunId, 'failed', null, out.error);
      if (completed.ok && out.ok) done++;
    }
    return ok(done);
  };

  return { manager, store, makeGpuRouting, executeSession };
}
