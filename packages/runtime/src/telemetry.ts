import { createHash } from 'node:crypto';
import type { LlmCallObservation } from './chat.js';

/** A captured LLM call, tagged with its stage (BR-302). Maps onto an `llm_calls` row. */
export interface CapturedLlmCall {
  stageName: string;
  role: string;
  modelName: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: 'succeeded' | 'failed';
}

/** A captured tool invocation, tagged with its stage. Maps onto a `tool_invocations` row. */
export interface CapturedToolInvocation {
  stageName: string;
  toolId: string;
  /** Scrubbed input (BR-203 seam — see `scrubInput`). */
  input: unknown;
  /** sha256 hex of the JSON output (64 chars) — domain-model § ToolInvocation. */
  outputHash: string;
  status: 'succeeded' | 'failed' | 'denied' | 'timeout';
  durationMs: number;
  denyReason?: string;
}

export interface RecordToolInput {
  toolId: string;
  input: unknown;
  output?: unknown;
  status: CapturedToolInvocation['status'];
  durationMs: number;
  denyReason?: string;
}

export interface TelemetryCollector {
  /** Tag subsequent records with this stage (runs are sequential, so a single pointer is safe). */
  setStage(stageName: string): void;
  recordLlm(obs: LlmCallObservation): void;
  recordTool(rec: RecordToolInput): void;
  readonly llmCalls: readonly CapturedLlmCall[];
  readonly toolInvocations: readonly CapturedToolInvocation[];
}

function sha256Hex(value: unknown): string {
  const text = value === undefined ? '' : JSON.stringify(value);
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Collects per-run LLM-call + tool-invocation telemetry so the run store can persist `llm_calls`
 * and `tool_invocations` (BR-302, domain-model). Run-scoped + single-writer: the runner drives
 * stages sequentially, so a mutable current-stage pointer needs no locking.
 *
 * `scrubInput` is the BR-203 seam — defaults to identity (no vault wired yet); pass the
 * SecurityManager scrubber here once secrets exist so inputs are scrubbed before persistence.
 */
export function createTelemetryCollector(opts: { scrubInput?: (v: unknown) => unknown } = {}): TelemetryCollector {
  const scrubInput = opts.scrubInput ?? ((v: unknown) => v);
  const llmCalls: CapturedLlmCall[] = [];
  const toolInvocations: CapturedToolInvocation[] = [];
  let currentStage = '';

  return {
    setStage(stageName) {
      currentStage = stageName;
    },
    recordLlm(obs) {
      llmCalls.push({
        stageName: currentStage,
        role: obs.role,
        modelName: obs.model,
        promptTokens: obs.promptTokens,
        completionTokens: obs.completionTokens,
        latencyMs: obs.latencyMs,
        status: obs.status,
      });
    },
    recordTool(rec) {
      toolInvocations.push({
        stageName: currentStage,
        toolId: rec.toolId,
        input: scrubInput(rec.input),
        outputHash: sha256Hex(rec.output),
        status: rec.status,
        durationMs: rec.durationMs,
        ...(rec.denyReason !== undefined ? { denyReason: rec.denyReason } : {}),
      });
    },
    get llmCalls() {
      return llmCalls;
    },
    get toolInvocations() {
      return toolInvocations;
    },
  };
}
