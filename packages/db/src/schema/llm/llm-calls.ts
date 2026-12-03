import { check, index, integer, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { llmCallStatusEnum } from '../enums.js'
import { pipelineRunsTable } from '../orchestration/pipeline-runs.js'
import { stageRunsTable } from '../orchestration/stage-runs.js'

export type LlmCallId = string & { readonly __brand: 'LlmCallId' }

export const llmCallsTable = pgTable('llm_calls', {
  id:               uuid('id').primaryKey().defaultRandom(),
  pipelineRunId:    uuid('pipeline_run_id').notNull().references(() => pipelineRunsTable.id, { onDelete: 'cascade' }),
  stageRunId:       uuid('stage_run_id').notNull().references(() => stageRunsTable.id, { onDelete: 'cascade' }),
  role:             varchar('role', { length: 64 }).notNull(),
  modelName:        varchar('model_name', { length: 256 }).notNull(),
  promptTokens:     integer('prompt_tokens').notNull(),
  completionTokens: integer('completion_tokens').notNull(),
  latencyMs:        integer('latency_ms').notNull(),
  status:           llmCallStatusEnum('status').notNull(),
  failureReason:    text('failure_reason'),
  traceSpanId:      varchar('trace_span_id', { length: 32 }).notNull(),
  startedAt:        timestamp('started_at', { withTimezone: true }).notNull(),
}, (t) => ({
  byPipelineRun: index('llm_calls_by_pipeline_run').on(t.pipelineRunId),
  byStageRun:    index('llm_calls_by_stage_run').on(t.stageRunId),
  byStatus:      index('llm_calls_by_status').on(t.status),
  // all token/latency counters must be non-negative (BR-302)
  nonNeg: check(
    'llm_calls_nonneg',
    sql`prompt_tokens >= 0 AND completion_tokens >= 0 AND latency_ms >= 0`,
  ),
  // a succeeded call must have produced at least one completion token (BR-302, domain-model.md § LlmCall)
  succHasCompletion: check(
    'llm_calls_succeeded_has_completion',
    sql`status <> 'succeeded' OR completion_tokens > 0`,
  ),
}))

export type LlmCall    = typeof llmCallsTable.$inferSelect
export type NewLlmCall = typeof llmCallsTable.$inferInsert
