import { Hono } from 'hono';
import { ErrorCode, GpuSessionIdSchema, type GpuSession } from '@specker/contracts';
import { type GpuRuntime } from '@specker/runtime';

/** The GpuSessionManager surface this router drives (architecture §4.7b, Cap 1.4). */
type GpuManager = GpuRuntime['manager'];
type ProvisionOpts = Parameters<GpuManager['provision']>[0];

function problem(title: string, status: number, code: string): Record<string, unknown> {
  return { type: 'about:blank', title, status, code };
}

/**
 * Map a Result error `code` (ErrorCode wire value) to an HTTP status. Sovereignty/policy rejection
 * (BR-305) is a client conflict; missing session/run → 404; bad input → 400; everything else 500.
 */
function statusForCode(code: ErrorCode): number {
  switch (code) {
    case ErrorCode.RENTED_GPU_NOT_ALLOWED:
      return 409;
    case ErrorCode.RUN_NOT_FOUND:
      return 404;
    case ErrorCode.INVALID_INPUT:
      return 400;
    case ErrorCode.TOOL_DENIED:
      return 403;
    case ErrorCode.TIMEOUT:
      return 504;
    case ErrorCode.LLM_FORBIDDEN_ENDPOINT:
    case ErrorCode.LLM_BACKEND_UNAVAILABLE:
      return 502;
    default:
      return 500;
  }
}

/** Serialize a GpuSession for the wire (Date → ISO; the value object stays as-is). */
function serializeSession(s: GpuSession): Record<string, unknown> {
  const out: Record<string, unknown> = { ...s };
  for (const [k, v] of Object.entries(out)) {
    if (v instanceof Date) out[k] = v.toISOString();
  }
  return out;
}

/**
 * Admin GPU Session Orchestration routes (Wave 2, DL-0021 / api.md §12 `/admin/gpu/*`). Mounted by
 * createApp under the same admin-scope bearer guard as the rest of `/admin/*`. Every handler returns
 * application/problem+json on error (RFC 7807) and never throws — the manager is Result-typed.
 *
 *   POST /admin/gpu/provision     → manager.provision   (manual gpu-up, DL-0021 #3)
 *   GET  /admin/gpu/sessions      → manager.listActive
 *   GET  /admin/gpu/pending       → manager.getPendingOnGpuStages
 *   POST /admin/gpu/:id/stop      → manager.stop        (manual gpu-down)
 *   POST /admin/gpu/:id/extend    → manager.extend      (BR-408 budget override)
 */
export function createGpuRoutes(manager: GpuManager): Hono {
  const app = new Hono();

  app.post('/provision', async (c) => {
    let body: { provider?: unknown; triggerActor?: unknown; wallclockBudgetMs?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      body = {};
    }
    // MVP: single provider (DL-0021 #5), manual trigger only (DL-0021 #3).
    const provider = typeof body.provider === 'string' && body.provider !== '' ? body.provider : 'vast.ai';
    if (body.wallclockBudgetMs !== undefined && typeof body.wallclockBudgetMs !== 'number') {
      return c.json(problem('wallclockBudgetMs must be a number (ms)', 400, ErrorCode.INVALID_INPUT), 400);
    }
    const opts: ProvisionOpts = {
      provider,
      triggeredBy: 'manual',
      ...(typeof body.triggerActor === 'string' ? { triggerActor: body.triggerActor } : {}),
      ...(typeof body.wallclockBudgetMs === 'number' ? { wallclockBudgetMs: body.wallclockBudgetMs } : {}),
    };
    const res = await manager.provision(opts);
    if (!res.ok) {
      const status = statusForCode(res.code);
      return c.json(problem(res.error, status, res.code), status as 400);
    }
    return c.json({ sessionId: res.data, status: 'provisioning' }, 202);
  });

  app.get('/sessions', async (c) => {
    const res = await manager.listActive();
    if (!res.ok) {
      const status = statusForCode(res.code);
      return c.json(problem(res.error, status, res.code), status as 500);
    }
    return c.json(res.data.map(serializeSession));
  });

  app.get('/pending', async (c) => {
    const res = await manager.getPendingOnGpuStages();
    if (!res.ok) {
      const status = statusForCode(res.code);
      return c.json(problem(res.error, status, res.code), status as 500);
    }
    return c.json(
      res.data.map((p) => ({
        stageRunId: p.stageRunId,
        stageName: p.stageName,
        pipelineRunId: p.pipelineRunId,
        queuedAt: p.queuedAt instanceof Date ? p.queuedAt.toISOString() : p.queuedAt,
      })),
    );
  });

  app.post('/:id/stop', async (c) => {
    const parsed = GpuSessionIdSchema.safeParse(c.req.param('id'));
    if (!parsed.success) {
      return c.json(problem('invalid gpu session id', 400, ErrorCode.INVALID_INPUT), 400);
    }
    const res = await manager.stop(parsed.data, 'manual_stop');
    if (!res.ok) {
      const status = statusForCode(res.code);
      return c.json(problem(res.error, status, res.code), status as 404);
    }
    return c.json({ sessionId: parsed.data, status: 'stopping' }, 202);
  });

  app.post('/:id/extend', async (c) => {
    const parsed = GpuSessionIdSchema.safeParse(c.req.param('id'));
    if (!parsed.success) {
      return c.json(problem('invalid gpu session id', 400, ErrorCode.INVALID_INPUT), 400);
    }
    let body: { additionalMs?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      return c.json(problem('request body is not valid JSON', 400, ErrorCode.INVALID_INPUT), 400);
    }
    if (typeof body.additionalMs !== 'number' || !(body.additionalMs > 0)) {
      return c.json(problem('additionalMs (positive number, ms) is required', 400, ErrorCode.INVALID_INPUT), 400);
    }
    const res = await manager.extend(parsed.data, body.additionalMs);
    if (!res.ok) {
      const status = statusForCode(res.code);
      return c.json(problem(res.error, status, res.code), status as 404);
    }
    return c.json({ sessionId: parsed.data, additionalMs: body.additionalMs });
  });

  return app;
}
