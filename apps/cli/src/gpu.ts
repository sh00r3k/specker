import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  buildDefaultRegistry,
  createGpuRuntime,
  type GpuExecFn,
  type GpuRuntime,
} from '@specker/runtime';
import { createEphemeralAllowlist, chatCompletion } from '@specker/llm-client';
import { createContextAssembler } from '@specker/context-pipeline';
import { createLogger } from '@specker/observability';
import { ok, err, ErrorCode, GpuSessionIdSchema, type Result, type GpuSession } from '@specker/contracts';
import type { ToolRegistry } from '@specker/tool-registry';

/** Subset of the CLI I/O seam the gpu command needs (out/err only — no readFile / chat). */
export interface GpuCliIO {
  out(line: string): void;
  err(line: string): void;
  /** Injectable GPU runtime (defaults to the real pg-backed composition) — fake it in tests. */
  gpuRuntime?: GpuRuntime;
}

/** Default wall-clock budget per session (BR-408 / DL-0021 #4): GPU_SESSION_MAX_HOURS hours. */
const DEFAULT_GPU_SESSION_HOURS = 2;
const HOUR_MS = 3_600_000;

/**
 * Build a {@link GpuExecFn} that routes shell-out through the Tool Registry's `exec` tool (SR-3 —
 * never raw child_process). The vast-ai Provider + FingerprintCapturer consume this seam.
 */
function registryExecFn(registry: ToolRegistry, workspaceDir: string): GpuExecFn {
  return async (command: string): Promise<Result<{ stdout: string; exitCode: number }>> => {
    const res = await registry.invoke('exec', { command }, { workspaceDir });
    if (!res.ok) return res;
    const out = res.data as { stdout?: unknown; exitCode?: unknown };
    const stdout = typeof out.stdout === 'string' ? out.stdout : '';
    const exitCode = typeof out.exitCode === 'number' ? out.exitCode : 0;
    return ok({ stdout, exitCode });
  };
}

/**
 * Compose the GPU Session Manager runtime from CLI env (Cap 1.4, architecture §4.7b). Wires the
 * agent's collaborators: a drizzle client over DATABASE_URL (gpu_sessions + stage_runs store), the
 * Tool-Registry exec seam, a minimal off-GPU ContextAssembler (capsule freeze), the process-wide
 * llm-client ephemeral allowlist (BR-301 Wave 2), and a pino logger. Returns a config error (exit 5
 * upstream) when DATABASE_URL is unset.
 */
export function buildGpuRuntime(
  env: Record<string, string | undefined>,
  projectDir: string,
): Result<GpuRuntime> {
  const dbUrl = env.DATABASE_URL ?? '';
  if (dbUrl === '') {
    return err(ErrorCode.INVALID_INPUT, 'set DATABASE_URL — GPU sessions are persisted in Postgres');
  }
  const db = drizzle(postgres(dbUrl));
  const registry = buildDefaultRegistry();
  const contextAssembler = createContextAssembler({ systemPromptsByRole: {}, defaultSystemPrompt: '' });
  return ok(
    createGpuRuntime({
      db,
      exec: registryExecFn(registry, projectDir),
      contextAssembler,
      ephemeralAllowlist: createEphemeralAllowlist(),
      logger: createLogger(),
      executeCapsule: buildExecuteCapsule(env),
    }),
  );
}

/**
 * Run one frozen capsule against a rented session endpoint (bounded MVP: a single OpenAI-compatible
 * chat completion, not the full harness loop — that is a follow-up). The endpoint is loopback (the
 * reverse SSH tunnel), so BR-301 passes; it was registered in the ephemeral allowlist at activation.
 */
function buildExecuteCapsule(
  env: Record<string, string | undefined>,
): (endpointUrl: string, input: unknown) => Promise<Result<unknown>> {
  return async (endpointUrl: string, input: unknown): Promise<Result<unknown>> => {
    const baseUrl = endpointUrl.replace(/\/v1$/, '');
    const cap = input as { systemPrompt?: unknown; messages?: unknown };
    const sys = typeof cap.systemPrompt === 'string' && cap.systemPrompt !== '' ? [{ role: 'system', content: cap.systemPrompt }] : [];
    const prior = Array.isArray(cap.messages) ? cap.messages : [];
    const body = {
      model: env.LLM_MODEL_REASON ?? 'default',
      messages: [...sys, ...prior],
      stream: false,
    };
    const r = await chatCompletion({ baseUrl, apiKey: env.LLM_API_KEY ?? '', body });
    if (!r.ok) return r;
    const data = r.data as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = data.choices?.[0]?.message?.content;
    return ok(typeof content === 'string' ? content : JSON.stringify(r.data));
  };
}

function parseHours(rest: readonly (string | undefined)[]): number | undefined {
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--hours') {
      const raw = rest[i + 1];
      if (raw === undefined) return undefined;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
  }
  return undefined;
}

