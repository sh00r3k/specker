import { z } from 'zod';

// ── orchestration ─────────────────────────────────────────────────────────

export const PIPELINE_RUN_STATUSES = [
  'queued', 'running', 'succeeded', 'failed', 'cancelled',
] as const;
export const PipelineRunStatusSchema = z.enum(PIPELINE_RUN_STATUSES);
export type PipelineRunStatus = z.infer<typeof PipelineRunStatusSchema>;

export const STAGE_RUN_STATUSES = [
  'queued', 'running', 'succeeded', 'failed', 'skipped',
] as const;
export const StageRunStatusSchema = z.enum(STAGE_RUN_STATUSES);
export type StageRunStatus = z.infer<typeof StageRunStatusSchema>;

export const TRIGGER_SOURCES = ['cli', 'mcp', 'rest', 'cron'] as const;
export const TriggerSourceSchema = z.enum(TRIGGER_SOURCES);
export type TriggerSource = z.infer<typeof TriggerSourceSchema>;

// Stage role governs harness execution strategy (ADR-0008) — NOT the same as LLM routing role.
// tool-call is an LLM routing role only; no stage role named tool-call exists.
export const STAGE_ROLES = [
  'reason', 'classify', 'embed', 'tool-only', 'human-wait',
] as const;
export const StageRoleSchema = z.enum(STAGE_ROLES);
export type StageRole = z.infer<typeof StageRoleSchema>;

export const STAGE_ON_FAILURES = ['fail-pipeline', 'skip', 'continue'] as const;
export const StageOnFailureSchema = z.enum(STAGE_ON_FAILURES);
export type StageOnFailure = z.infer<typeof StageOnFailureSchema>;

// Wave 2 (DL-0021): where a stage executes. off-gpu runs always-on on the orchestrator host;
// on-gpu runs only inside an active GpuSession (rented vast.ai box or always-on self-hosted inference).
export const EXECUTION_MODES = ['off-gpu', 'on-gpu'] as const;
export const ExecutionModeSchema = z.enum(EXECUTION_MODES);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

// ADR-0017: two-class acceptance oracle. deterministic gates drive in-window auto-retry;
// deferred gates (heterogeneous critic / human) are evaluated off-GPU (DL-0017).
export const ACCEPTANCE_GATE_CLASSES = ['deterministic', 'deferred'] as const;
export const AcceptanceGateClassSchema = z.enum(ACCEPTANCE_GATE_CLASSES);
export type AcceptanceGateClass = z.infer<typeof AcceptanceGateClassSchema>;

// ── gpu (Wave 2, DL-0021) ────────────────────────────────────────────────────

// GpuSession lifecycle — docs/domain-model.md § GpuSession state machine.
export const GPU_SESSION_STATUSES = [
  'provisioning', 'active', 'draining', 'ended',
] as const;
export const GpuSessionStatusSchema = z.enum(GPU_SESSION_STATUSES);
export type GpuSessionStatus = z.infer<typeof GpuSessionStatusSchema>;

// Why a GpuSession reached terminal `ended` state (BR-408 + provider failures).
export const GPU_TERMINATION_REASONS = [
  'queue_drained', 'budget_exhausted', 'manual_stop', 'provider_failure', 'safety_kill',
] as const;
export const GpuTerminationReasonSchema = z.enum(GPU_TERMINATION_REASONS);
export type GpuTerminationReason = z.infer<typeof GpuTerminationReasonSchema>;

// What initiated the GpuSession. In MVP only `manual` (DL-0021 Locked answer #3); rest post-MVP.
export const GPU_TRIGGERED_BY = ['manual', 'cron', 'threshold'] as const;
export const GpuTriggeredBySchema = z.enum(GPU_TRIGGERED_BY);
export type GpuTriggeredBy = z.infer<typeof GpuTriggeredBySchema>;

// ── tools ──────────────────────────────────────────────────────────────────

export const TOOL_INVOCATION_STATUSES = [
  'succeeded', 'failed', 'denied', 'denied_pending_override', 'timeout',
] as const;
export const ToolInvocationStatusSchema = z.enum(TOOL_INVOCATION_STATUSES);
export type ToolInvocationStatus = z.infer<typeof ToolInvocationStatusSchema>;

// Isolation level enforced by Tool Registry for each registered tool (BR-201).
export const SANDBOX_LEVELS = [
  'none', 'workspace-bound', 'process-isolated',
] as const;
export const SandboxLevelSchema = z.enum(SANDBOX_LEVELS);
export type SandboxLevel = z.infer<typeof SandboxLevelSchema>;

// ── llm ────────────────────────────────────────────────────────────────────

export const LLM_CALL_STATUSES = [
  'succeeded', 'failed', 'timeout', 'refused',
] as const;
export const LlmCallStatusSchema = z.enum(LLM_CALL_STATUSES);
export type LlmCallStatus = z.infer<typeof LlmCallStatusSchema>;

// ── memory ─────────────────────────────────────────────────────────────────

export const NOTE_CATEGORIES = [
  'progress', 'decisions', 'bugs', 'general',
] as const;
export const NoteCategorySchema = z.enum(NOTE_CATEGORIES);
export type NoteCategory = z.infer<typeof NoteCategorySchema>;

export const NOTE_AUTHORS = ['agent', 'human', 'pipeline'] as const;
export const NoteAuthorSchema = z.enum(NOTE_AUTHORS);
export type NoteAuthor = z.infer<typeof NoteAuthorSchema>;

export const EMBEDDING_COLLECTIONS = [
  'conversations', 'decisions', 'code-context', 'agent-reports',
] as const;
export const EmbeddingCollectionSchema = z.enum(EMBEDDING_COLLECTIONS);
export type EmbeddingCollection = z.infer<typeof EmbeddingCollectionSchema>;
