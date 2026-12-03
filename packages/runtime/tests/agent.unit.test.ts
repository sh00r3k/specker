/**
 * @spec US-001 US-008 (docs/user-stories.md)
 * @verifies End-to-end pipeline: runner → harness loop → chat (router + OpenAI adapter) → tool
 *           registry, with prior-stage outputs threaded into the next stage's prompt. Uses a
 *           scripted OpenAI transport + a real tool registry (no network).
 */
import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ok, isOk, type Result } from '@specker/contracts';
import { createToolRegistry, type ToolDefinition } from '@specker/tool-registry';
import { runPipeline, type PipelineStage } from '../src/agent.js';
import { createTelemetryCollector } from '../src/telemetry.js';

const retry = { maxAttempts: 1, backoffMs: 0, backoffMultiplier: 1 };
const budget = { maxIterations: 12, maxToolCalls: 25, maxStageTokens: 100_000, timeoutMs: 60_000 };
const MODEL_MAP = { reason: { model: 'm', baseUrl: 'http://h/x' } };

function stage(name: string, over: Partial<PipelineStage> = {}): PipelineStage {
  return {
    name,
    stageRole: 'reason',
    llmRole: 'reason',
    systemPrompt: 'worker',
    userPrompt: `do ${name}`,
    tools: [],
    budget,
    retry,
    onFailure: 'fail-pipeline',
    ...over,
  };
}

function scriptTransport(responses: unknown[]): {
  chat: (args: { baseUrl: string; apiKey: string; body: unknown }) => Promise<Result<unknown>>;
  bodies: unknown[];
} {
  const bodies: unknown[] = [];
  let i = 0;
  return {
    bodies,
    chat: async (args) => {
      bodies.push(args.body);
      const resp = responses[Math.min(i, responses.length - 1)];
      i++;
      return ok(resp);
    },
  };
}

