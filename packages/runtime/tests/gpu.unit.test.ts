/**
 * @spec US-040 — batch on-gpu stages in a rented session (freeze-on-enqueue + execution).
 * @spec ADR-0017 — freeze digests the capsule sources; BR-407 — suspend/resume across the boundary.
 * @verifies createGpuRuntime.makeGpuRouting persists a frozen capsule (digest over sources) and
 *           executeSession runs each bound stage against the session endpoint + records the outcome.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, isOk, type Result } from '@specker/contracts';
import type { GpuSession, GpuSessionId, StageRunId } from '@specker/contracts';
import { createGpuRuntime, type GpuExecFn } from '../src/gpu.js';
import type { GpuPool, BoundStage } from '../src/gpu-pool.js';
import type { GpuDrizzleClient } from '../src/pg-gpu-store.js';
import type { GpuSessionStore } from '@specker/gpu-session-manager';
import type { EphemeralAllowlist as LlmEphemeralAllowlist } from '@specker/llm-client';
import type { ContextAssembler } from '@specker/context-pipeline';
import type { Logger } from '@specker/observability';

const sess = 'gs-1' as GpuSessionId;
const session = { id: sess, endpointUrl: 'http://127.0.0.1:11440/v1' } as unknown as GpuSession;

function runtime(over: {
  bound?: BoundStage[];
  executeCapsule?: (endpointUrl: string, input: unknown) => Promise<Result<unknown>>;
} = {}): {
  rt: ReturnType<typeof createGpuRuntime>;
  enqueue: ReturnType<typeof vi.fn>;
  complete: ReturnType<typeof vi.fn>;
} {
  const enqueue = vi.fn(async () => ok('sr-new' as StageRunId));
  const complete = vi.fn(async () => ok(undefined));
  const pool = {
    enqueueFrozenStage: enqueue,
    loadBoundStages: async () => ok(over.bound ?? []),
    completeStage: complete,
  } as unknown as GpuPool;
  const store = { async getSession(): Promise<Result<GpuSession>> { return ok(session); } } as unknown as GpuSessionStore;
  const rt = createGpuRuntime({
    db: {} as unknown as GpuDrizzleClient,
    exec: (async () => ok({ stdout: '', exitCode: 0 })) as GpuExecFn,
    contextAssembler: {} as unknown as ContextAssembler,
    ephemeralAllowlist: { register: () => {}, unregister: () => {} } as unknown as LlmEphemeralAllowlist,
    logger: { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger,
    executeCapsule: over.executeCapsule ?? (async () => ok({ content: 'ran on gpu' })),
    store,
    pool,
    now: () => new Date(0),
  });
  return { rt, enqueue, complete };
}

describe('runtime :: createGpuRuntime', () => {
  it('makeGpuRouting freezes + enqueues a capsule with a digest over its sources', async () => {
    const { rt, enqueue } = runtime();
    const routing = rt.makeGpuRouting({ pipelineRunId: 'pr-1', templateId: 'demo' });
    expect(routing.ephemeralMode).toBe(true);
    const r = await routing.freezeAndEnqueue?.({
      stageName: 'heavy',
      attemptNumber: 1,
      input: { systemPrompt: 'sys' },
      sources: [{ sourceRef: 'stage:heavy:prompt', content: 'do the heavy thing' }],
    });
    expect(r !== undefined && isOk(r)).toBe(true);
    expect(enqueue).toHaveBeenCalledOnce();
    const arg = enqueue.mock.calls[0]?.[0] as { pipelineRunId: string; inputDigest: { sha256: string }[] };
    expect(arg.pipelineRunId).toBe('pr-1');
    expect(arg.inputDigest[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('executeSession runs each bound stage against the endpoint + marks it succeeded', async () => {
    const seenEndpoints: string[] = [];
    const { rt, complete } = runtime({
      bound: [
        { stageRunId: 'sr-a' as StageRunId, stageName: 'a', input: { x: 1 } },
        { stageRunId: 'sr-b' as StageRunId, stageName: 'b', input: { x: 2 } },
      ],
      executeCapsule: async (endpointUrl) => { seenEndpoints.push(endpointUrl); return ok({ ok: true }); },
    });
    const r = await rt.executeSession(sess);
    expect(isOk(r) && r.data).toBe(2);
    expect(seenEndpoints).toEqual(['http://127.0.0.1:11440/v1', 'http://127.0.0.1:11440/v1']);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete).toHaveBeenCalledWith('sr-a', 'succeeded', { ok: true });
  });

  it('executeSession records a failed capsule and does not count it', async () => {
    const { rt, complete } = runtime({
      bound: [{ stageRunId: 'sr-a' as StageRunId, stageName: 'a', input: {} }],
      executeCapsule: async () => err(ErrorCode.LLM_CALL_FAILED, 'endpoint 500'),
    });
    const r = await rt.executeSession(sess);
    expect(isOk(r) && r.data).toBe(0);
    expect(complete).toHaveBeenCalledWith('sr-a', 'failed', null, 'endpoint 500');
  });
});
