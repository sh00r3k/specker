/**
 * @spec US-010 (docs/user-stories.md) — watchdog note report
 * @spec BR-502 (docs/business-rules.md) — notes persistence
 * @verifies NoteKeeper tools (note_write / note_read) — delegate to the MemoryService with a
 *           workspace-derived project slug, default category 'general', author 'agent'.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, isOk, type Result } from '@specker/contracts';
import {
  createNoteWriteTool,
  createNoteReadTool,
  createMemoryStoreTool,
  createMemorySearchTool,
  projectSlugOf,
  type MemoryService,
  type NoteRecord,
  type MemoryHit,
} from '../src/tools/memory.js';

function fakeMemory(over: Partial<MemoryService> = {}): MemoryService {
  return {
    writeNote: vi.fn(async () => ok({ id: 'note-1' }) as Result<{ id: string }>),
    readNotes: vi.fn(async () => ok([]) as Result<NoteRecord[]>),
    storeEmbedding: vi.fn(async () => ok({ id: 'emb-1' }) as Result<{ id: string }>),
    searchEmbeddings: vi.fn(async () => ok([]) as Result<MemoryHit[]>),
    ...over,
  };
}

describe('tools :: memory', () => {
  it('projectSlugOf derives a kebab slug from the workspace basename', () => {
    expect(projectSlugOf('/abs/path/My_App')).toBe('my-app');
    expect(projectSlugOf('/x/url-shortener')).toBe('url-shortener');
    expect(projectSlugOf('')).not.toBe(''); // falls back to cwd basename / 'default'
  });

  it('note_write delegates with slug, default category, author=agent', async () => {
    const mem = fakeMemory();
    const t = createNoteWriteTool(mem);
    const r = await t.exec({ content: 'progress today' }, { workspaceDir: '/proj/my-app' });
    expect(isOk(r)).toBe(true);
    expect(mem.writeNote).toHaveBeenCalledWith({
      projectSlug: 'my-app',
      category: 'general',
      content: 'progress today',
      author: 'agent',
    });
  });

  it('note_write honors an explicit category and is side-effecting', async () => {
    const mem = fakeMemory();
    const t = createNoteWriteTool(mem);
    await t.exec({ content: 'found a bug', category: 'bugs' }, { workspaceDir: '/proj/app' });
    expect(mem.writeNote).toHaveBeenCalledWith(expect.objectContaining({ category: 'bugs' }));
    expect(t.sideEffecting).toBe(true);
  });

  it('note_read returns notes and is read-only', async () => {
    const note: NoteRecord = { id: 'n1', category: 'progress', content: 'x', author: 'agent', createdAt: '2026-05-24T00:00:00Z' };
    const mem = fakeMemory({ readNotes: vi.fn(async () => ok([note]) as Result<NoteRecord[]>) });
    const t = createNoteReadTool(mem);
    const r = await t.exec({ category: 'progress', limit: 5 }, { workspaceDir: '/proj/app' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect((r.data as { notes: NoteRecord[] }).notes).toHaveLength(1);
    expect(mem.readNotes).toHaveBeenCalledWith({ projectSlug: 'app', category: 'progress', limit: 5 });
    expect(t.sideEffecting).toBe(false);
  });

  it('memory_store delegates with default collection agent-reports, side-effecting', async () => {
    const mem = fakeMemory();
    const t = createMemoryStoreTool(mem);
    await t.exec({ content: 'remember this decision' }, { workspaceDir: '/proj/app' });
    expect(mem.storeEmbedding).toHaveBeenCalledWith({
      projectSlug: 'app',
      collection: 'agent-reports',
      content: 'remember this decision',
    });
    expect(t.sideEffecting).toBe(true);
  });

  it('memory_search delegates query + k, returns hits, read-only', async () => {
    const hit: MemoryHit = { content: 'prior decision', score: 0.91, collection: 'decisions', sourceRef: null };
    const mem = fakeMemory({ searchEmbeddings: vi.fn(async () => ok([hit]) as Result<MemoryHit[]>) });
    const t = createMemorySearchTool(mem);
    const r = await t.exec({ query: 'what did we decide', k: 3, collection: 'decisions' }, { workspaceDir: '/proj/app' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect((r.data as { hits: MemoryHit[] }).hits[0]?.score).toBe(0.91);
    expect(mem.searchEmbeddings).toHaveBeenCalledWith({ projectSlug: 'app', query: 'what did we decide', k: 3, collection: 'decisions' });
    expect(t.sideEffecting).toBe(false);
  });
});
