import { type Result } from '@specker/contracts';
import type {
  GpuSession,
  GpuSessionId,
  GpuSessionFingerprint,
  GpuTriggeredBy,
  GpuTerminationReason,
  StageRunId,
  InputDigestEntry,
  AcceptanceGate,
} from '@specker/contracts';
import type { Logger } from '@specker/observability';

// ─────────────────────────────────────────────────────────────────────────────
// Public API (architecture §4.7b, api.md). All boundary methods return Result<T>
// — never throw across the exported surface (CR-4).
// ─────────────────────────────────────────────────────────────────────────────

/** Options for a manual `gpu-up` (DL-0021 Locked answer #3 — manual trigger only in MVP). */
export interface ProvisionOpts {
  /** On-demand provider id. MVP = single provider (DL-0021 #5). */
  readonly provider: string;
  /** What initiated the session. MVP only ever `'manual'`. */
  readonly triggeredBy: GpuTriggeredBy;
  /** Founder username / actor id for the manual command (audit). */
  readonly triggerActor?: string;
  /** Hard wall-clock cap for the session (BR-408). Falls back to GPU_SESSION_MAX_HOURS default. */
  readonly wallclockBudgetMs?: number;
}

/**
 * A queued on-gpu StageRun awaiting a session, surfaced for visibility / CLI (`specker gpu status`).
 * Read-model — not the full StageRun row.
 */
export interface PendingOnGpuStage {
  readonly stageRunId: StageRunId;
  readonly stageName: string;
  /** The PipelineRun this stage belongs to (FK, opaque string here to avoid a RunId import cycle). */
  readonly pipelineRunId: string;
  /** When the stage entered the pool (queued at). */
  readonly queuedAt: Date;
}

/**
 * GPU Session Orchestration (Cap 1.4). Sits between Pipeline Manager (needs a GPU for an on-gpu
 * stage) and the low-level `vast-ai-tooling` provider wrapper. Single writer for GpuSession
 * lifecycle. See architecture §4.7b.
 */
