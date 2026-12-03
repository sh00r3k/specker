/**
 * @spec US-020 (docs/user-stories.md)
 * @spec BR-101 (docs/business-rules.md)
 * @verifies REST surface — public healthz/version, bearer auth on /v1 (BR-101), list pipelines,
 *           POST run (synchronous) + GET run, and 404s. Offline via app.request() (no listen).
 */
import { describe, it, expect } from 'vitest';
import { ok } from '@specker/contracts';
import { parseTemplate, createMemoryRunStore, type PipelineTemplate } from '@specker/runtime';
import { createApp } from '../src/app.js';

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
const finalMsg = (t: string): unknown => ({ choices: [{ message: { content: t } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const AUTH = { Authorization: 'Bearer secret' };

function app() {
  return createApp({
    token: 'secret',
    templates: [template()],
    baseUrl: 'http://h/x',
    apiKey: 'k',
    store: createMemoryRunStore(),
    chat: async () => ok(finalMsg('done')),
    logger: { warn: () => {} },
  });
}

describe('rest-api :: createApp', () => {
  it('GET /healthz is public', async () => {
    const res = await app().request('/healthz');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('ok');
  });

  it('GET /v1/pipelines without a token → 401 (BR-101)', async () => {
    expect((await app().request('/v1/pipelines')).status).toBe(401);
  });

  it('GET /v1/pipelines with a token lists templates', async () => {
    const res = await app().request('/v1/pipelines', { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string }>;
    expect(body[0]?.id).toBe('demo');
  });

  it('GET /v1/pipelines/:id returns the template + stages', async () => {
    const res = await app().request('/v1/pipelines/demo', { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; stages: Array<{ name: string; role: string }> };
    expect(body.id).toBe('demo');
    expect(body.stages[0]?.name).toBe('work');
    expect(body.stages[0]?.role).toBe('reason');
  });

  it('GET /v1/pipelines/:id unknown → 404', async () => {
    expect((await app().request('/v1/pipelines/nope', { headers: AUTH })).status).toBe(404);
  });

  it('GET /v1/pipelines/:id without a token → 401 (BR-101)', async () => {
    expect((await app().request('/v1/pipelines/demo')).status).toBe(401);
  });

  it('POST /v1/runs runs the pipeline; GET /v1/runs/:id reads it back', async () => {
    const a = app();
    const post = await a.request('/v1/runs', {
      method: 'POST',
      headers: { ...AUTH, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'demo', project: '/tmp/p' }),
    });
    expect(post.status).toBe(200);
    const run = (await post.json()) as { runId: string; status: string };
    expect(run.status).toBe('succeeded');
    const got = await a.request(`/v1/runs/${run.runId}`, { headers: AUTH });
    expect(got.status).toBe(200);
  });

  it('POST /v1/runs with a queue → 202 queued + enqueued (Cap 5.2.1 async)', async () => {
    const store = createMemoryRunStore();
    const jobs: Array<{ runId: string; templateId: string }> = [];
    const a = createApp({
      token: 'secret',
      templates: [template()],
      baseUrl: 'http://h/x',
      apiKey: 'k',
      store,
      chat: async () => ok(finalMsg('done')),
      queue: { add: async (j) => void jobs.push(j), close: async () => {} },
    });
    const post = await a.request('/v1/runs', {
      method: 'POST',
      headers: { ...AUTH, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'demo' }),
    });
    expect(post.status).toBe(202);
    const run = (await post.json()) as { runId: string; status: string };
    expect(run.status).toBe('queued');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.runId).toBe(run.runId);
    const got = await store.get(run.runId);
    if (got.ok) expect(got.data?.status).toBe('queued');
  });

  it('POST with unknown templateId → 404', async () => {
    const res = await app().request('/v1/runs', {
      method: 'POST',
      headers: { ...AUTH, 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'nope' }),
    });
    expect(res.status).toBe(404);
  });

  it('GET unknown run → 404', async () => {
    expect((await app().request('/v1/runs/nope', { headers: AUTH })).status).toBe(404);
  });
});
