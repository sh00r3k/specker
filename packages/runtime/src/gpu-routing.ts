import type { Result, ExecutionMode } from '@specker/contracts';

/**
 * Wave 2 (DL-0021) on-gpu routing for the pipeline runner. OFF by default: when no {@link GpuRouting}
 * is supplied (or `ephemeralMode` is false) the runner never consults `executionMode` and every stage
 * executes inline exactly as in Wave 1 — full backward-compatibility behind `GPU_EPHEMERAL_MODE`.
 *
 * When enabled, an `on-gpu` stage is frozen into a capsule (ADR-0017) and enqueued to the pending
 * on-gpu pool via {@link GpuRouting.freezeAndEnqueue} instead of running inline; a later GpuSession
 * drains the pool (BR-407). NOTE: the *cross-session resume* half of BR-407 needs a `suspended`
 * terminal in `@specker/pipeline-manager` (it has only queued/running/succeeded/failed/cancelled) —
 * that is a tracked pipeline-runner follow-up. Until then, enabling ephemeral mode freezes the
 * capsule and surfaces the stage rather than pretending the on-gpu work ran off-GPU.
 */

/** Minimal stage view the router needs (avoids importing PipelineStage → import cycle). */
export interface RoutableStage {
  readonly name: string;
  readonly executionMode?: ExecutionMode;
}

/** A stage frozen into the pending on-gpu pool (ADR-0017 capsule), awaiting a GpuSession. */
export interface SuspendedStageRecord {
  readonly stageRunId: string;
  readonly frozenAt: Date;
}

/**
 * The serialized stage context the runner hands to `freezeAndEnqueue` when an on-gpu stage suspends.
 * `input` is the frozen capsule body (system prompt + messages + tools + budget) persisted to
 * `stage_runs.input`; `sources` are the artifacts the `inputDigest` is computed over (ADR-0017).
 */
export interface FrozenStageInput {
  readonly stageName: string;
  readonly attemptNumber: number;
  readonly input: unknown;
  readonly sources: ReadonlyArray<{ readonly sourceRef: string; readonly content: string }>;
}

export interface GpuRouting {
  /** Master switch. False (default) ⇒ runner ignores executionMode and runs every stage inline. */
  readonly ephemeralMode: boolean;
  /** Freeze the stage's capsule + enqueue it to the pending on-gpu pool (only called when suspending). */
  freezeAndEnqueue?(frozen: FrozenStageInput): Promise<Result<SuspendedStageRecord>>;
}

export function isEphemeralModeEnabled(gpu?: GpuRouting): boolean {
  return gpu?.ephemeralMode === true;
}

export type StageRoutingDecision = { readonly action: 'run-now' } | { readonly action: 'suspend' };

/**
 * Suspend ONLY when ephemeral mode is enabled AND the stage is `on-gpu`; otherwise always run-now.
 * Default-off therefore means every stage runs now regardless of `executionMode` (backward-compat).
 */
export function decideStageRouting(stage: RoutableStage, gpu?: GpuRouting): StageRoutingDecision {
  if (isEphemeralModeEnabled(gpu) && stage.executionMode === 'on-gpu') {
    return { action: 'suspend' };
  }
  return { action: 'run-now' };
}
