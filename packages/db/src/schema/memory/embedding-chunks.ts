import { index, pgTable, text, timestamp, unique, uuid, varchar, vector } from 'drizzle-orm/pg-core'
import { embeddingCollectionEnum } from '../enums.js'
import { projectsTable } from './projects.js'

// LOCKED at 768 — nomic-embed-text-v1.5 (ADR-0004 / D-08, decided 2026-05-21).
// Changing this requires a full column rebuild + re-embed of all chunks + a new DL entry.
const EMBED_DIM = 768 as const

export type EmbeddingId = string & { readonly __brand: 'EmbeddingId' }

export const embeddingChunksTable = pgTable('embedding_chunks', {
  id:          uuid('id').primaryKey().defaultRandom(),
  // nullable: NULL means global chunk (cross-project scope); non-null scopes to a project
  projectId:   uuid('project_id').references(() => projectsTable.id, { onDelete: 'cascade' }),
  collection:  embeddingCollectionEnum('collection').notNull(),
  content:     text('content').notNull(),
  contentHash: varchar('content_hash', { length: 64 }).notNull(),
  vector:      vector('vector', { dimensions: EMBED_DIM }).notNull(),
  sourceRef:   varchar('source_ref', { length: 512 }),
  createdAt:   timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // per-project dedup: same text may exist once per (project, collection) pair.
  // nullsNotDistinct ensures global chunks (project_id IS NULL) also dedup among themselves (Postgres 16+).
  // This prevents cross-project chunk bleed, which matters for P-2 NDA-isolated workspaces.
  hashPerProjectCollection: unique('embedding_chunks_hash_per_project_collection')
    .on(t.projectId, t.collection, t.contentHash)
    .nullsNotDistinct(),
  // HNSW index for sub-linear cosine similarity search via pgvector
  hnswIdx: index('embedding_chunks_hnsw').using('hnsw', t.vector.op('vector_cosine_ops')),
}))

export type EmbeddingChunk    = typeof embeddingChunksTable.$inferSelect
export type NewEmbeddingChunk = typeof embeddingChunksTable.$inferInsert
