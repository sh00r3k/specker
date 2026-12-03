import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, and, desc, sql as dsql } from 'drizzle-orm';
import { projectsTable, notesTable, embeddingChunksTable } from '@specker/db';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import { embedText } from '@specker/llm-client';
import type {
  MemoryService,
  NoteCategory,
  NoteAuthor,
  NoteRecord,
  EmbeddingCollection,
  MemoryHit,
} from '@specker/tool-registry';

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Inject the embeddings call (llm-client embedText, pre-bound to the embed endpoint/model). */
export type EmbedFn = (text: string) => Promise<Result<number[]>>;

/** Pre-bind embedText to an embed endpoint/model — what apps pass to createPgMemoryService. */
export function createEmbedFn(cfg: { baseUrl: string; apiKey: string; model: string }): EmbedFn {
  return (text) => embedText({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model, input: text });
}

/**
 * Postgres-backed NoteKeeper + semantic memory (Cap 3.1.6 / 2.3.2 / 2.3.3). Notes (`note_*`) need
 * only the DB; embeddings (`memory_*`) also need an `embed` fn. Both are scoped to a Project
 * (auto-created by slug). Notes are never auto-deleted (BR-502).
 */
export function createPgMemoryService(databaseUrl: string, opts: { embed?: EmbedFn } = {}): MemoryService {
  const sql = postgres(databaseUrl, { max: 4 });
  const db = drizzle(sql);
  const embed = opts.embed;

  async function ensureProjectId(slug: string): Promise<Result<string>> {
    const found = await db.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.slug, slug)).limit(1);
    if (found[0] !== undefined) return ok(found[0].id);
    const inserted = await db
      .insert(projectsTable)
      .values({ slug, localPath: slug })
      .onConflictDoNothing()
      .returning({ id: projectsTable.id });
    if (inserted[0] !== undefined) return ok(inserted[0].id);
    // Lost an insert race — re-select.
    const again = await db.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.slug, slug)).limit(1);
    return again[0] !== undefined ? ok(again[0].id) : err(ErrorCode.INTERNAL, `could not resolve project '${slug}'`);
  }

  return {
    async writeNote(i): Promise<Result<{ id: string }>> {
      try {
        const project = await ensureProjectId(i.projectSlug);
        if (!project.ok) return project;
        const rows = await db
          .insert(notesTable)
          .values({ projectId: project.data, category: i.category, content: i.content, author: i.author })
          .returning({ id: notesTable.id });
        const row = rows[0];
        return row === undefined ? err(ErrorCode.INTERNAL, 'note insert returned no row') : ok({ id: row.id });
      } catch (e) {
        return err(ErrorCode.INTERNAL, `note write failed: ${msg(e)}`);
      }
    },

    async readNotes(i): Promise<Result<NoteRecord[]>> {
      try {
        const proj = await db.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.slug, i.projectSlug)).limit(1);
        const projectId = proj[0]?.id;
        if (projectId === undefined) return ok([]); // unknown project → no notes yet
        const limit = i.limit ?? 10;
        const where =
          i.category !== undefined
            ? and(eq(notesTable.projectId, projectId), eq(notesTable.category, i.category))
            : eq(notesTable.projectId, projectId);
        const rows = await db.select().from(notesTable).where(where).orderBy(desc(notesTable.createdAt)).limit(limit);
        return ok(
          rows.map((r) => ({
            id: r.id,
            category: r.category as NoteCategory,
            content: r.content,
            author: r.author as NoteAuthor,
            createdAt: r.createdAt.toISOString(),
          })),
        );
      } catch (e) {
        return err(ErrorCode.INTERNAL, `note read failed: ${msg(e)}`);
      }
    },

    async storeEmbedding(i): Promise<Result<{ id: string }>> {
      if (embed === undefined) return err(ErrorCode.INVALID_INPUT, 'semantic memory unavailable: no embed backend configured');
      try {
        const vec = await embed(i.content);
        if (!vec.ok) return vec;
        const project = await ensureProjectId(i.projectSlug);
        if (!project.ok) return project;
        const contentHash = createHash('sha256').update(i.content).digest('hex');
        const rows = await db
          .insert(embeddingChunksTable)
          .values({ projectId: project.data, collection: i.collection, content: i.content, contentHash, vector: vec.data })
          .onConflictDoNothing()
          .returning({ id: embeddingChunksTable.id });
        const row = rows[0];
        if (row !== undefined) return ok({ id: row.id });
        // Duplicate (same project+collection+hash) — return the existing chunk's id.
        const existing = await db
          .select({ id: embeddingChunksTable.id })
          .from(embeddingChunksTable)
          .where(and(eq(embeddingChunksTable.projectId, project.data), eq(embeddingChunksTable.contentHash, contentHash)))
          .limit(1);
        return existing[0] !== undefined ? ok({ id: existing[0].id }) : err(ErrorCode.INTERNAL, 'embedding insert returned no row');
      } catch (e) {
        return err(ErrorCode.INTERNAL, `memory store failed: ${msg(e)}`);
      }
    },

    async searchEmbeddings(i): Promise<Result<MemoryHit[]>> {
      if (embed === undefined) return err(ErrorCode.INVALID_INPUT, 'semantic memory unavailable: no embed backend configured');
      try {
        const proj = await db.select({ id: projectsTable.id }).from(projectsTable).where(eq(projectsTable.slug, i.projectSlug)).limit(1);
        const projectId = proj[0]?.id;
        if (projectId === undefined) return ok([]); // nothing stored for this project yet
        const vec = await embed(i.query);
        if (!vec.ok) return vec;
        const k = i.k ?? 5;
        const literal = `[${vec.data.join(',')}]`;
        // pgvector cosine distance `<=>`; similarity score = 1 - distance.
        const where =
          i.collection !== undefined
            ? and(eq(embeddingChunksTable.projectId, projectId), eq(embeddingChunksTable.collection, i.collection))
            : eq(embeddingChunksTable.projectId, projectId);
        const rows = await db
          .select({
            content: embeddingChunksTable.content,
            collection: embeddingChunksTable.collection,
            sourceRef: embeddingChunksTable.sourceRef,
            distance: dsql<number>`${embeddingChunksTable.vector} <=> ${literal}::vector`,
          })
          .from(embeddingChunksTable)
          .where(where)
          .orderBy(dsql`${embeddingChunksTable.vector} <=> ${literal}::vector`)
          .limit(k);
        return ok(
          rows.map((r) => ({
            content: r.content,
            score: 1 - Number(r.distance),
            collection: r.collection as EmbeddingCollection,
            sourceRef: r.sourceRef,
          })),
        );
      } catch (e) {
        return err(ErrorCode.INTERNAL, `memory search failed: ${msg(e)}`);
      }
    },
  };
}
