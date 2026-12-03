import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, isNull } from 'drizzle-orm';
import { gpuSessionsTable, stageRunsTable } from '@specker/db';
import { ok, err, ErrorCode, GpuSessionFingerprintSchema, type Result } from '@specker/contracts';
import type {
  GpuSession,
  GpuSessionId,
  GpuSessionFingerprint,
  GpuTriggeredBy,
  GpuTerminationReason,
  StageRunId,
} from '@specker/contracts';
import type { GpuSessionStore, PendingOnGpuStage } from '@specker/gpu-session-manager';

type GpuRow = typeof gpuSessionsTable.$inferSelect;
type GpuSessionStatus = GpuRow['status'];

/** A drizzle postgres-js client (or a compatible one) the store reads/writes through. */
export type GpuDrizzleClient = ReturnType<typeof drizzle>;

/**
 * Map a drizzle `gpu_sessions` row onto the contracts `GpuSession`. `instanceFingerprint` is jsonb
 * on the row (its `capturedAt` round-trips as a string) — re-validate it through the schema so the
 * domain object carries a real `Date`. Throws on a malformed fingerprint; callers wrap in try/catch.
 */
function toGpuSession(row: GpuRow): GpuSession {
  const fingerprint: GpuSessionFingerprint = GpuSessionFingerprintSchema.parse(row.instanceFingerprint);
  return {
    id: row.id as GpuSessionId,
    provider: row.provider,
    instanceFingerprint: fingerprint,
    endpointUrl: row.endpointUrl,
    triggeredBy: row.triggeredBy as GpuTriggeredBy,
    ...(row.triggerActor !== null ? { triggerActor: row.triggerActor } : {}),
    status: row.status,
    startedAt: row.startedAt,
    ...(row.activatedAt !== null ? { activatedAt: row.activatedAt } : {}),
    ...(row.drainingStartedAt !== null ? { drainingStartedAt: row.drainingStartedAt } : {}),
    ...(row.endedAt !== null ? { endedAt: row.endedAt } : {}),
    wallclockBudgetMs: row.wallclockBudgetMs,
    ...(row.wallclockUsedMs !== null ? { wallclockUsedMs: row.wallclockUsedMs } : {}),
    ...(row.stageRunsExecutedCount !== null ? { stageRunsExecutedCount: row.stageRunsExecutedCount } : {}),
    ...(row.terminationReason !== null ? { terminationReason: row.terminationReason as GpuTerminationReason } : {}),
  };
}

/** Build the mutable subset of a `gpu_sessions` update from a Partial<GpuSession> patch. */
function toUpdatePatch(patch: Partial<GpuSession>): Partial<typeof gpuSessionsTable.$inferInsert> {
  const out: Partial<typeof gpuSessionsTable.$inferInsert> = {};
  if (patch.provider !== undefined) out.provider = patch.provider;
  if (patch.instanceFingerprint !== undefined) out.instanceFingerprint = patch.instanceFingerprint;
  if (patch.endpointUrl !== undefined) out.endpointUrl = patch.endpointUrl;
  if (patch.triggeredBy !== undefined) out.triggeredBy = patch.triggeredBy;
  if (patch.triggerActor !== undefined) out.triggerActor = patch.triggerActor;
  if (patch.status !== undefined) out.status = patch.status as GpuSessionStatus;
  if (patch.startedAt !== undefined) out.startedAt = patch.startedAt;
  if (patch.activatedAt !== undefined) out.activatedAt = patch.activatedAt;
  if (patch.drainingStartedAt !== undefined) out.drainingStartedAt = patch.drainingStartedAt;
  if (patch.endedAt !== undefined) out.endedAt = patch.endedAt;
  if (patch.wallclockBudgetMs !== undefined) out.wallclockBudgetMs = patch.wallclockBudgetMs;
  if (patch.wallclockUsedMs !== undefined) out.wallclockUsedMs = patch.wallclockUsedMs;
  if (patch.stageRunsExecutedCount !== undefined) out.stageRunsExecutedCount = patch.stageRunsExecutedCount;
  if (patch.terminationReason !== undefined) out.terminationReason = patch.terminationReason;
  return out;
}