const finalMsg = (content: string): unknown => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 5, completion_tokens: 3 },
});
const toolMsg = (name: string, args: object, id = 'c1'): unknown => ({
  choices: [{ message: { content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 5, completion_tokens: 5 },
});

function pingTool(onRun: () => void): ToolDefinition<{ x: number }, { pong: number }> {
  return {
    id: 'ping',
    description: 'ping',
    inputSchema: z.object({ x: z.number() }),
    outputSchema: z.object({ pong: z.number() }),
    requiresWorkspace: false,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs: 1000,
    async exec(input) {
      onRun();
      return ok({ pong: input.x });
    },
  };
}

describe('runtime :: runPipeline (end-to-end)', () => {
  it('runs two reason stages, threads outputs, and succeeds', async () => {
    const t = scriptTransport([finalMsg('did one'), finalMsg('did two')]);
    const r = await runPipeline([stage('one'), stage('two')], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry: createToolRegistry(),
      isDenied: () => ({ denied: false }),
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('succeeded');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
      expect(r.data.stages[0]?.output).toBe('did one');
    }
    const secondBody = t.bodies[1] as { messages: Array<{ role: string; content: string }> };
    const userMsg = secondBody.messages.find((m) => m.role === 'user');
    expect(userMsg?.content).toContain('did one');
  });

  it('drives a tool call through the registry, then finishes', async () => {
    let toolRan = false;
    const registry = createToolRegistry();
    registry.register(pingTool(() => { toolRan = true; }));
    const t = scriptTransport([toolMsg('ping', { x: 1 }), finalMsg('used the tool')]);
    const r = await runPipeline([stage('s', { tools: ['ping'] })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry,
      isDenied: () => ({ denied: false }),
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('succeeded');
    expect(toolRan).toBe(true);
  });

  it('emits pipeline/stage/tool events to the bus (Cap 5.3)', async () => {
    const registry = createToolRegistry();
    registry.register(pingTool(() => {}));
    const t = scriptTransport([toolMsg('ping', { x: 1 }), finalMsg('done')]);
    const published: Array<{ event: string }> = [];
    await runPipeline([stage('s', { tools: ['ping'] })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry,
      isDenied: () => ({ denied: false }),
      correlationId: 'run-xyz',
      events: { publish: (e) => published.push(e), close: async () => {} },
    });
    const names = published.map((e) => e.event);
    expect(names).toContain('pipeline.started');
    expect(names).toContain('pipeline.stage.started');
    expect(names).toContain('pipeline.stage.finished');
    expect(names).toContain('tool.invoked');
    expect(names).toContain('pipeline.finished');
    expect(published.every((e) => (e as { correlationId?: string }).correlationId === 'run-xyz')).toBe(true);
  });

  it('captures LlmCall + ToolInvocation telemetry tagged by stage (BR-302)', async () => {
    const registry = createToolRegistry();
    registry.register(pingTool(() => {}));
    const t = scriptTransport([toolMsg('ping', { x: 7 }), finalMsg('done')]);
    const telemetry = createTelemetryCollector();
    const r = await runPipeline([stage('audit', { tools: ['ping'] })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry,
      isDenied: () => ({ denied: false }),
      telemetry,
    });
    expect(isOk(r)).toBe(true);
    // two LLM calls (tool turn + final), one tool invocation — all tagged with stage 'audit'
    expect(telemetry.llmCalls).toHaveLength(2);
    expect(telemetry.llmCalls.every((c) => c.stageName === 'audit' && c.modelName === 'm')).toBe(true);
    expect(telemetry.llmCalls[0]?.completionTokens).toBe(5);
    expect(telemetry.toolInvocations).toHaveLength(1);
    const inv = telemetry.toolInvocations[0];
    expect(inv?.toolId).toBe('ping');
    expect(inv?.stageName).toBe('audit');
    expect(inv?.status).toBe('succeeded');
    expect(inv?.input).toEqual({ x: 7 });
    expect(inv?.outputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('fails a vacuously-successful stage that did not write its expectFiles (ADR-0015)', async () => {
    // model returns a final message (no tool calls) without writing anything → must NOT pass
    const t = scriptTransport([finalMsg('I planned the file but never called fs.write_file')]);
    const r = await runPipeline([stage('write', { expectFiles: ['docs/should-exist.md'] })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry: createToolRegistry(),
      isDenied: () => ({ denied: false }),
      invocationContext: { workspaceDir: join(tmpdir(), 'specker-no-such-ws-xyz') },
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('failed');
  });

  it('passes the post-condition when the expected file exists (ADR-0015)', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'specker-ws-'));
    await mkdir(join(ws, 'docs'), { recursive: true });
    await writeFile(join(ws, 'docs', 'out.md'), '# written', 'utf8');
    const t = scriptTransport([finalMsg('done')]);
    const r = await runPipeline([stage('write', { expectFiles: ['docs/out.md'] })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry: createToolRegistry(),
      isDenied: () => ({ denied: false }),
      invocationContext: { workspaceDir: ws },
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('succeeded');
  });

  it('fails the pipeline when a reason stage exhausts its budget', async () => {
    let n = 0;
    const chat = async (): Promise<Result<unknown>> => ok(toolMsg('ping', { x: n++ }));
    const registry = createToolRegistry();
    registry.register(pingTool(() => {}));
    const r = await runPipeline([stage('s', { tools: ['ping'], budget: { ...budget, maxIterations: 3 } })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat },
      registry,
      isDenied: () => ({ denied: false }),
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('failed');
  });

  // ── Wave 2 on-gpu routing (DL-0021 / BR-407), default-off backward-compat ──
  it('backward-compat: an on-gpu stage runs inline when GPU_EPHEMERAL_MODE is off (no gpu dep)', async () => {
    const t = scriptTransport([finalMsg('ran on the orchestrator host')]);
    const r = await runPipeline([stage('s', { executionMode: 'on-gpu' })], {
      chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
      registry: createToolRegistry(),
      isDenied: () => ({ denied: false }),
      // no `gpu` dep ⇒ ephemeral mode off ⇒ executionMode is ignored, stage runs now
    });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.status).toBe('succeeded');
  });

  it('ephemeral mode: an on-gpu stage suspends to the pending pool (BR-407), off-gpu runs, later stage skipped', async () => {
    const frozen: string[] = [];
    const published: Array<{ event: string }> = [];
    const t = scriptTransport([finalMsg('off-gpu prep done')]);
    const r = await runPipeline(
      [stage('prep', { executionMode: 'off-gpu' }), stage('heavy', { executionMode: 'on-gpu' }), stage('after')],
      {
        chat: { modelMap: MODEL_MAP, apiKey: 'k', chat: t.chat },
        registry: createToolRegistry(),
        isDenied: () => ({ denied: false }),
        events: { publish: (e) => published.push(e), close: async () => {} },
        gpu: {
          ephemeralMode: true,
          freezeAndEnqueue: async (s) => {
            frozen.push(s.stageName);
            return ok({ stageRunId: `sr-${s.stageName}`, frozenAt: new Date(0) });
          },
        },
      },
    );
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.status).toBe('suspended');
      expect(r.data.suspendedAt).toBe('heavy');
      expect(r.data.stages.map((s) => s.status)).toEqual(['succeeded', 'suspended']);
    }
    expect(frozen).toEqual(['heavy']); // the on-gpu stage was frozen to the pool
    expect(published.map((e) => e.event)).toContain('pipeline.suspended_waiting_gpu');
  });
});
