import { check, index, jsonb, pgTable, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { pipelineRunStatusEnum, triggerSourceEnum } from '../enums.js'

export type RunId = string & { readonly __brand: 'RunId' }

export const pipelineRunsTable = pgTable('pipeline_runs', {
  id:              uuid('id').primaryKey().defaultRandom(),
  templateId:      varchar('template_id', { length: 128 }).notNull(),
  templateVersion: varchar('template_version', { length: 32 }).notNull(),
  triggeredBy:     triggerSourceEnum('triggered_by').notNull(),
  triggerActor:    varchar('trigger_actor', { length: 256 }),
  input:           jsonb('input').notNull(),
  status:          pipelineRunStatusEnum('status').notNull().default('queued'),
  startedAt:       timestamp('started_at', { withTimezone: true }),
  finishedAt:      timestamp('finished_at', { withTimezone: true }),
  output:          jsonb('output'),
  failureReason:   text('failure_reason'),
  correlationId:   varchar('correlation_id', { length: 64 }).notNull().unique(),
  createdAt:       timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byStatus:     index('pipeline_runs_by_status').on(t.status),
  byTemplateId: index('pipeline_runs_by_template_id').on(t.templateId),
  byCreatedAt:  index('pipeline_runs_by_created_at_desc').on(t.createdAt.desc()),
  // terminal status → finishedAt must be present (domain-model.md § PipelineRun invariants)
  terminalFinishedAt: check(
    'pipeline_runs_terminal_has_finished_at',
    sql`(status NOT IN ('succeeded','failed','cancelled')) OR (finished_at IS NOT NULL)`,
  ),
}))

export type PipelineRun    = typeof pipelineRunsTable.$inferSelect
export type NewPipelineRun = typeof pipelineRunsTable.$inferInsert
