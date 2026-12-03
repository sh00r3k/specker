import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, desc } from 'drizzle-orm';
import { pipelineRunsTable, stageRunsTable, llmCallsTable, toolInvocationsTable } from '@specker/db';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { RunStore, RunRecord } from './run-store.js';

type Trigger = 'cli' | 'mcp' | 'rest' | 'cron';
type StageStatus = 'succeeded' | 'failed' | 'skipped';

function stageStatus(s: string): StageStatus {
  return s === 'failed' ? 'failed' : s === 'skipped' ? 'skipped' : 'succeeded';
}

/** A 32-hex synthetic span id — llm_calls.trace_span_id is NOT NULL (OTel wiring is later, DL-0008). */
function spanId(): string {
  return randomUUID().replace(/-/g, '');
}

/**
 * Postgres-backed RunStore (US-001 persistence) — maps the runtime's RunRecord onto the
 * canonical `pipeline_runs` + `stage_runs` schema (@specker/db). Selected over the JSONL
 * flavor when DATABASE_URL is set; JSONL stays the zero-infra default (DL-0008).
 *
 * llm_calls + tool_invocations (BR-302) are persisted best-effort AFTER the core run/stage
 * transaction commits, so a telemetry-row CHECK failure can never lose the run record.
 */
export function createPgRunStore(
  databaseUrl: string,
  opts: { triggeredBy?: Trigger; logger?: { warn(event: unknown): void } } = {},
): RunStore {
  const sql = postgres(databaseUrl, { max: 4 });
  const db = drizzle(sql);
  const triggeredBy: Trigger = opts.triggeredBy ?? 'cli';

  function toRecord(
    run: typeof pipelineRunsTable.$inferSelect,
    stages: (typeof stageRunsTable.$inferSelect)[],
  ): RunRecord {
    return {
      runId: run.id,
      templateId: run.templateId,
      status: (run.status === 'cancelled' ? 'failed' : run.status) as RunRecord['status'],
      startedAt: run.startedAt?.toISOString() ?? '',
      finishedAt: run.finishedAt?.toISOString() ?? '',
      stages: stages.map((s) => ({ name: s.stageName, status: s.status, attempts: s.attemptNumber })),
    };
  }

  return {
    async save(r: RunRecord): Promise<Result<void>> {
      const startedAt = new Date(r.startedAt);
      let stageIdByName = new Map<string, string>();
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(pipelineRunsTable)
            .values({
              id: r.runId,
              templateId: r.templateId,
              templateVersion: '0.0.0',
              triggeredBy,
              input: {},
              status: r.status,
              startedAt,
              finishedAt: r.finishedAt === '' ? null : new Date(r.finishedAt),
              correlationId: r.runId,
            })
            .onConflictDoUpdate({
              target: pipelineRunsTable.id,
              set: { status: r.status, startedAt, finishedAt: r.finishedAt === '' ? null : new Date(r.finishedAt) },
            });
          if (r.stages.length > 0) {
            const inserted = await tx
              .insert(stageRunsTable)
              .values(
                r.stages.map((s) => ({
                  pipelineRunId: r.runId,
                  stageName: s.name,
                  attemptNumber: s.attempts,
                  status: stageStatus(s.status),
                  input: {},
                  finishedAt: new Date(r.finishedAt),
                })),
              )
              .returning({ id: stageRunsTable.id, stageName: stageRunsTable.stageName });
            stageIdByName = new Map(inserted.map((s) => [s.stageName, s.id]));
          }
        });
      } catch (e) {
        return err(ErrorCode.INTERNAL, `pg run-store save: ${e instanceof Error ? e.message : String(e)}`);
      }

      // BR-302: persist per-call telemetry, best-effort (never fails the committed run record).
      try {
        const llm = (r.llmCalls ?? []).flatMap((c) => {
          const stageRunId = stageIdByName.get(c.stageName);
          return stageRunId === undefined
            ? []
            : [
                {
                  pipelineRunId: r.runId,
                  stageRunId,
                  role: c.role,
                  modelName: c.modelName,
                  promptTokens: c.promptTokens,
                  completionTokens: c.completionTokens,
                  latencyMs: c.latencyMs,
                  status: c.status,
                  traceSpanId: spanId(),
                  startedAt,
                },
              ];
        });
        if (llm.length > 0) await db.insert(llmCallsTable).values(llm);

        const tools = (r.toolInvocations ?? []).flatMap((t) => {
          const stageRunId = stageIdByName.get(t.stageName);
          return stageRunId === undefined
            ? []
            : [
                {
                  pipelineRunId: r.runId,
                  stageRunId,
                  toolId: t.toolId,
                  input: t.input as Record<string, unknown>,
                  outputHash: t.outputHash,
                  status: t.status,
                  denyReason: t.status === 'denied' ? (t.denyReason ?? 'denied') : null,
                  durationMs: t.durationMs,
                  startedAt,
                },
              ];
        });
        if (tools.length > 0) await db.insert(toolInvocationsTable).values(tools);
      } catch (e) {
        opts.logger?.warn({
          event: 'telemetry.persist.failed',
          runId: r.runId,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
      return ok(undefined);
    },

    async upsertStatus(p): Promise<Result<void>> {
      try {
        const finishedAt = p.finishedAt === undefined || p.finishedAt === '' ? null : new Date(p.finishedAt);
        await db
          .insert(pipelineRunsTable)
          .values({
            id: p.runId,
            templateId: p.templateId,
            templateVersion: '0.0.0',
            triggeredBy,
            input: {},
            status: p.status,
            startedAt: new Date(p.startedAt),
            finishedAt,
            correlationId: p.runId,
          })
          .onConflictDoUpdate({ target: pipelineRunsTable.id, set: { status: p.status, finishedAt } });
        return ok(undefined);
      } catch (e) {
        return err(ErrorCode.INTERNAL, `pg run-store upsertStatus: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async get(id: string): Promise<Result<RunRecord | undefined>> {
      try {
        const runs = await db.select().from(pipelineRunsTable).where(eq(pipelineRunsTable.id, id)).limit(1);
        const run = runs[0];
        if (run === undefined) return ok(undefined);
        const stages = await db.select().from(stageRunsTable).where(eq(stageRunsTable.pipelineRunId, id));
        return ok(toRecord(run, stages));
      } catch (e) {
        return err(ErrorCode.INTERNAL, `pg run-store get: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async list(): Promise<Result<RunRecord[]>> {
      try {
        const runs = await db
          .select()
          .from(pipelineRunsTable)
          .orderBy(desc(pipelineRunsTable.createdAt))
          .limit(200);
        const out: RunRecord[] = [];
        for (const run of runs) {
          const stages = await db.select().from(stageRunsTable).where(eq(stageRunsTable.pipelineRunId, run.id));
          out.push(toRecord(run, stages));
        }
        return ok(out);
      } catch (e) {
        return err(ErrorCode.INTERNAL, `pg run-store list: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
