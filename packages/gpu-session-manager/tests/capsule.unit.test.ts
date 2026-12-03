/**
 * @spec ADR-0017 — eager work-capsule freeze: digest over source artifacts + zero-LLM staleness gate.
 * @verifies freeze computes (sourceRef, sha256) over the assembled sources and threads acceptance;
 *           checkStaleness compares current hashes to the frozen digest (fresh / changed / not-frozen).
 */
import { describe, it, expect } from 'vitest';
import { ok, isOk, type Result } from '@specker/contracts';
import type { StageRunId, InputDigestEntry, AcceptanceGate } from '@specker/contracts';
import { createCapsuleFreezer, type AssembledStageContext } from '../src/capsule.js';

const sid = 'sr-1' as StageRunId;
const gate: AcceptanceGate = { id: 'g1', gateClass: 'deterministic', tool: 'expectFiles' };
const ctx = (content: string): AssembledStageContext => ({
  input: { prompt: 'do it' },
  sources: [{ sourceRef: 'file:a.ts', content }],
  acceptance: [gate],
});

describe('gpu-session-manager :: createCapsuleFreezer', () => {
  it('freeze digests each source + carries acceptance through', async () => {
    const f = createCapsuleFreezer({
      assembleContext: async (): Promise<Result<AssembledStageContext>> => ok(ctx('hello')),
      loadFrozenDigest: async (): Promise<Result<readonly InputDigestEntry[] | null>> => ok(null),
    });
    const r = await f.freeze(sid);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.inputDigest).toHaveLength(1);
      expect(r.data.inputDigest[0]?.sourceRef).toBe('file:a.ts');
      expect(r.data.inputDigest[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.data.acceptance).toEqual([gate]);
    }
  });

  it('checkStaleness: fresh when the source is unchanged', async () => {
    const frozen = (await createCapsuleFreezer({
      assembleContext: async () => ok(ctx('hello')),
      loadFrozenDigest: async () => ok(null),
    }).freeze(sid)) as Extract<Awaited<ReturnType<ReturnType<typeof createCapsuleFreezer>['freeze']>>, { ok: true }>;
    const f = createCapsuleFreezer({
      assembleContext: async () => ok(ctx('hello')),
      loadFrozenDigest: async () => ok(frozen.data.inputDigest),
    });
    const r = await f.checkStaleness(sid);
    expect(isOk(r) && r.data.fresh).toBe(true);
  });

  it('checkStaleness: stale when a source changed', async () => {
    const f = createCapsuleFreezer({
      assembleContext: async () => ok(ctx('CHANGED')),
      loadFrozenDigest: async () =>
        ok([{ sourceRef: 'file:a.ts', sha256: 'a'.repeat(64) }] as InputDigestEntry[]),
    });
    const r = await f.checkStaleness(sid);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.fresh).toBe(false);
      expect(r.data.staleSources).toContain('file:a.ts');
    }
  });

  it('checkStaleness: not-frozen → stale', async () => {
    const f = createCapsuleFreezer({
      assembleContext: async () => ok(ctx('hello')),
      loadFrozenDigest: async () => ok(null),
    });
    const r = await f.checkStaleness(sid);
    expect(isOk(r) && !r.data.fresh).toBe(true);
  });
});
