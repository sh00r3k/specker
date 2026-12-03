import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  parseTemplate,
  loadCatalogue,
  assertLlmEndpoint,
  buildDefaultRegistry,
  buildDefaultToolSpecs,
  createTelemetryCollector,
  buildSecretScrubber,
  createPgMemoryService,
  createEmbedFn,
  createRabbitPublisher,
  runPipeline,
  createJsonlRunStore,
  createPgRunStore,
  pipelineStatusToRunStatus,
  type RunPipelineDeps,
  type RunStore,
  type RunRecord,
} from '@specker/runtime';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '@specker/tool-registry';
import { createLogger, toWarnSink } from '@specker/observability';
import type { Result } from '@specker/contracts';
import { runGpu, buildGpuRuntime, type GpuCliIO } from './gpu.js';

/** I/O seam so the CLI core is testable offline (no real fs / process / network). */
export interface CliIO {
  readFile(path: string): Promise<string>;
  out(line: string): void;
  err(line: string): void;
  /** Injectable LLM transport (defaults to the real HTTP one) — fake it in tests. */
  chat?: (args: { baseUrl: string; apiKey: string; body: unknown; signal?: AbortSignal }) => Promise<Result<unknown>>;
  /** Injectable event sink (defaults to a pino logger) — silence it in tests. */
  logger?: { warn(event: unknown): void };
  /** Injectable run store (defaults to JSONL under <project>/.specker) — use memory in tests. */
  store?: RunStore;
  /** Injectable GPU Session Manager runtime (defaults to the pg-backed composition) — fake in tests. */
  gpuRuntime?: GpuCliIO['gpuRuntime'];
}

function statusMark(status: string): string {
  return status === 'succeeded' ? '✓' : status === 'skipped' ? '∼' : status === 'suspended' ? '⏸' : '✗';
}

/**
 * specker CLI (api.md §9). Commands:
 *   run <template.yaml> [--project <dir>] [--input <text>]
 *   pipeline list | pipeline show <id>      (catalogue from $PIPELINES_DIR, recursive)
 *   tool list                               (native Tool Registry)
 *   trace <runId> [--project <dir>]
 *   gpu run|status|stop <id>|extend <id> --hours N   (Cap 1.4 GPU Session Orchestration, US-040)
 * Exit codes: 0 ok · 1 runner/trace/not-found error · 2 pipeline failed · 4 usage/bad template · 5 config.
 */
