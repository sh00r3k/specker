/**
 * @spec US-040 (docs/user-stories.md)
 * @spec BR-101 (docs/business-rules.md)
 * @spec BR-305 (docs/business-rules.md)
 * @verifies /admin/gpu/* — admin-scope bearer auth (BR-101), provision/sessions/pending/stop/extend,
 *           and problem+json error mapping (RENTED_GPU_NOT_ALLOWED→409, RUN_NOT_FOUND→404,
 *           INVALID_INPUT→400). Offline via app.request() (no listen).
 */
import { describe, it, expect } from 'vitest';
import { ok, err, ErrorCode, type GpuSessionId, type GpuSession } from '@specker/contracts';
import { parseTemplate, createMemoryRunStore, type GpuRuntime, type PipelineTemplate } from '@specker/runtime';
import { createApp } from '../src/app.js';

type GpuManager = GpuRuntime['manager'];

const TPL = `
id: demo
stages:
  - name: work
    role: reason
    prompt: do work
    onFailure: fail-pipeline
`;
function template(): PipelineTemplate {
  const r = parseTemplate(TPL);
  if (!r.ok) throw new Error('bad fixture');
  return r.data;
}
const AUTH = { Authorization: 'Bearer secret' };
const SESSION_ID = '11111111-1111-4111-8111-111111111111' as GpuSessionId;

/** Minimal stub manager — each test overrides only the methods it exercises. */
function stubManager(over: Partial<GpuManager> = {}): GpuManager {
  return {
    provision: async () => ok(SESSION_ID),
    extend: async () => ok(undefined),
    stop: async () => ok(undefined),
    listActive: async () => ok([]),
    getPendingOnGpuStages: async () => ok([]),
    enqueueStage: async () => ok(undefined),
    ...over,
  };
}

function app(manager: GpuManager) {
  return createApp({
    token: 'secret',
    templates: [template()],
    baseUrl: 'http://h/x',
    apiKey: 'k',
    store: createMemoryRunStore(),
    gpuManager: manager,
  });
}

const postJson = (a: ReturnType<typeof app>, path: string, body: unknown, auth = true) =>
  a.request(path, {
    method: 'POST',
    headers: { ...(auth ? AUTH : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('rest-api :: /admin/gpu/*', () => {
  it('routes are absent when no gpuManager is wired (404)', async () => {
    const a = createApp({
      token: 'secret',
      templates: [template()],
      baseUrl: 'http://h/x',
      apiKey: 'k',
      store: createMemoryRunStore(),
    });
    const res = await a.request('/admin/gpu/sessions', { headers: AUTH });
    expect(res.status).toBe(404);
  });

  it('GET /admin/gpu/sessions without a token → 401 (BR-101)', async () => {
    expect((await app(stubManager()).request('/admin/gpu/sessions')).status).toBe(401);
  });

  it('POST /admin/gpu/provision → 202 with sessionId', async () => {
    const res = await postJson(app(stubManager()), '/admin/gpu/provision', { provider: 'vast.ai' });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { sessionId: string; status: string };
    expect(body.sessionId).toBe(SESSION_ID);
    expect(body.status).toBe('provisioning');
  });

  it('POST /admin/gpu/provision defaults provider + triggeredBy=manual (DL-0021 #3/#5)', async () => {
    let seen: { provider: string; triggeredBy: string } | undefined;
    const m = stubManager({
      provision: async (opts) => {
        seen = { provider: opts.provider, triggeredBy: opts.triggeredBy };
        return ok(SESSION_ID);
      },
    });
    const res = await postJson(app(m), '/admin/gpu/provision', {});
    expect(res.status).toBe(202);
    expect(seen).toEqual({ provider: 'vast.ai', triggeredBy: 'manual' });
  });

  it('POST /admin/gpu/provision RENTED_GPU_NOT_ALLOWED → 409 problem+json (BR-305)', async () => {
    const m = stubManager({ provision: async () => err(ErrorCode.RENTED_GPU_NOT_ALLOWED, 'project forbids rented gpu') });
    const res = await postJson(app(m), '/admin/gpu/provision', {});
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; status: number };
    expect(body.code).toBe(ErrorCode.RENTED_GPU_NOT_ALLOWED);
    expect(body.status).toBe(409);
  });

  it('GET /admin/gpu/sessions serializes Date fields to ISO', async () => {
    const session = {
      id: SESSION_ID,
      provider: 'vast.ai',
      status: 'active',
      startedAt: new Date('2026-05-27T10:00:00.000Z'),
    } as unknown as GpuSession;
    const m = stubManager({ listActive: async () => ok([session]) });
    const res = await app(m).request('/admin/gpu/sessions', { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string; startedAt: string }>;
    expect(body[0]?.id).toBe(SESSION_ID);
    expect(body[0]?.startedAt).toBe('2026-05-27T10:00:00.000Z');
  });

  it('GET /admin/gpu/pending returns the pool', async () => {
    const m = stubManager({
      getPendingOnGpuStages: async () =>
        ok([
          {
            stageRunId: '22222222-2222-4222-8222-222222222222' as never,
            stageName: 'draft_fix',
            pipelineRunId: 'run-1',
            queuedAt: new Date('2026-05-27T09:00:00.000Z'),
          },
        ]),
    });
    const res = await app(m).request('/admin/gpu/pending', { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ stageName: string; queuedAt: string }>;
    expect(body[0]?.stageName).toBe('draft_fix');
    expect(body[0]?.queuedAt).toBe('2026-05-27T09:00:00.000Z');
  });

  it('POST /admin/gpu/:id/stop → 202', async () => {
    const res = await postJson(app(stubManager()), `/admin/gpu/${SESSION_ID}/stop`, {});
    expect(res.status).toBe(202);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('stopping');
  });

  it('POST /admin/gpu/:id/stop with a bad id → 400 (INVALID_INPUT)', async () => {
    const res = await postJson(app(stubManager()), '/admin/gpu/not-a-uuid/stop', {});
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('POST /admin/gpu/:id/stop RUN_NOT_FOUND → 404', async () => {
    const m = stubManager({ stop: async () => err(ErrorCode.RUN_NOT_FOUND, 'no such session') });
    const res = await postJson(app(m), `/admin/gpu/${SESSION_ID}/stop`, {});
    expect(res.status).toBe(404);
  });

  it('POST /admin/gpu/:id/extend → ok with additionalMs', async () => {
    let seen: number | undefined;
    const m = stubManager({
      extend: async (_id, ms) => {
        seen = ms;
        return ok(undefined);
      },
    });
    const res = await postJson(app(m), `/admin/gpu/${SESSION_ID}/extend`, { additionalMs: 600000 });
    expect(res.status).toBe(200);
    expect(seen).toBe(600000);
  });

  it('POST /admin/gpu/:id/extend without additionalMs → 400', async () => {
    const res = await postJson(app(stubManager()), `/admin/gpu/${SESSION_ID}/extend`, {});
    expect(res.status).toBe(400);
  });
});
