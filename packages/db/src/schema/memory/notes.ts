import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { noteCategoryEnum, noteAuthorEnum } from '../enums.js'
import { projectsTable } from './projects.js'

export type NoteId = string & { readonly __brand: 'NoteId' }

export const notesTable = pgTable('notes', {
  id:        uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projectsTable.id, { onDelete: 'cascade' }),
  category:  noteCategoryEnum('category').notNull(),
  content:   text('content').notNull(),
  author:    noteAuthorEnum('author').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // composite covers the dominant query pattern: fetch notes for a project filtered by category
  byProjectCategory: index('notes_by_project_category').on(t.projectId, t.category),
}))

export type Note    = typeof notesTable.$inferSelect
export type NewNote = typeof notesTable.$inferInsert
