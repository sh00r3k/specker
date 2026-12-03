#!/usr/bin/env -S node --import tsx
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  loadCatalogue,
  assertLlmEndpoint,
  createJsonlRunStore,
  createPgRunStore,
  createPgMemoryService,
  createEmbedFn,
  createRabbitPublisher,
  createRunQueue,
  createRunWorker,
  buildDefaultRegistry,
  createGpuRuntime,
  type GpuExecFn,
  type GpuRuntime,
} from '@specker/runtime';
import { createEphemeralAllowlist, chatCompletion } from '@specker/llm-client';
import { createContextAssembler } from '@specker/context-pipeline';
import { createLogger } from '@specker/observability';
import { ok, type Result } from '@specker/contracts';
import { createApp } from './app.js';
import { executeRun, type ExecContext } from './run-executor.js';

/**
 * Compose the GPU Session Manager runtime for the REST surface (Cap 1.4, architecture §4.7b) — only
 * when DATABASE_URL is set (sessions are pg-persisted). Mirrors apps/cli/src/gpu.ts: a drizzle client
 * over DATABASE_URL, the Tool-Registry `exec` seam (SR-3, never raw child_process), a minimal off-GPU
 * ContextAssembler, the process-wide llm-client ephemeral allowlist (BR-301 Wave 2), and a logger.
 */
function buildGpuRuntime(dbUrl: string, workspaceDir: string): GpuRuntime {
  const db = drizzle(postgres(dbUrl));
  const registry = buildDefaultRegistry();
  const exec: GpuExecFn = async (command: string): Promise<Result<{ stdout: string; exitCode: number }>> => {
    const res = await registry.invoke('exec', { command }, { workspaceDir });
    if (!res.ok) return res;
    const out = res.data as { stdout?: unknown; exitCode?: unknown };
    return ok({
      stdout: typeof out.stdout === 'string' ? out.stdout : '',
      exitCode: typeof out.exitCode === 'number' ? out.exitCode : 0,
    });
  };
  return createGpuRuntime({
    db,
    exec,
    contextAssembler: createContextAssembler({ systemPromptsByRole: {}, defaultSystemPrompt: '' }),
    ephemeralAllowlist: createEphemeralAllowlist(),
    logger: createLogger(),
    executeCapsule: async (endpointUrl: string, input: unknown): Promise<Result<unknown>> => {
      // Bounded MVP: one OpenAI-compatible chat against the loopback session endpoint (BR-301 ok).
      const cap = input as { systemPrompt?: unknown; messages?: unknown };
      const sys = typeof cap.systemPrompt === 'string' && cap.systemPrompt !== '' ? [{ role: 'system', content: cap.systemPrompt }] : [];
      const prior = Array.isArray(cap.messages) ? cap.messages : [];
      const r = await chatCompletion({
        baseUrl: endpointUrl.replace(/\/v1$/, ''),
        apiKey: process.env.LLM_API_KEY ?? '',
        body: { model: process.env.LLM_MODEL_REASON ?? 'default', messages: [...sys, ...prior], stream: false },
      });
      if (!r.ok) return r;
      const data = r.data as { choices?: Array<{ message?: { content?: unknown } }> };
      const content = data.choices?.[0]?.message?.content;
      return ok(typeof content === 'string' ? content : JSON.stringify(r.data));
    },
  });
}

async function main(): Promise<void> {
  const token = process.env.REST_API_AUTH_TOKEN;
  const baseUrl = process.env.LLM_BASE_URL;
  const apiKey = process.env.LLM_API_KEY;
  if (token === undefined || baseUrl === undefined || apiKey === undefined) {
    process.stderr.write('config error: set REST_API_AUTH_TOKEN, LLM_BASE_URL, LLM_API_KEY\n');
    process.exit(5);
  }
  // SR-4 / BR-301 / BR-304: refuse a non-local, non-allowlisted (or plaintext-remote) LLM endpoint.
  const endpoint = assertLlmEndpoint(process.env);
  if (!endpoint.ok) {
    process.stderr.write(`config error: LLM endpoint rejected — ${endpoint.message}\n`);
    process.exit(5);
  }
  const templates = await loadCatalogue(process.env.PIPELINES_DIR ?? 'pipelines');
  const dbUrl = process.env.DATABASE_URL;
  const useDb = dbUrl !== undefined && dbUrl !== '';
  const redisUrl = process.env.REDIS_URL;
  const useQueue = redisUrl !== undefined && redisUrl !== '';

  // Config shared by the HTTP app and the queue worker (ExecContext fields).
  const cfg: ExecContext = {
    token,
    baseUrl,
    apiKey,
    store: useDb
      ? createPgRunStore(dbUrl, { triggeredBy: 'rest' })
      : createJsonlRunStore(join(process.env.PROJECT_DIR ?? '.', '.specker', 'runs.jsonl')),
    ...(useDb
      ? {
          memory: createPgMemoryService(dbUrl, {
            embed: createEmbedFn({
              baseUrl: process.env.LLM_EMBED_BASE_URL ?? baseUrl,
              apiKey,
              model: process.env.LLM_MODEL_EMBED ?? 'embed-model',
            }),
          }),
        }
      : {}),
    ...(process.env.SEARXNG_URL !== undefined && process.env.SEARXNG_URL !== '' ? { searxngUrl: process.env.SEARXNG_URL } : {}),
    ...(process.env.RABBITMQ_URL !== undefined && process.env.RABBITMQ_URL !== ''
      ? { events: createRabbitPublisher(process.env.RABBITMQ_URL) }
      : {}),
    ...(process.env.LLM_MODEL_REASON !== undefined ? { reasonModel: process.env.LLM_MODEL_REASON } : {}),
    ...(process.env.LLM_EMBED_BASE_URL !== undefined ? { embedBaseUrl: process.env.LLM_EMBED_BASE_URL } : {}),
    ...(process.env.LLM_MODEL_EMBED !== undefined ? { embedModel: process.env.LLM_MODEL_EMBED } : {}),
  };

  const queue = useQueue ? createRunQueue(redisUrl) : undefined;
  // /admin/gpu/* (Cap 1.4, Wave 2) — only when sessions can be persisted (DATABASE_URL set).
  const gpuManager = useDb ? buildGpuRuntime(dbUrl, process.env.PROJECT_DIR ?? '.').manager : undefined;
  const app = createApp({
    ...cfg,
    templates,
    ...(queue !== undefined ? { queue } : {}),
    ...(gpuManager !== undefined ? { gpuManager } : {}),
  });

  // In-process worker drains the run queue (Cap 5.2.1) — same process, single-host by design.
  if (useQueue) {
    const byId = new Map(templates.map((t) => [t.id, t]));
    createRunWorker(redisUrl, async (job) => {
      const tpl = byId.get(job.templateId);
      if (tpl !== undefined) await executeRun(job, tpl, cfg);
    });
  }

  const port = Number(process.env.REST_API_PORT ?? '4100');
  const hostname = process.env.REST_API_BIND ?? '127.0.0.1'; // SR-5: loopback by default
  serve({ fetch: app.fetch, port, hostname });
  process.stderr.write(
    `specker REST API on http://${hostname}:${port} — ${templates.length} pipeline(s)${useQueue ? ' (async queue)' : ''}\n`,
  );
}

main().catch((e: unknown) => {
  process.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
