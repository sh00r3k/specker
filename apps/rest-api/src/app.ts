import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  type PipelineTemplate,
  type RunPipelineDeps,
  type RunStore,
  type EventPublisher,
  type RunJob,
  type RunQueue,
  type GpuRuntime,
} from '@specker/runtime';
import { type MemoryService } from '@specker/tool-registry';
import { executeRun, type ExecContext } from './run-executor.js';
import { createGpuRoutes } from './gpu-routes.js';

export interface CreateAppDeps {
  token: string;
  templates: PipelineTemplate[];
  baseUrl: string;
  apiKey: string;
  store: RunStore;
  reasonModel?: string;
  /** Per-role embed endpoint/model (DL-0014) — defaults to baseUrl/'embed-model' if unset. */
  embedBaseUrl?: string;
  embedModel?: string;
  /** NoteKeeper backend (Cap 3.1.6) — when set, the note and memory tools are exposed. */
  memory?: MemoryService;
  /** SearXNG endpoint — when set, web_search is exposed (web_fetch is always on). */
  searxngUrl?: string;
  /** Event bus publisher (Cap 5.3) — app-scoped; defaults to no-op when absent. */
  events?: EventPublisher;
  /** Run queue (Cap 5.2.1) — when set, POST /v1/runs enqueues (202); else runs inline (200). */
  queue?: RunQueue;
  /** GPU Session Manager (Cap 1.4, Wave 2) — when set, the /admin/gpu/* routes are exposed. */
  gpuManager?: GpuRuntime['manager'];
  version?: string;
  chat?: RunPipelineDeps['chat']['chat'];
  logger?: { warn(event: unknown): void };
}

function problem(title: string, status: number, code: string): Record<string, unknown> {
  return { type: 'about:blank', title, status, code };
}

/**
 * REST surface (api.md §12, ADR-0007 Hono). Bearer auth on /v1/* (BR-101); /healthz + /v1/version
 * public. POST /v1/runs dispatches a pipeline synchronously (M1 — async queue is M5) and persists
 * it; GET /v1/runs/:id reads it back. Returns a Hono app — testable via app.request() (no listen).
 */
export function createApp(deps: CreateAppDeps): Hono {
  const app = new Hono();
  const version = deps.version ?? '0.1.0';
  const byId = new Map(deps.templates.map((t) => [t.id, t]));

  app.get('/healthz', (c) => c.json({ status: 'ok', version }));
  app.get('/v1/version', (c) => c.json({ version }));

  app.use('/v1/*', async (c, next) => {
    if (c.req.header('Authorization') !== `Bearer ${deps.token}`) {
      return c.json(problem('missing or invalid bearer token', 401, 'unauthorized'), 401);
    }
    return next();
  });

  // Admin surface (api.md §12 /admin/*) — single admin scope in MVP = the same bearer token
  // (architecture §10 "single admin scope for now"); BR-101 applies to every admin endpoint.
  app.use('/admin/*', async (c, next) => {
    if (c.req.header('Authorization') !== `Bearer ${deps.token}`) {
      return c.json(problem('missing or invalid bearer token', 401, 'unauthorized'), 401);
    }
    return next();
  });

  // /admin/gpu/* — GPU Session Orchestration (Cap 1.4, DL-0021). Only mounted when a manager is wired.
  if (deps.gpuManager !== undefined) {
    app.route('/admin/gpu', createGpuRoutes(deps.gpuManager));
  }

  app.get('/v1/pipelines', (c) =>
    c.json(deps.templates.map((t) => ({ id: t.id, name: t.name, description: t.description }))),
  );

  // GET /v1/pipelines/:id — single template + its stages (api.md §12 / api-openapi.yaml).
  app.get('/v1/pipelines/:id', (c) => {
    const t = byId.get(c.req.param('id'));
    if (t === undefined) {
      return c.json(problem(`unknown template: ${c.req.param('id')}`, 404, 'pipeline_not_found'), 404);
    }
    return c.json({
      id: t.id,
      name: t.name,
      description: t.description,
      ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}),
      stages: t.stages.map((s) => ({ name: s.name, role: s.stageRole, tools: s.tools, onFailure: s.onFailure })),
    });
  });

  app.post('/v1/runs', async (c) => {
    let body: { templateId?: unknown; input?: unknown; project?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json(problem('request body is not valid JSON', 400, 'invalid_input'), 400);
    }
    if (typeof body.templateId !== 'string') {
      return c.json(problem('templateId (string) is required', 400, 'invalid_input'), 400);
    }
    const tpl = byId.get(body.templateId);
    if (tpl === undefined) {
      return c.json(problem(`unknown template: ${body.templateId}`, 404, 'pipeline_not_found'), 404);
    }

    const project = typeof body.project === 'string' ? body.project : '.';
    const task = typeof body.input === 'string' ? body.input : '';
    const runId = randomUUID();
    const job: RunJob = { runId, templateId: tpl.id, input: task, project };
    const execCtx: ExecContext = {
      baseUrl: deps.baseUrl,
      apiKey: deps.apiKey,
      token: deps.token,
      store: deps.store,
      ...(deps.reasonModel !== undefined ? { reasonModel: deps.reasonModel } : {}),
      ...(deps.embedBaseUrl !== undefined ? { embedBaseUrl: deps.embedBaseUrl } : {}),
      ...(deps.embedModel !== undefined ? { embedModel: deps.embedModel } : {}),
      ...(deps.memory !== undefined ? { memory: deps.memory } : {}),
      ...(deps.searxngUrl !== undefined ? { searxngUrl: deps.searxngUrl } : {}),
      ...(deps.events !== undefined ? { events: deps.events } : {}),
      ...(deps.chat !== undefined ? { chat: deps.chat } : {}),
      ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
    };

    // Async path (Cap 5.2.1): enqueue + 202; an in-process worker runs it. Falls back to inline
    // synchronous execution when no queue is configured (tests / no-Redis deployments).
    if (deps.queue !== undefined) {
      await deps.store.upsertStatus({ runId, templateId: tpl.id, status: 'queued', startedAt: new Date().toISOString() });
      await deps.queue.add(job);
      return c.json({ runId, status: 'queued', traceUrl: null }, 202);
    }

    const record = await executeRun(job, tpl, execCtx);
    return c.json(record, 200);
  });

  app.get('/v1/runs/:id', async (c) => {
    const got = await deps.store.get(c.req.param('id'));
    if (!got.ok) return c.json(problem(got.error, 500, 'internal'), 500);
    if (got.data === undefined) return c.json(problem('run not found', 404, 'run_not_found'), 404);
    return c.json(got.data);
  });

  return app;
}