function fail(prefix: string, e: unknown): Result<never> {
  return err(ErrorCode.INTERNAL, `${prefix}: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * Postgres-backed {@link GpuSessionStore} (Wave 2, DL-0021) — maps the GPU Session Manager's
 * persistence seam onto the canonical `gpu_sessions` table + `stage_runs.gpu_session_id`
 * cross-references (@specker/db). Mirrors the `createPgRunStore` adapter style: own a drizzle
 * client over a postgres-js connection, Result-typed, never throws across the boundary (CR-4).
 *
 * Pass a `databaseUrl` (a dedicated pool is created) — or inject an existing drizzle client via
 * `createPgGpuSessionStoreFromDb` to share the agent's pool.
 */
export function createPgGpuSessionStore(databaseUrl: string): GpuSessionStore {
  const sql = postgres(databaseUrl, { max: 4 });
  return createPgGpuSessionStoreFromDb(drizzle(sql));
}

/** Same store over an already-constructed drizzle client (shares the caller's connection pool). */
export function createPgGpuSessionStoreFromDb(db: GpuDrizzleClient): GpuSessionStore {
  return {
    async insertSession(session: GpuSession): Promise<Result<GpuSessionId>> {
      try {
        const rows = await db
          .insert(gpuSessionsTable)
          .values({
            id: session.id,
            provider: session.provider,
            instanceFingerprint: session.instanceFingerprint,
            endpointUrl: session.endpointUrl,
            triggeredBy: session.triggeredBy,
            triggerActor: session.triggerActor ?? null,
            status: session.status as GpuSessionStatus,
            startedAt: session.startedAt,
            activatedAt: session.activatedAt ?? null,
            drainingStartedAt: session.drainingStartedAt ?? null,
            endedAt: session.endedAt ?? null,
            wallclockBudgetMs: session.wallclockBudgetMs,
            wallclockUsedMs: session.wallclockUsedMs ?? null,
            stageRunsExecutedCount: session.stageRunsExecutedCount ?? null,
            terminationReason: session.terminationReason ?? null,
          })
          .returning({ id: gpuSessionsTable.id });
        const inserted = rows[0];
        if (inserted === undefined) {
          return err(ErrorCode.INTERNAL, 'pg gpu-store insertSession: no row returned');
        }
        return ok(inserted.id as GpuSessionId);
      } catch (e) {
        return fail('pg gpu-store insertSession', e);
      }
    },

    async getSession(id: GpuSessionId): Promise<Result<GpuSession>> {
      try {
        const rows = await db.select().from(gpuSessionsTable).where(eq(gpuSessionsTable.id, id)).limit(1);
        const row = rows[0];
        if (row === undefined) {
          return err(ErrorCode.RUN_NOT_FOUND, `pg gpu-store getSession: session ${id} not found`);
        }
        return ok(toGpuSession(row));
      } catch (e) {
        return fail('pg gpu-store getSession', e);
      }
    },

    async updateSession(id: GpuSessionId, patch: Partial<GpuSession>): Promise<Result<void>> {
      const set = toUpdatePatch(patch);
      if (Object.keys(set).length === 0) {
        return ok(undefined);
      }
      try {
        await db.update(gpuSessionsTable).set(set).where(eq(gpuSessionsTable.id, id));
        return ok(undefined);
      } catch (e) {
        return fail('pg gpu-store updateSession', e);
      }
    },

    async listActiveSessions(): Promise<Result<GpuSession[]>> {
      try {
        const rows = await db.select().from(gpuSessionsTable);
        const out: GpuSession[] = [];
        for (const row of rows) {
          if (row.status === 'provisioning' || row.status === 'active' || row.status === 'draining') {
            out.push(toGpuSession(row));
          }
        }
        return ok(out);
      } catch (e) {
        return fail('pg gpu-store listActiveSessions', e);
      }
    },

    async listPendingOnGpuStages(): Promise<Result<PendingOnGpuStage[]>> {
      try {
        // status='queued' AND execution_mode='on-gpu' AND gpu_session_id IS NULL (Cap 1.4.2).
        const rows = await db
          .select({
            id: stageRunsTable.id,
            stageName: stageRunsTable.stageName,
            pipelineRunId: stageRunsTable.pipelineRunId,
            startedAt: stageRunsTable.startedAt,
          })
          .from(stageRunsTable)
          .where(
            and(
              eq(stageRunsTable.status, 'queued'),
              eq(stageRunsTable.executionMode, 'on-gpu'),
              isNull(stageRunsTable.gpuSessionId),
            ),
          );
        return ok(
          rows.map((r) => ({
            stageRunId: r.id as StageRunId,
            stageName: r.stageName,
            pipelineRunId: r.pipelineRunId,
            // stage_runs has no explicit queuedAt column; startedAt is NULL while queued, so the
            // pool's ordering anchor is the row's lifecycle start (epoch fallback keeps FIFO stable).
            queuedAt: r.startedAt ?? new Date(0),
          })),
        );
      } catch (e) {
        return fail('pg gpu-store listPendingOnGpuStages', e);
      }
    },

    async bindStageToSession(stageRunId: StageRunId, sessionId: GpuSessionId): Promise<Result<void>> {
      try {
        // Set the gpu_session_id FK + transition the StageRun to running (dispatch, BR-407).
        await db
          .update(stageRunsTable)
          .set({ gpuSessionId: sessionId, status: 'running', startedAt: new Date() })
          .where(eq(stageRunsTable.id, stageRunId));
        return ok(undefined);
      } catch (e) {
        return fail('pg gpu-store bindStageToSession', e);
      }
    },
  };
}