export async function runCli(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  io: CliIO,
): Promise<number> {
  const [cmd, arg1, ...rest] = argv;

  let projectDir = env.PROJECT_DIR ?? '.';
  let input = '';
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--project') {
      projectDir = rest[i + 1] ?? projectDir;
      i++;
    } else if (rest[i] === '--input') {
      input = rest[i + 1] ?? '';
      i++;
    }
  }
  // ── specker pipeline list | show <id> ──── (read-only catalogue; no LLM / store needed) ──
  if (cmd === 'pipeline') {
    const dir = env.PIPELINES_DIR ?? 'pipelines';
    const templates = await loadCatalogue(dir);
    if (arg1 === 'list') {
      if (templates.length === 0) {
        io.out(`(no pipelines found in ${dir})`);
        return 0;
      }
      for (const t of templates) {
        const desc = t.description.replace(/\s+/g, ' ').trim();
        io.out(`${t.id}  —  ${t.name || '(no name)'}${desc !== '' ? `: ${desc}` : ''}`);
      }
      return 0;
    }
    if (arg1 === 'show') {
      const id = rest[0];
      if (id === undefined) {
        io.err('usage: specker pipeline show <id>');
        return 4;
      }
      const t = templates.find((x) => x.id === id);
      if (t === undefined) {
        io.err(`pipeline not found: ${id}`);
        return 1;
      }
      io.out(`${t.id} — ${t.name || '(no name)'}`);
      if (t.description.trim() !== '') io.out(t.description.trim());
      if (t.inputSchema !== undefined) io.out(`input schema: ${JSON.stringify(t.inputSchema)}`);
      io.out(`stages (${t.stages.length}):`);
      for (const s of t.stages) {
        io.out(`  - ${s.name} [${s.stageRole}] tools: ${s.tools.join(', ') || '—'} · onFailure: ${s.onFailure}`);
      }
      return 0;
    }
    io.err('usage: specker pipeline list | specker pipeline show <id>');
    return 4;
  }

  // ── specker tool list ──── (read-only; native Tool Registry) ──
  if (cmd === 'tool') {
    if (arg1 === 'list') {
      for (const t of buildDefaultRegistry().list()) {
        io.out(`${t.id}  —  ${t.description}${t.sideEffecting ? '  [side-effecting]' : ''}`);
      }
      return 0;
    }
    io.err('usage: specker tool list');
    return 4;
  }

  // ── specker gpu run|status|stop|extend ──── (Cap 1.4, US-040; pg-backed, no LLM env needed) ──
  if (cmd === 'gpu') {
    return runGpu(arg1, rest, env, projectDir, {
      out: io.out,
      err: io.err,
      ...(io.gpuRuntime !== undefined ? { gpuRuntime: io.gpuRuntime } : {}),
    });
  }

  const dbUrl = env.DATABASE_URL ?? '';
  const store =
    io.store ??
    (dbUrl !== ''
      ? createPgRunStore(dbUrl, { triggeredBy: 'cli' })
      : createJsonlRunStore(join(projectDir, '.specker', 'runs.jsonl')));

  // ── specker trace <runId> ──────────────────────────────────────────────────
  if (cmd === 'trace') {
    if (arg1 === undefined) {
      io.err('usage: specker trace <runId> [--project <dir>]');
      return 4;
    }
    const got = await store.get(arg1);
    if (!got.ok) {
      io.err(`trace error: ${got.error}`);
      return 1;
    }
    if (got.data === undefined) {
      io.err(`run not found: ${arg1}`);
      return 1;
    }
    const r = got.data;
    io.out(`run ${r.runId} — ${r.templateId} — ${r.status}`);
    io.out(`  ${r.startedAt} → ${r.finishedAt}`);
    for (const s of r.stages) io.out(`  ${statusMark(s.status)} ${s.name} (${s.attempts} attempt(s))`);
    return 0;
  }

  // ── specker run <template> ──────────────────────────────────────────────────
  if (cmd !== 'run' || arg1 === undefined) {
    io.err(
      'usage: specker run <template.yaml> [--project <dir>] [--input <text>] | ' +
        'specker pipeline list|show <id> | specker tool list | specker trace <runId> | ' +
        'specker gpu run|status|stop <id>|extend <id> --hours N',
    );
    return 4;
  }
  const templatePath = arg1;

  const baseUrl = env.LLM_BASE_URL;
  const apiKey = env.LLM_API_KEY;
  if (baseUrl === undefined || apiKey === undefined) {
    io.err('config error: set LLM_BASE_URL and LLM_API_KEY');
    return 5;
  }
  // SR-4 / BR-301 / BR-304: refuse a non-local, non-allowlisted (or plaintext-remote) LLM endpoint.
  const endpoint = assertLlmEndpoint(env);
  if (!endpoint.ok) {
    io.err(`config error: LLM endpoint rejected — ${endpoint.message}`);
    return 5;
  }
  const reasonModel = env.LLM_MODEL_REASON ?? 'reason-model';
  // Per-role endpoints (DL-0014): embed may live on a different backend than reason
  // For example, reasoning and embeddings can use separate model servers.
  const embedBaseUrl = env.LLM_EMBED_BASE_URL ?? baseUrl;
  const modelMap = {
    reason: { model: reasonModel, baseUrl },
    classify: { model: env.LLM_MODEL_CLASSIFY ?? reasonModel, baseUrl },
    embed: { model: env.LLM_MODEL_EMBED ?? 'embed-model', baseUrl: embedBaseUrl },
    // Heterogeneous roles (DL-0018): a stage can set `llmRole: critique|code` in YAML to run on a
    // DIFFERENT model than the GLM reasoner — e.g. qwen-coder as a cross-prior critic (breaks the
    // same-model echo-chamber) or code-artifact writer. Default to reasonModel so an unconfigured
    // deploy degrades to homogeneous instead of breaking; set LLM_MODEL_CRITIQUE to enable synergy.
    critique: { model: env.LLM_MODEL_CRITIQUE ?? reasonModel, baseUrl: env.LLM_CRITIQUE_BASE_URL ?? baseUrl },
    code: { model: env.LLM_MODEL_CODE ?? reasonModel, baseUrl: env.LLM_CODE_BASE_URL ?? baseUrl },
  };

  let text: string;
  try {
    text = await io.readFile(templatePath);
  } catch {
    io.err(`config error: cannot read template '${templatePath}'`);
    return 5;
  }

  const tpl = parseTemplate(text);
  if (!tpl.ok) {
    io.err(`invalid template: ${tpl.error}`);
    return 4;
  }

  const stages = tpl.data.stages.map((s, idx) =>
    idx === 0 && input !== ''
      ? { ...s, userPrompt: s.userPrompt === '' ? input : `${s.userPrompt}\n\n${input}` }
      : s,
  );

  const telemetry = createTelemetryCollector({ scrubInput: buildSecretScrubber(env) }); // BR-203
  // Memory tools (note_*, memory_*) available when a DB is configured; embeddings use the embed role.
  const embedFn = createEmbedFn({ baseUrl: embedBaseUrl, apiKey, model: modelMap.embed.model });
  const memory = dbUrl !== '' ? createPgMemoryService(dbUrl, { embed: embedFn }) : undefined;
  const toolOpts = {
    ...(memory !== undefined ? { memory } : {}),
    ...(env.SEARXNG_URL !== undefined && env.SEARXNG_URL !== '' ? { searxngUrl: env.SEARXNG_URL } : {}),
  };
  const runId = randomUUID();
  // Event bus (Cap 5.3) — best-effort; only when RABBITMQ_URL is set. Closed after the run.
  const events =
    env.RABBITMQ_URL !== undefined && env.RABBITMQ_URL !== '' ? createRabbitPublisher(env.RABBITMQ_URL) : undefined;
  // Wave 2 (DL-0021): with GPU_EPHEMERAL_MODE on, on-gpu stages are frozen to the pending pool
  // (BR-407) instead of running inline — `specker gpu run` later drains + executes them. Default-off
  // ⇒ no gpu routing ⇒ Wave 1 inline behavior (full backward-compat). Needs DATABASE_URL for the pool.
  const ephemeral = env.GPU_EPHEMERAL_MODE === 'true' || env.GPU_EPHEMERAL_MODE === '1';
  let gpuRouting: RunPipelineDeps['gpu'];
  if (ephemeral) {
    const builtGpu = buildGpuRuntime(env, projectDir);
    if (builtGpu.ok) gpuRouting = builtGpu.data.makeGpuRouting({ pipelineRunId: runId, templateId: tpl.data.id });
    else io.err(`warning: GPU_EPHEMERAL_MODE set but GPU runtime unavailable (${builtGpu.error}) — running inline`);
  }
  const deps: RunPipelineDeps = {
    chat: { modelMap, apiKey, toolSpecs: buildDefaultToolSpecs(toolOpts), ...(io.chat !== undefined ? { chat: io.chat } : {}) },
    registry: buildDefaultRegistry(toolOpts),
    isDenied: (command) => matchDenyPattern(command, CANONICAL_DENY_PATTERNS),
    invocationContext: { workspaceDir: projectDir },
    telemetry,
    correlationId: runId,
    ...(events !== undefined ? { events } : {}),
    ...(gpuRouting !== undefined ? { gpu: gpuRouting } : {}),
    logger: io.logger ?? toWarnSink(createLogger()),
  };

  const startedAt = new Date().toISOString();
  io.out(`▶ run ${runId} — '${tpl.data.id}' — ${stages.length} stage(s), workspace: ${projectDir}`);

  const result = await runPipeline(stages, deps);
  await events?.close();
  if (!result.ok) {
    io.err(`runner error: ${result.error}`);
    return 1;
  }

  const record: RunRecord = {
    runId,
    templateId: tpl.data.id,
    status: pipelineStatusToRunStatus(result.data.status),
    startedAt,
    finishedAt: new Date().toISOString(),
    stages: result.data.stages.map((s) => ({ name: s.name, status: s.status, attempts: s.attempts })),
    llmCalls: [...telemetry.llmCalls],
    toolInvocations: [...telemetry.toolInvocations],
  };
  const saved = await store.save(record);
  if (!saved.ok) io.err(`warning: failed to persist run: ${saved.error}`);

  for (const s of result.data.stages) io.out(`  ${statusMark(s.status)} ${s.name} (${s.attempts} attempt(s))`);
  io.out(`pipeline ${result.data.status} (run ${runId})`);
  // 'failed' → exit 2; 'succeeded' → 0; 'suspended' (BR-407, on-gpu awaiting a GpuSession) → 0 —
  // a parked run is not a failure (the pending stage resumes in a later session).
  return result.data.status === 'failed' ? 2 : 0;
}
