import { eq, and } from 'drizzle-orm';
import { pipelineRunsTable, stageRunsTable } from '@specker/db';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { StageRunId, InputDigestEntry } from '@specker/contracts';
import type { GpuDrizzleClient } from './pg-gpu-store.js';

/** A frozen on-gpu stage to enqueue into the pending pool (ADR-0017 freeze-on-enqueue, BR-407). */
export interface EnqueueFrozenStage {
  readonly pipelineRunId: string;
  readonly templateId: string;
  readonly stageName: string;
  readonly attemptNumber: number;
  /** The frozen, serialized stage context (becomes stage_runs.input). */
  readonly input: unknown;
  /** (sourceRef, sha256) digest the dispatcher's staleness gate re-checks (stage_runs.input_digest). */
  readonly inputDigest: readonly InputDigestEntry[];
}

/** A stage bound to a session and ready to execute against its rented endpoint. */
export interface BoundStage {
  readonly stageRunId: StageRunId;
  readonly stageName: string;
  readonly input: unknown;
}

/**
 * Persistence for the pending on-gpu pool (Wave 2). `enqueueFrozenStage` writes a `queued` /
 * `on-gpu` StageRun (with its frozen input + digest) — the GPU Session Manager's dispatcher later
 * binds it to a session (Cap 1.4.2). `loadBoundStages` reads the stages dispatched into a session so
 * the execution driver can run them; `completeStage` records the terminal outcome. Result-typed,
 * never throws (CR-4). Shares the agent's drizzle client.
 */
export interface GpuPool {
  enqueueFrozenStage(stage: EnqueueFrozenStage): Promise<Result<StageRunId>>;
  loadBoundStages(sessionId: string): Promise<Result<BoundStage[]>>;
  completeStage(
    stageRunId: StageRunId,
    status: 'succeeded' | 'failed',
    output: unknown,
    failureReason?: string,
  ): Promise<Result<void>>;
}

function fail(prefix: string, e: unknown): Result<never> {
  return err(ErrorCode.INTERNAL, `${prefix}: ${e instanceof Error ? e.message : String(e)}`);
}

export function createGpuPool(db: GpuDrizzleClient): GpuPool {
  return {
    async enqueueFrozenStage(stage: EnqueueFrozenStage): Promise<Result<StageRunId>> {
      try {
        // The StageRun FK needs a pipeline_runs row; ensure one exists (the run stays `running` while
        // its on-gpu stages wait for a session — BR-407 / BR-401 excludes the wait from the budget).
        await db
          .insert(pipelineRunsTable)
          .values({
            id: stage.pipelineRunId,
            templateId: stage.templateId,
            templateVersion: '0.0.0',
            triggeredBy: 'cli',
            input: {},
            status: 'running',
            startedAt: new Date(),
            correlationId: stage.pipelineRunId,
          })
          .onConflictDoNothing({ target: pipelineRunsTable.id });

        const rows = await db
          .insert(stageRunsTable)
          .values({
            pipelineRunId: stage.pipelineRunId,
            stageName: stage.stageName,
            attemptNumber: stage.attemptNumber,
            status: 'queued',
            executionMode: 'on-gpu',
            input: stage.input,
            inputDigest: stage.inputDigest,
          })
          .returning({ id: stageRunsTable.id });
        const inserted = rows[0];
        if (inserted === undefined) return err(ErrorCode.INTERNAL, 'gpu-pool enqueueFrozenStage: no row returned');
        return ok(inserted.id as StageRunId);
      } catch (e) {
        return fail('gpu-pool enqueueFrozenStage', e);
      }
    },

    async loadBoundStages(sessionId: string): Promise<Result<BoundStage[]>> {
      try {
        const rows = await db
          .select({ id: stageRunsTable.id, stageName: stageRunsTable.stageName, input: stageRunsTable.input })
          .from(stageRunsTable)
          .where(and(eq(stageRunsTable.gpuSessionId, sessionId), eq(stageRunsTable.status, 'running')));
        return ok(rows.map((r) => ({ stageRunId: r.id as StageRunId, stageName: r.stageName, input: r.input })));
      } catch (e) {
        return fail('gpu-pool loadBoundStages', e);
      }
    },

    async completeStage(
      stageRunId: StageRunId,
      status: 'succeeded' | 'failed',
      output: unknown,
      failureReason?: string,
    ): Promise<Result<void>> {
      try {
        await db
          .update(stageRunsTable)
          .set({
            status,
            output: output ?? null,
            finishedAt: new Date(),
            failureReason: failureReason ?? null,
          })
          .where(eq(stageRunsTable.id, stageRunId));
        return ok(undefined);
      } catch (e) {
        return fail('gpu-pool completeStage', e);
      }
    },
  };
}
