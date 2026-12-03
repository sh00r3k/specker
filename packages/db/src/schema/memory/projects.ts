import { boolean, pgTable, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

export type ProjectId = string & { readonly __brand: 'ProjectId' }

export const projectsTable = pgTable('projects', {
  id:            uuid('id').primaryKey().defaultRandom(),
  slug:          varchar('slug', { length: 128 }).notNull().unique(),
  localPath:     varchar('local_path', { length: 1024 }).notNull(),
  repositoryUrl: varchar('repository_url', { length: 1024 }),
  // Wave 2 (DL-0021, BR-305) — per-project rented-GPU sovereignty flag.
  allowsRentedGpu: boolean('allows_rented_gpu').notNull().default(true),
  createdAt:     timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export type Project    = typeof projectsTable.$inferSelect
export type NewProject = typeof projectsTable.$inferInsert
