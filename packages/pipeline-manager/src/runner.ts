import { ok, type Result } from '@specker/contracts';

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier: number;
}

export type OnFailure = 'fail-pipeline' | 'skip' | 'continue';

/** What the runner needs to know to orchestrate a stage (execution itself is delegated). */
export interface StageSpec {
  name: string;
  retry: RetryPolicy;
  onFailure: OnFailure;
}

export type StageStatus = 'succeeded' | 'failed' | 'skipped' | 'suspended';

export interface StageResult {
  name: string;
  status: StageStatus;
  attempts: number;
  output?: unknown;
  failureReason?: string;
}

export interface PipelineRunResult {
  /**
   * `suspended` (Wave 2, BR-407): a stage halted the pipeline awaiting an external event — an
   * on-gpu stage frozen to the pending pool, waiting for a GpuSession. It is NEITHER success nor
   * failure: the run is durably waiting and resumes when the event arrives. The PERSISTED
   * `PipelineRun.status` stays `running` (BR-401 excludes this wait from the cumulative budget);
   * `suspended` is the runner-level outcome, not a DB enum value.
   */
  status: 'succeeded' | 'failed' | 'suspended';
  stages: StageResult[];
  /** When `status='suspended'`, the stage the pipeline must resume from. */
  suspendedAt?: string;
}

/**
 * Sentinel a stage returns via `ok(suspend(reason))` to halt the pipeline awaiting an external event
 * (Wave 2 on-gpu freeze → pending pool, BR-407). The runner records the stage as `suspended` and
 * stops — neither retrying nor failing. Resume = re-run the pipeline; already-succeeded stages are
 * fed from `previousOutputs` and the suspended stage re-executes (now against an active session).
 */
export const SUSPEND_SIGNAL: unique symbol = Symbol.for('@specker/pipeline-manager/suspend');

export interface SuspendSignal {
  readonly [SUSPEND_SIGNAL]: true;
  readonly reason: string;
}

export function suspend(reason: string): SuspendSignal {
  return { [SUSPEND_SIGNAL]: true, reason };
}

export function isSuspend(value: unknown): value is SuspendSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[SUSPEND_SIGNAL] === true
  );
}

export interface RunStageContext {
  /** Outputs of already-succeeded stages, keyed by stage name. */
  previousOutputs: Record<string, unknown>;
}

export interface PipelineRunnerDeps {
  /** Execute ONE stage attempt. Wire this to the harness (StageExecutor.execute). */
  runStage(stage: StageSpec, ctx: RunStageContext): Promise<Result<unknown>>;
  /** Injectable for deterministic backoff tests. */
  sleep?(ms: number): Promise<void>;
}

export interface PipelineRunner {
  run(stages: StageSpec[]): Promise<Result<PipelineRunResult>>;
}

/**
 * Sequential stage runner (Cap 1.2.1). Owns the DAG/order, per-stage retry with exponential
 * backoff (BR-003), and onFailure policy. Stage execution is delegated to `deps.runStage`
 * (the harness). Pipeline OUTCOME is in `result.data.status`; the runner itself returns `ok`
 * unless something internal breaks — it never throws (CR-4).
 *
 * succeeded (domain-model PipelineRun invariant): no `fail-pipeline` stage left failed; stages
 * with onFailure ∈ {skip, continue} may legitimately end non-succeeded.
 */
export function createPipelineRunner(deps: PipelineRunnerDeps): PipelineRunner {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async run(stages: StageSpec[]): Promise<Result<PipelineRunResult>> {
      const results: StageResult[] = [];
      const previousOutputs: Record<string, unknown> = {};

      for (const stage of stages) {
        let attempts = 0;
        let last: Result<unknown> | undefined;
        let delay = stage.retry.backoffMs;

        while (attempts < stage.retry.maxAttempts) {
          attempts++;
          last = await deps.runStage(stage, { previousOutputs });
          // BR-407: a suspend signal halts the pipeline (not a failure, not retried) — the run is
          // durably waiting for an external event (e.g. a GpuSession) and resumes from this stage.
          if (last.ok && isSuspend(last.data)) {
            results.push({ name: stage.name, status: 'suspended', attempts, failureReason: last.data.reason });
            return ok({ status: 'suspended', stages: results, suspendedAt: stage.name });
          }
          if (last.ok) break;
          if (attempts < stage.retry.maxAttempts) {
            await sleep(delay);
            delay = Math.round(delay * stage.retry.backoffMultiplier);
          }
        }

        if (last !== undefined && last.ok) {
          previousOutputs[stage.name] = last.data;
          results.push({ name: stage.name, status: 'succeeded', attempts, output: last.data });
          continue;
        }

        const failureReason = last !== undefined && !last.ok ? last.error : 'stage did not run';
        if (stage.onFailure === 'fail-pipeline') {
          results.push({ name: stage.name, status: 'failed', attempts, failureReason });
          return ok({ status: 'failed', stages: results });
        }
        results.push({
          name: stage.name,
          status: stage.onFailure === 'skip' ? 'skipped' : 'failed',
          attempts,
          failureReason,
        });
      }

      return ok({ status: 'succeeded', stages: results });
    },
  };
}