export interface GpuSessionManager {
  /** Manual `gpu-up`: provision a rented box, await activation, register endpoint (BR-301/304/407). */
  provision(opts: ProvisionOpts): Promise<Result<GpuSessionId>>;
  /** Extend an active session's wall-clock budget (BR-408 operator override). */
  extend(sessionId: GpuSessionId, additionalMs: number): Promise<Result<void>>;
  /** Manual `gpu-down`: drain + teardown with terminationReason='manual_stop'. */
  stop(sessionId: GpuSessionId, reason: 'manual_stop'): Promise<Result<void>>;
  /** Sessions currently in {provisioning, active, draining}. */
  listActive(): Promise<Result<GpuSession[]>>;
  /** Pending on-gpu stages across all queued pipeline runs (read-model). */
  getPendingOnGpuStages(): Promise<Result<PendingOnGpuStage[]>>;
  /** Called by Pipeline Manager when an on-gpu stage becomes ready to dispatch. */
  enqueueStage(stageRunId: StageRunId): Promise<Result<void>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Injected dependencies (AR-3 — everything external is injected).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Persistence seam for GpuSession lifecycle + pending-stage queries. Abstracts the Drizzle
 * `gpu_sessions` table + `stage_runs.gpu_session_id` cross-references (architecture §4.7b
 * "State storage"). Phase-C wires this to `@specker/db`.
 */
export interface GpuSessionStore {
  insertSession(session: GpuSession): Promise<Result<GpuSessionId>>;
  getSession(id: GpuSessionId): Promise<Result<GpuSession>>;
  /** Partial update of mutable lifecycle fields (status, *_at, wallclockUsedMs, terminationReason). */
  updateSession(id: GpuSessionId, patch: Partial<GpuSession>): Promise<Result<void>>;
  listActiveSessions(): Promise<Result<GpuSession[]>>;
  /** Pending on-gpu StageRuns: status='queued' AND executionMode='on-gpu' AND gpu_session_id IS NULL. */
  listPendingOnGpuStages(): Promise<Result<PendingOnGpuStage[]>>;
  /** Set stage_runs.gpu_session_id FK + transition the StageRun to running (dispatch). */
  bindStageToSession(stageRunId: StageRunId, sessionId: GpuSessionId): Promise<Result<void>>;
}

/**
 * Endpoint guard seam — the GPU Session Manager registers/removes a session's ephemeral endpoint
 * in the LLM Client's dynamic allowlist (BR-301 Wave 2 amendment). Phase-C wires this to
 * `@specker/llm-client`'s endpoint guard.
 */
export interface EphemeralAllowlist {
  add(sessionId: GpuSessionId, endpointUrl: string): Promise<Result<void>>;
  remove(sessionId: GpuSessionId): Promise<Result<void>>;
}

export interface GpuSessionManagerDeps {
  readonly store: GpuSessionStore;
  readonly allowlist: EphemeralAllowlist;
  readonly lifecycle: Lifecycle;
  readonly dispatcher: Dispatcher;
  readonly budgetMonitor: BudgetMonitor;
  readonly logger: Logger;
  /** Injectable clock for deterministic tests (defaults to `() => new Date()`). */
  readonly now?: () => Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal collaborators. Phase-C agents own the .ts bodies; these are the contracts.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Provision / activate / drain / teardown state-machine (src/lifecycle.ts).
 * GpuSession.status: provisioning → active → draining → ended (domain-model state machine).
 */
export interface Lifecycle {
  /** Bring a rented box up, await activation (provider answered + guards + fingerprint). */
  provision(opts: ProvisionOpts): Promise<Result<GpuSessionId>>;
  /** Begin drain: no new dispatches, in-flight finishes (BR-408 90% threshold or manual). */
  drain(sessionId: GpuSessionId, reason: GpuTerminationReason): Promise<Result<void>>;
  /** Clean teardown: finish in-flight, remove endpoint, record terminationReason, mark ended. */
  teardown(sessionId: GpuSessionId, reason: GpuTerminationReason): Promise<Result<void>>;
}

/**
 * Pull pending on-gpu stages, dispatch into the active session, write gpu_session_id FK
 * (src/dispatcher.ts). Baseline scheduling = FIFO + per-pipeline batching (Cap 1.4.2).
 */
export interface Dispatcher {
  /** Mark a StageRun eligible for the next dispatch sweep. */
  enqueue(stageRunId: StageRunId): Promise<Result<void>>;
  /** Dispatch all eligible pending on-gpu stages into the given active session (FIFO). */
  dispatchPending(sessionId: GpuSessionId): Promise<Result<number>>;
  /** Read-model of the current pending pool. */
  listPending(): Promise<Result<PendingOnGpuStage[]>>;
}

/**
 * Periodic poll of wallclockUsedMs vs wallclockBudgetMs (src/budget-monitor.ts, BR-408).
 * 90% → draining; 100% → hard kill (in-flight StageRuns → failed 'gpu_session_budget_kill').
 */
export interface BudgetMonitor {
  /** Begin monitoring a session's budget; resolves when monitoring is wired (not when it ends). */
  watch(sessionId: GpuSessionId): Promise<Result<void>>;
  /** Stop monitoring (called on teardown). */
  unwatch(sessionId: GpuSessionId): Promise<Result<void>>;
  /** Increase budget mid-session (BR-408 operator override). */
  extendBudget(sessionId: GpuSessionId, additionalMs: number): Promise<Result<void>>;
}

/**
 * Low-level provider wrapper over `vast-ai-tooling` shell + `vastai` CLI (src/provider/vastai.ts).
 * MVP = single provider (DL-0021 #5).
 */
export interface Provider {
  /** `gpu-up`: rent a box, return its reverse-tunnelled loopback endpoint URL (BR-304 #3 / DL-0021 #6). */
  gpuUp(opts: ProvisionOpts): Promise<Result<ProvisionedBox>>;
  /** `gpu-down`: destroy the rented box. */
  gpuDown(providerInstanceId: string): Promise<Result<void>>;
  /** `gpu-status`: liveness / readiness probe for a provisioning box. */
  gpuStatus(providerInstanceId: string): Promise<Result<ProviderStatus>>;
}

/** What the provider returns once a box is rented and reachable. */
export interface ProvisionedBox {
  readonly providerInstanceId: string;
  /** Loopback endpoint URL specker talks to (reverse SSH tunnel on the orchestrator host). */
  readonly endpointUrl: string;
}

export interface ProviderStatus {
  readonly providerInstanceId: string;
  readonly ready: boolean;
  readonly detail?: string;
}

/**
 * Capture SSH host key + TLS cert + provider instance-id at activation (src/fingerprint.ts,
 * BR-407 sovereignty floor). The fingerprint is immutable audit ground-truth.
 */
export interface FingerprintCapturer {
  capture(box: ProvisionedBox): Promise<Result<GpuSessionFingerprint>>;
}

/**
 * Eager work-capsule freeze (src/capsule.ts, ADR-0017). For an on-gpu StageRun, assemble context
 * off-GPU at enqueue, compute the `inputDigest` over every source artifact, and check staleness at
 * dispatch — a cheap zero-LLM comparison. No new StageRun.status; `input`/`inputDigest` mutate only
 * while `queued`.
 */
export interface CapsuleFreezer {
  /** Freeze context off-GPU and return the frozen input + digest + acceptance gates. */
  freeze(stageRunId: StageRunId): Promise<Result<FrozenCapsule>>;
  /** Recompute the digest over the capsule's sources and compare to the frozen digest. */
  checkStaleness(stageRunId: StageRunId): Promise<Result<StalenessResult>>;
}

/** The frozen capsule materialised at enqueue-time (ADR-0017 §1). */
export interface FrozenCapsule {
  readonly stageRunId: StageRunId;
  /** Serialized assembled context (system prompt + retrieved chunks + history + tools + retry). */
  readonly input: unknown;
  /** (sourceRef, sha256) over every artifact the frozen context was built from (ADR-0017 §2). */
  readonly inputDigest: readonly InputDigestEntry[];
  /** Two-class acceptance oracle travelling with the capsule (ADR-0017 §3). */
  readonly acceptance: readonly AcceptanceGate[];
}

export interface StalenessResult {
  /** true → digest matches, capsule may run; false → re-freeze required before dispatch. */
  readonly fresh: boolean;
  /** sourceRefs whose sha256 drifted (empty when fresh). */
  readonly staleSources: readonly string[];
}
