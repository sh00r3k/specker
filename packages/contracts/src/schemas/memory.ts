// § memory context — Project, Note, EmbeddingChunk
// Spec: docs/domain-model.md, contracts-extracted.yaml § memory
// BR-502 / US-010

import { z } from 'zod';

import { EmbeddingIdSchema, NoteIdSchema, ProjectIdSchema } from '../ids.js';
import {
  EmbeddingCollectionSchema,
  NoteAuthorSchema,
  NoteCategorySchema,
} from '../enums.js';

// private
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be a sha256 hex string (64 chars)');

// § Project — docs/domain-model.md#entity-project
// slug unique in DB; localPath must be absolute and verified to exist on create + boot
// Wave 2 (DL-0021, BR-305): allowsRentedGpu gates whether on-gpu stages of this project may run
// on a rented box. Default true (P-1 cost-driven); P-3 NDA projects opt out with false.
export const ProjectSchema = z.object({
  id: ProjectIdSchema,
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/, 'slug must be a lowercase kebab-case string'),
  localPath: z.string().min(1),
  repositoryUrl: z.string().url().optional(),
  allowsRentedGpu: z.boolean().default(true),
  createdAt: z.date(),
});
export type Project = z.infer<typeof ProjectSchema>;

// § Note — docs/domain-model.md#entity-note
// BR-502: notes are never auto-deleted — manual delete via CLI only
export const NoteSchema = z.object({
  id: NoteIdSchema,
  projectId: ProjectIdSchema,
  category: NoteCategorySchema,
  content: z.string().min(1),
  author: NoteAuthorSchema,
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type Note = z.infer<typeof NoteSchema>;

// § EmbeddingChunk — docs/domain-model.md#entity-embeddingchunk
// ADR-0004 / D-08: vector dim = 768 (nomic-embed-text-v1.5), locked — changing requires migration + re-embedding
// projectId NULL = global cross-project chunk
// contentHash unique within (projectId, collection); global chunks use NULLS NOT DISTINCT (Postgres 16+)
export const EmbeddingChunkSchema = z.object({
  id: EmbeddingIdSchema,
  projectId: ProjectIdSchema.optional(),
  collection: EmbeddingCollectionSchema,
  content: z.string().min(1),
  contentHash: Sha256HexSchema,
  vector: z.array(z.number()).length(768),
  sourceRef: z.string().optional(),
  createdAt: z.date(),
});
export type EmbeddingChunk = z.infer<typeof EmbeddingChunkSchema>;
