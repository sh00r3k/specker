/**
 * @spec US-001 (docs/user-stories.md)
 * @verifies RunStore — in-memory + append-only JSONL persistence (save/get/list, last-write-wins).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOk } from '@specker/contracts';
import { createMemoryRunStore, createJsonlRunStore, type RunRecord } from '../src/run-store.js';

function rec(runId: string, status: RunRecord['status'] = 'succeeded'): RunRecord {
  return {
    runId,
    templateId: 'demo',
    status,
    startedAt: '2026-05-23T00:00:00.000Z',
    finishedAt: '2026-05-23T00:00:01.000Z',
    stages: [{ name: 'a', status: 'succeeded', attempts: 1 }],
  };
}

describe('runtime :: createMemoryRunStore', () => {
  it('save / get / list', async () => {
    const s = createMemoryRunStore();
    await s.save(rec('r1'));
    const got = await s.get('r1');
    expect(isOk(got) && got.data?.runId).toBe('r1');
    const miss = await s.get('nope');
    expect(isOk(miss) && miss.data).toBeUndefined();
    const list = await s.list();
    expect(isOk(list) && list.data).toHaveLength(1);
  });
});

describe('runtime :: createJsonlRunStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'specker-runs-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('persists across instances (append-only file)', async () => {
    const file = join(dir, 'runs.jsonl');
    await createJsonlRunStore(file).save(rec('r1'));
    await createJsonlRunStore(file).save(rec('r2', 'failed'));
    const fresh = createJsonlRunStore(file);
    const got = await fresh.get('r2');
    expect(isOk(got) && got.data?.status).toBe('failed');
    const list = await fresh.list();
    expect(isOk(list) && list.data.map((r) => r.runId)).toEqual(['r1', 'r2']);
  });

  it('get on an empty/missing store → undefined', async () => {
    const got = await createJsonlRunStore(join(dir, 'none.jsonl')).get('x');
    expect(isOk(got) && got.data).toBeUndefined();
  });

  it('last write wins for a repeated runId', async () => {
    const file = join(dir, 'runs.jsonl');
    const s = createJsonlRunStore(file);
    await s.save(rec('r1', 'succeeded'));
    await s.save(rec('r1', 'failed'));
    const got = await s.get('r1');
    expect(isOk(got) && got.data?.status).toBe('failed');
  });
});
