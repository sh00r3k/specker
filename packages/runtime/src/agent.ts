import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ok, err, ErrorCode, type Result, type ExecutionMode } from '@specker/contracts';
import {
  createStageExecutor,
  createToolGuard,
  type StageRole,
  type HarnessMessage,
} from '@specker/harness';
import {
  createPipelineRunner,
  suspend,
  type StageSpec,
  type RetryPolicy,
  type OnFailure,
  type PipelineRunResult,
} from '@specker/pipeline-manager';
import type { ToolRegistry, InvocationContext } from '@specker/tool-registry';
import { createChat, type CreateChatDeps } from './chat.js';
import type { TelemetryCollector } from './telemetry.js';
import { createNoopPublisher, type EventPublisher } from './events.js';
import { decideStageRouting, type GpuRouting } from './gpu-routing.js';

export interface StageBudget {
  maxIterations: number;
  maxToolCalls: number;
  maxStageTokens: number;
  timeoutMs: number;
}

/** A fully-specified pipeline stage: orchestration fields (runner) + execution fields (harness). */
export interface PipelineStage {
  name: string;
  stageRole: StageRole;
  llmRole: string;
  systemPrompt: string;
  userPrompt: string;
  tools: string[];
  budget: StageBudget;
  retry: RetryPolicy;
  onFailure: OnFailure;
  /** Workspace-relative files the stage MUST produce; missing → stage fails (ADR-0015). */
  expectFiles?: string[];
  /**
   * Wave 2 (DL-0021): where the stage executes — `off-gpu` (the orchestrator host, always available) or `on-gpu`
   * (only inside an active GpuSession). Defaults to `off-gpu` at parse time so existing templates
   * (which omit it) keep running on the orchestrator host. Only consulted when GPU_EPHEMERAL_MODE is on; otherwise
   * every stage runs immediately regardless of this field (full backward-compat).
   */
  executionMode?: ExecutionMode;
}

export interface RunPipelineDeps {
  chat: CreateChatDeps;
  registry: ToolRegistry;
  isDenied(command: string): { denied: boolean; pattern?: string };
  invocationContext?: InvocationContext;
  /** Optional per-run telemetry sink — captures LlmCall + ToolInvocation rows (BR-302). */
  telemetry?: TelemetryCollector;
  /** Optional event bus (Cap 5.3) — pipeline/stage/tool events; defaults to a no-op publisher. */
  events?: EventPublisher;
  /** Correlation id for emitted events (defaults to a fresh uuid). Pass the run id to align them. */
  correlationId?: string;
  logger?: { warn(event: unknown): void };
  /**
   * Wave 2 (DL-0021) on-gpu routing — OPTIONAL and OFF by default. When absent (or
   * `gpu.ephemeralMode` is not enabled) the runner behaves exactly as today: every stage executes
   * immediately on the orchestrator host, no freeze, no suspend, no session gating. Supply this only to enable
   * ephemeral GPU routing for on-gpu stages (BR-407). See {@link GpuRouting}.
   */
  gpu?: GpuRouting;
}

/**
 * Composition root: run a pipeline end-to-end. Wires the sequential runner (retry/onFailure) →
 * the harness stage loop (ADR-0008) → the real chat (router + HTTP + adapter), tool registry,
 * and deny-check. Each stage sees prior stages' outputs in its user prompt. Returns a Result;
 * pipeline outcome is in `result.data.status`.
 */