/**
 * `specker gpu run|status|stop|extend` (US-040, Cap 1.4, DL-0021 #3 manual trigger).
 *
 *   gpu run [--project <dir>] [--hours N]   provision a rented box, then drain the pending on-gpu pool
 *   gpu status                              list active sessions + the pending on-gpu stage pool
 *   gpu stop <sessionId>                    manual gpu-down (terminationReason='manual_stop')
 *   gpu extend <sessionId> --hours N        extend an active session's wall-clock budget (BR-408)
 *
 * Exit codes (api.md §9): 0 ok · 1 manager/not-found error · 4 usage · 5 config (no DATABASE_URL).
 */
export async function runGpu(
  sub: string | undefined,
  rest: readonly (string | undefined)[],
  env: Record<string, string | undefined>,
  projectDir: string,
  io: GpuCliIO,
): Promise<number> {
  const built = io.gpuRuntime !== undefined ? ok(io.gpuRuntime) : buildGpuRuntime(env, projectDir);
  if (!built.ok) {
    io.err(`config error: ${built.error}`);
    return 5;
  }
  const { manager, executeSession } = built.data;

  // ── gpu run ── provision, drain (bind) the accumulated on-gpu pool, then EXECUTE each capsule ──
  if (sub === 'run') {
    const hours = parseHours(rest) ?? DEFAULT_GPU_SESSION_HOURS;
    const provisioned = await manager.provision({
      provider: env.GPU_PROVIDER ?? 'vast.ai',
      triggeredBy: 'manual',
      ...(env.USER !== undefined ? { triggerActor: env.USER } : {}),
      wallclockBudgetMs: hours * HOUR_MS,
    });
    if (!provisioned.ok) {
      io.err(`gpu run error: ${provisioned.error}`);
      return 1;
    }
    io.out(`▶ gpu session ${provisioned.data} provisioned (budget ${hours}h) — draining pending on-gpu pool`);
    // provision() already bound the pending capsules to this session (dispatcher); now run them.
    const executed = await executeSession(provisioned.data);
    if (!executed.ok) {
      io.err(`gpu run: session up but execution failed: ${executed.error}`);
      return 1;
    }
    io.out(`✓ executed ${executed.data} capsule(s) in session ${provisioned.data}`);
    return 0;
  }

  // ── gpu status ── active sessions + pending on-gpu stage pool ──
  if (sub === 'status') {
    const active = await manager.listActive();
    if (!active.ok) {
      io.err(`gpu status error: ${active.error}`);
      return 1;
    }
    const pending = await manager.getPendingOnGpuStages();
    if (!pending.ok) {
      io.err(`gpu status error: ${pending.error}`);
      return 1;
    }
    if (active.data.length === 0) {
      io.out('active sessions: (none)');
    } else {
      io.out(`active sessions (${active.data.length}):`);
      for (const s of active.data) io.out(`  ${formatSession(s)}`);
    }
    if (pending.data.length === 0) {
      io.out('pending on-gpu stages: (none)');
    } else {
      io.out(`pending on-gpu stages (${pending.data.length}):`);
      for (const p of pending.data) {
        io.out(`  ${p.stageRunId}  ${p.stageName}  (run ${p.pipelineRunId}, queued ${p.queuedAt.toISOString()})`);
      }
    }
    return 0;
  }

  // ── gpu stop <sessionId> ── manual gpu-down ──
  if (sub === 'stop') {
    const id = rest[0];
    if (id === undefined) {
      io.err('usage: specker gpu stop <sessionId>');
      return 4;
    }
    const parsed = GpuSessionIdSchema.safeParse(id);
    if (!parsed.success) {
      io.err(`invalid session id: ${id}`);
      return 4;
    }
    const stopped = await manager.stop(parsed.data, 'manual_stop');
    if (!stopped.ok) {
      io.err(`gpu stop error: ${stopped.error}`);
      return 1;
    }
    io.out(`gpu session ${parsed.data} stopped (manual_stop)`);
    return 0;
  }

  // ── gpu extend <sessionId> --hours N ── extend wall-clock budget (BR-408 operator override) ──
  if (sub === 'extend') {
    const id = rest[0];
    if (id === undefined) {
      io.err('usage: specker gpu extend <sessionId> --hours N');
      return 4;
    }
    const parsed = GpuSessionIdSchema.safeParse(id);
    if (!parsed.success) {
      io.err(`invalid session id: ${id}`);
      return 4;
    }
    const hours = parseHours(rest);
    if (hours === undefined) {
      io.err('usage: specker gpu extend <sessionId> --hours N  (N must be a positive number)');
      return 4;
    }
    const extended = await manager.extend(parsed.data, hours * HOUR_MS);
    if (!extended.ok) {
      io.err(`gpu extend error: ${extended.error}`);
      return 1;
    }
    io.out(`gpu session ${parsed.data} budget extended by ${hours}h`);
    return 0;
  }

  io.err('usage: specker gpu run [--hours N] | gpu status | gpu stop <id> | gpu extend <id> --hours N');
  return 4;
}

function formatSession(s: GpuSession): string {
  const used = s.wallclockUsedMs ?? 0;
  const budget = s.wallclockBudgetMs;
  const executed = s.stageRunsExecutedCount ?? 0;
  return `${s.id}  [${s.status}]  ${s.provider}  ${Math.round(used / 60000)}/${Math.round(budget / 60000)}min  stages:${executed}`;
}
