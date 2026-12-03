import { boolean, jsonb, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

export type CronScheduleId = string & { readonly __brand: 'CronScheduleId' }

export const cronSchedulesTable = pgTable('cron_schedules', {
  id:             uuid('id').primaryKey().defaultRandom(),
  templateId:     varchar('template_id', { length: 128 }).notNull(),
  cronExpression: varchar('cron_expression', { length: 64 }).notNull(),
  timezone:       varchar('timezone', { length: 64 }).notNull(),
  enabled:        boolean('enabled').notNull().default(true),
  lastTickAt:     timestamp('last_tick_at', { withTimezone: true }),
  // no FK constraint: lastRunId may outlive the referenced run after retention cleanup (BR-501)
  lastRunId:    uuid('last_run_id'),
  defaultInput:   jsonb('default_input').notNull(),
  createdAt:      timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export type CronSchedule    = typeof cronSchedulesTable.$inferSelect
export type NewCronSchedule = typeof cronSchedulesTable.$inferInsert
