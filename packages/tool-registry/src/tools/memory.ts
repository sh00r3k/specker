import { basename } from 'node:path';
import { z } from 'zod';
import { ok, type Result } from '@specker/contracts';
import type { ToolDefinition } from '../registry.js';

// Domain enums (domain-model.md § Note). Kept here so the tools own their contract; the pg
// MemoryService maps them onto the note_category / note_author Postgres enums.
export const noteCategorySchema = z.enum(['progress', 'decisions', 'bugs', 'general']);
export const noteAuthorSchema = z.enum(['agent', 'human', 'pipeline']);
export const embeddingCollectionSchema = z.enum(['conversations', 'decisions', 'code-context', 'agent-reports']);
export type NoteCategory = z.infer<typeof noteCategorySchema>;
export type NoteAuthor = z.infer<typeof noteAuthorSchema>;
export type EmbeddingCollection = z.infer<typeof embeddingCollectionSchema>;

export interface MemoryHit {
  content: string;
  score: number;
  collection: EmbeddingCollection;
  sourceRef: string | null;
}

export interface NoteRecord {
  id: string;
  category: NoteCategory;
  content: string;
  author: NoteAuthor;
  createdAt: string;
}

/**
 * Persistent project memory (NoteKeeper — Cap 3.1.6 / 2.3.3). Abstract so tool-registry stays
 * free of a DB dependency; the Postgres implementation lives in @specker/runtime. Notes are
 * scoped to a Project (by slug, derived from the workspace).
 */
export interface MemoryService {
  writeNote(i: {
    projectSlug: string;
    category: NoteCategory;
    content: string;
    author: NoteAuthor;
  }): Promise<Result<{ id: string }>>;
  readNotes(i: { projectSlug: string; category?: NoteCategory; limit?: number }): Promise<Result<NoteRecord[]>>;
  /** Embed `content` and store it for semantic recall (pgvector — Cap 2.3.2). */
  storeEmbedding(i: {
    projectSlug: string;
    collection: EmbeddingCollection;
    content: string;
  }): Promise<Result<{ id: string }>>;
  /** Embed `query` and return the top-k most similar chunks (cosine). */
  searchEmbeddings(i: {
    projectSlug: string;
    query: string;
    collection?: EmbeddingCollection;
    k?: number;
  }): Promise<Result<MemoryHit[]>>;
}

/** Workspace dir → a stable kebab project slug. `.` / empty → the cwd basename, else `default`. */
export function projectSlugOf(workspaceDir: string | undefined): string {
  const base = basename(workspaceDir === undefined || workspaceDir === '' ? process.cwd() : workspaceDir);
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'default' : slug;
}

/** note_write — append a markdown note to the current project's memory (BR-502: never auto-deleted). */
export function createNoteWriteTool(memory: MemoryService): ToolDefinition<
  { content: string; category?: NoteCategory },
  { id: string }
> {
  return {
    id: 'note_write',
    description: 'Save a persistent project note (category: progress|decisions|bugs|general). Notes survive across runs.',
    inputSchema: z.object({ content: z.string().min(1), category: noteCategorySchema.optional() }),
    outputSchema: z.object({ id: z.string() }),
    requiresWorkspace: true,
    sandboxLevel: 'none',
    sideEffecting: true,
    timeoutMs: 5000,
    exec(input, ctx) {
      return memory.writeNote({
        projectSlug: projectSlugOf(ctx.workspaceDir),
        category: input.category ?? 'general',
        content: input.content,
        author: 'agent',
      });
    },
  };
}

/** note_read — fetch recent project notes (optionally by category). Read-only. */
export function createNoteReadTool(memory: MemoryService): ToolDefinition<
  { category?: NoteCategory; limit?: number },
  { notes: NoteRecord[] }
> {
  return {
    id: 'note_read',
    description: 'Read recent persistent project notes (optionally filtered by category).',
    inputSchema: z.object({ category: noteCategorySchema.optional(), limit: z.number().int().min(1).max(100).optional() }),
    outputSchema: z.object({ notes: z.array(z.any()) }),
    requiresWorkspace: true,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs: 5000,
    async exec(input, ctx) {
      const res = await memory.readNotes({
        projectSlug: projectSlugOf(ctx.workspaceDir),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      return res.ok ? ok({ notes: res.data }) : res;
    },
  };
}

/** memory_store — embed + persist a text chunk for later semantic recall (pgvector). */
export function createMemoryStoreTool(memory: MemoryService): ToolDefinition<
  { content: string; collection?: EmbeddingCollection },
  { id: string }
> {
  return {
    id: 'memory_store',
    description: 'Embed and store a text snippet in semantic memory for later recall (collection: conversations|decisions|code-context|agent-reports).',
    inputSchema: z.object({ content: z.string().min(1), collection: embeddingCollectionSchema.optional() }),
    outputSchema: z.object({ id: z.string() }),
    requiresWorkspace: true,
    sandboxLevel: 'none',
    sideEffecting: true,
    timeoutMs: 15000,
    exec(input, ctx) {
      return memory.storeEmbedding({
        projectSlug: projectSlugOf(ctx.workspaceDir),
        collection: input.collection ?? 'agent-reports',
        content: input.content,
      });
    },
  };
}

/** memory_search — embed the query and return the top-k most similar stored chunks (cosine). */
export function createMemorySearchTool(memory: MemoryService): ToolDefinition<
  { query: string; k?: number; collection?: EmbeddingCollection },
  { hits: MemoryHit[] }
> {
  return {
    id: 'memory_search',
    description: 'Semantic search over stored memory; returns the top-k most similar snippets to the query.',
    inputSchema: z.object({
      query: z.string().min(1),
      k: z.number().int().min(1).max(50).optional(),
      collection: embeddingCollectionSchema.optional(),
    }),
    outputSchema: z.object({ hits: z.array(z.any()) }),
    requiresWorkspace: true,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs: 15000,
    async exec(input, ctx) {
      const res = await memory.searchEmbeddings({
        projectSlug: projectSlugOf(ctx.workspaceDir),
        query: input.query,
        ...(input.collection !== undefined ? { collection: input.collection } : {}),
        ...(input.k !== undefined ? { k: input.k } : {}),
      });
      return res.ok ? ok({ hits: res.data }) : res;
    },
  };
}
