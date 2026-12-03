import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { toolInvocationStatusEnum } from '../enums.js'
import { pipelineRunsTable } from '../orchestration/pipeline-runs.js'
import { stageRunsTable } from '../orchestration/stage-runs.js'

export type ToolInvocationId = string & { readonly __brand: 'ToolInvocationId' }

export const toolInvocationsTable = pgTable('tool_invocations', {
  id:              uuid('id').primaryKey().defaultRandom(),
  pipelineRunId:   uuid('pipeline_run_id').notNull().references(() => pipelineRunsTable.id, { onDelete: 'cascade' }),
  stageRunId:      uuid('stage_run_id').notNull().references(() => stageRunsTable.id, { onDelete: 'cascade' }),
  toolId:          varchar('tool_id', { length: 128 }).notNull(),
  input:           jsonb('input').notNull(),
  outputHash:      varchar('output_hash', { length: 64 }).notNull(),
  status:          toolInvocationStatusEnum('status').notNull(),
  failureReason:   text('failure_reason'),
  denyReason:      text('deny_reason'),
  overrideGranted: boolean('override_granted').notNull().default(false),
  durationMs:      integer('duration_ms').notNull(),
  startedAt:       timestamp('started_at', { withTimezone: true }).notNull(),
}, (t) => ({
  byPipelineRun: index('tool_invocations_by_pipeline_run').on(t.pipelineRunId),
  byToolId:      index('tool_invocations_by_tool_id').on(t.toolId),
  byStatus:      index('tool_invocations_by_status').on(t.status),
  // deny_reason must be set for any deny variant (domain-model.md § ToolInvocation, BR-201)
  denyReasonCheck: check(
    'tool_invocations_deny_reason_check',
    sql`(status NOT IN ('denied','denied_pending_override')) OR (deny_reason IS NOT NULL)`,
  ),
  // output_hash is always a sha256 lowercase hex string — 64 chars (domain invariant)
  outputHashCheck: check(
    'tool_invocations_output_hash_check',
    sql`output_hash ~ '^[0-9a-f]{64}$'`,
  ),
}))

export type ToolInvocation    = typeof toolInvocationsTable.$inferSelect
export type NewToolInvocation = typeof toolInvocationsTable.$inferInsert
