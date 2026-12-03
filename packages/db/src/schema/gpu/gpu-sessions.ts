import { check, index, integer, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { gpuSessionStatusEnum, gpuTerminationReasonEnum, gpuTriggeredByEnum } from '../enums.js'

export type GpuSessionId = string & { readonly __brand: 'GpuSessionId' }

// Spec: domain-model.md § GpuSession (Wave 2, DL-0021)
export const gpuSessionsTable = pgTable('gpu_sessions', {
  id:                     uuid('id').primaryKey().defaultRandom(),
  provider:               varchar('provider', { length: 64 }).notNull(),
  // GpuSessionFingerprint value object (sshHostKeyFingerprint / tlsCertFingerprintSha256 / providerInstanceId / capturedAt)
  instanceFingerprint:    jsonb('instance_fingerprint').notNull(),
  endpointUrl:            varchar('endpoint_url', { length: 1024 }).notNull(),
  triggeredBy:            gpuTriggeredByEnum('triggered_by').notNull(),
  triggerActor:           varchar('trigger_actor', { length: 256 }),
  status:                 gpuSessionStatusEnum('status').notNull().default('provisioning'),
  startedAt:              timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  activatedAt:            timestamp('activated_at', { withTimezone: true }),
  drainingStartedAt:      timestamp('draining_started_at', { withTimezone: true }),
  endedAt:                timestamp('ended_at', { withTimezone: true }),
  wallclockBudgetMs:      integer('wallclock_budget_ms').notNull(),
  wallclockUsedMs:        integer('wallclock_used_ms'),
  stageRunsExecutedCount: integer('stage_runs_executed_count'),
  terminationReason:      gpuTerminationReasonEnum('termination_reason'),
}, (t) => ({
  byStatus:   index('gpu_sessions_by_status').on(t.status),
  byProvider: index('gpu_sessions_by_provider').on(t.provider),
  // terminal status 'ended' → endedAt + terminationReason present (domain-model.md § GpuSession invariants)
  endedHasReason: check(
    'gpu_sessions_ended_has_reason',
    sql`(status <> 'ended') OR (ended_at IS NOT NULL AND termination_reason IS NOT NULL)`,
  ),
}))

export type GpuSession    = typeof gpuSessionsTable.$inferSelect
export type NewGpuSession = typeof gpuSessionsTable.$inferInsert
