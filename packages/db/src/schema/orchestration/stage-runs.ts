import { integer, jsonb, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'
import { executionModeEnum, stageRunStatusEnum } from '../enums.js'
import { pipelineRunsTable } from './pipeline-runs.js'
import { gpuSessionsTable } from '../gpu/gpu-sessions.js'

export type StageRunId = string & { readonly __brand: 'StageRunId' }

export const stageRunsTable = pgTable('stage_runs', {
  id:            uuid('id').primaryKey().defaultRandom(),
  pipelineRunId: uuid('pipeline_run_id').notNull().references(() => pipelineRunsTable.id, { onDelete: 'cascade' }),
  stageName:     varchar('stage_name', { length: 128 }).notNull(),
  attemptNumber: integer('attempt_number').notNull(),
  status:        stageRunStatusEnum('status').notNull().default('queued'),
  // Wave 2 (DL-0021) — where the stage runs + which rented session executed it.
  // Default 'on-gpu' = behavioral preserve for pre-Wave-2 inserts (DL-0021 Locked answer #8:
  // existing stages auto-tag on-gpu; off-gpu is an explicit opt-in by the template author).
  executionMode: executionModeEnum('execution_mode').notNull().default('on-gpu'),
  gpuSessionId:  uuid('gpu_session_id').references(() => gpuSessionsTable.id, { onDelete: 'set null' }),
  // Capsule (ADR-0017) — frozen input digest for the stage; NULL for off-gpu / unfrozen.
  inputDigest:   jsonb('input_digest'),
  startedAt:     timestamp('started_at', { withTimezone: true }),
  finishedAt:    timestamp('finished_at', { withTimezone: true }),
  input:         jsonb('input').notNull(),
  output:        jsonb('output'),
  failureReason: text('failure_reason'),
}, (t) => ({
  // unique attempt enforces BR-003: attemptNumber uniqueness per stage per run
  uniqAttempt: unique('stage_runs_uniq_attempt').on(t.pipelineRunId, t.stageName, t.attemptNumber),
}))

export type StageRun    = typeof stageRunsTable.$inferSelect
export type NewStageRun = typeof stageRunsTable.$inferInsert