export async function runPipeline(
  stages: PipelineStage[],
  deps: RunPipelineDeps,
): Promise<Result<PipelineRunResult>> {
  const telemetry = deps.telemetry;
  const events = deps.events ?? createNoopPublisher();
  const correlationId = deps.correlationId ?? randomUUID();
  const chat = createChat({
    ...deps.chat,
    logger: deps.logger,
    ...(telemetry !== undefined ? { onCall: (obs) => telemetry.recordLlm(obs) } : {}),
  });
  const ctx: InvocationContext = deps.invocationContext ?? {};

  // Run-scoped tool guard: BR-405 exactly-once for side-effecting tools + BR-406 circuit breaker.
  const sideEffecting = new Set(deps.registry.list().filter((t) => t.sideEffecting).map((t) => t.id));
  const guardedInvoke = createToolGuard({
    invoke: (toolId, args) => deps.registry.invoke(toolId, args, ctx),
    isSideEffecting: (id) => sideEffecting.has(id),
    logger: deps.logger,
  });

  // Wrap the guarded invoke to (1) emit a tool.invoked event (Cap 5.3) and (2) capture a
  // ToolInvocation row (BR-302) when telemetry is on.
  const invokeTool = async (toolId: string, args: unknown): Promise<Result<unknown>> => {
    const t0 = Date.now();
    const res = await guardedInvoke(toolId, args);
    const durationMs = Date.now() - t0;
    const status = res.ok
      ? 'succeeded'
      : res.code === ErrorCode.TOOL_DENIED
        ? 'denied'
        : res.code === ErrorCode.TIMEOUT
          ? 'timeout'
          : 'failed';
    events.publish({ event: 'tool.invoked', correlationId, toolId, status, durationMs });
    telemetry?.recordTool({
      toolId,
      input: args,
      ...(res.ok ? { output: res.data } : {}),
      status,
      durationMs,
      ...(status === 'denied' && !res.ok ? { denyReason: res.error } : {}),
    });
    return res;
  };

  const executor = createStageExecutor({
    chat,
    invokeTool,
    isDenied: deps.isDenied,
    logger: deps.logger,
  });

  const byName = new Map(stages.map((s) => [s.name, s]));

  const runner = createPipelineRunner({
    async runStage(spec, runCtx): Promise<Result<unknown>> {
      const stage = byName.get(spec.name);
      if (stage === undefined) {
        return err(ErrorCode.INTERNAL, `no stage definition for '${spec.name}'`);
      }
      telemetry?.setStage(spec.name); // tag this stage's LLM/tool telemetry (BR-302)

      const prior = Object.entries(runCtx.previousOutputs)
        .map(([name, out]) => `## ${name}\n${typeof out === 'string' ? out : JSON.stringify(out)}`)
        .join('\n\n');
      const userContent =
        prior === '' ? stage.userPrompt : `${stage.userPrompt}\n\n# Previous stage outputs\n${prior}`;
      const history: HarnessMessage[] = [{ role: 'user', content: userContent }];

      // Wave 2 on-gpu routing (DL-0021) — no-op unless GPU_EPHEMERAL_MODE wired the gpu dep on.
      // Default-off ⇒ always run-now, identical to Wave 1. When on, an on-gpu stage is frozen to the
      // pending pool (ADR-0017) and the pipeline halts as `suspended` (BR-407); it resumes when a
      // GpuSession drains the pool. The frozen `input` is the capsule body executed against the
      // rented endpoint; `sources` are what the inputDigest staleness gate is computed over.
      if (decideStageRouting(stage, deps.gpu).action === 'suspend') {
        const frozen = await deps.gpu?.freezeAndEnqueue?.({
          stageName: spec.name,
          attemptNumber: 1,
          input: {
            systemPrompt: stage.systemPrompt,
            messages: history,
            tools: stage.tools,
            llmRole: stage.llmRole,
            stageRole: stage.stageRole,
            budget: stage.budget,
          },
          sources: [
            { sourceRef: `stage:${spec.name}:system`, content: stage.systemPrompt },
            { sourceRef: `stage:${spec.name}:prompt`, content: userContent },
          ],
        });
        events.publish({ event: 'pipeline.suspended_waiting_gpu', correlationId, stageName: spec.name });
        if (frozen !== undefined && !frozen.ok) return frozen;
        // Halt as `suspended` (NOT failed) — persisted PipelineRun stays `running` (BR-401 excludes the wait).
        return ok(
          suspend(`stage '${spec.name}' frozen to the pending on-gpu pool; awaiting a GpuSession (BR-407)`),
        );
      }

      events.publish({ event: 'pipeline.stage.started', correlationId, stageName: spec.name });
      const out = await executor.execute({
        stageRole: stage.stageRole,
        llmRole: stage.llmRole,
        systemPrompt: stage.systemPrompt,
        history,
        tools: stage.tools,
        budget: stage.budget,
      });
      // Output post-condition (ADR-0015): a stage that "succeeded" but didn't write its declared files
      // is a vacuous success (model stopped without calling fs.write_file). Convert it to a failure so
      // the runner retries / applies onFailure — never silently drop a missing artifact.
      let result: Result<unknown> = out.ok ? ok(out.data.content) : out;
      if (out.ok && stage.expectFiles !== undefined && stage.expectFiles.length > 0) {
        const wsDir = ctx.workspaceDir;
        const missing: string[] = [];
        for (const rel of stage.expectFiles) {
          try {
            await access(wsDir !== undefined ? resolve(wsDir, rel) : resolve(rel));
          } catch {
            missing.push(rel);
          }
        }
        if (missing.length > 0) {
          result = err(
            ErrorCode.INTERNAL,
            `stage '${spec.name}' reported success but did not write expected file(s): ${missing.join(', ')} ` +
              `(call fs.write_file for each — do not print file contents in the message)`,
          );
        }
      }
      events.publish({
        event: 'pipeline.stage.finished',
        correlationId,
        stageName: spec.name,
        outcome: result.ok ? 'succeeded' : 'failed',
      });
      return result;
    },
  });

  const specs = stages.map<StageSpec>((s) => ({ name: s.name, retry: s.retry, onFailure: s.onFailure }));
  events.publish({ event: 'pipeline.started', correlationId, stageCount: specs.length });
  const result = await runner.run(specs);
  events.publish({
    event: 'pipeline.finished',
    correlationId,
    outcome: result.ok ? result.data.status : 'failed',
  });
  return result;
}
