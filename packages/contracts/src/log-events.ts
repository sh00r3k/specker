// Log event taxonomy — closed discriminated union covering every structured log event
// enumerated in docs/verification.md §2.
//
// Each variant carries the four standard base fields (event, timestamp, level, correlationId)
// plus event-specific fields. The discriminated union is the single source of truth; the custom
// ESLint rule @specker/eslint-plugin/no-untyped-log-event enforces that only names in this file
// are used at call sites.

import { z } from 'zod';

import {
  CronScheduleIdSchema,
  GpuSessionIdSchema,
  ProjectIdSchema,
  RunIdSchema,
  StageRunIdSchema,
  TemplateIdSchema,
} from './ids.js';
import {
  GpuTerminationReasonSchema,
  LlmCallStatusSchema,
  ToolInvocationStatusSchema,
  TriggerSourceSchema,
} from './enums.js';

// ── Base ───────────────────────────────────────────────────────────────────

export const LOG_EVENT_LEVELS = ['info', 'warn', 'error'] as const;
export const LogEventLevelSchema = z.enum(LOG_EVENT_LEVELS);
export type LogEventLevel = z.infer<typeof LogEventLevelSchema>;

// Spread into every per-event schema so the discriminated union carries all base fields.
const base = {
  timestamp: z.string().datetime(),
  level: LogEventLevelSchema,
  // Empty string is acceptable for system-lifecycle events that have no pipeline run context.
  correlationId: z.string(),
} as const;

// ── Orchestration ──────────────────────────────────────────────────────────

// runIdRef is a string (not branded RunId) because no run was created; this is a pre-creation rejection.
const PipelineQueueRejectedSchema = z.object({
  ...base,
  event: z.literal('pipeline.queue_rejected'),
  runIdRef: z.string(),
  reason: z.string(),
});

const PipelineQueuedSchema = z.object({
  ...base,
  event: z.literal('pipeline.queued'),
  runId: RunIdSchema,
  templateId: TemplateIdSchema,
  triggeredBy: TriggerSourceSchema,
});

const PipelineStartedSchema = z.object({
  ...base,
  event: z.literal('pipeline.started'),
  runId: RunIdSchema,
  templateId: TemplateIdSchema,
});

const PipelineStageStartedSchema = z.object({
  ...base,
  event: z.literal('pipeline.stage.started'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  stageName: z.string(),
  attemptNumber: z.number().int().min(1),
});

const PipelineStageFinishedSchema = z.object({
  ...base,
  event: z.literal('pipeline.stage.finished'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  outcome: z.enum(['succeeded', 'failed', 'skipped']),
  durationMs: z.number().int().min(0),
});

const PipelineStageRetrySchema = z.object({
  ...base,
  event: z.literal('pipeline.stage.retry'),
  runId: RunIdSchema,
  stageName: z.string(),
  nextAttempt: z.number().int().min(1),
});

const PipelineTimeoutSchema = z.object({
  ...base,
  event: z.literal('pipeline.timeout'),
  runId: RunIdSchema,
  reason: z.string(),
});

const PipelineCancelledSchema = z.object({
  ...base,
  event: z.literal('pipeline.cancelled'),
  runId: RunIdSchema,
  reason: z.string(),
});

const PipelineFinishedSchema = z.object({
  ...base,
  event: z.literal('pipeline.finished'),
  runId: RunIdSchema,
  outcome: z.enum(['succeeded', 'failed', 'cancelled']),
  durationMs: z.number().int().min(0),
});

// BR-404: anti-spin + budget enforcement.  kind mirrors the four budget axes.
const StageLoopBudgetExceededSchema = z.object({
  ...base,
  event: z.literal('stage.loop.budget_exceeded'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  kind: z.enum(['iterations', 'toolCalls', 'tokens', 'wallclock']),
});

// BR-404: 3× identical (toolId + sha256(args)) → loop_stall break.
const StageLoopStallSchema = z.object({
  ...base,
  event: z.literal('stage.loop.stall'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  toolId: z.string(),
});

// ── Templates ──────────────────────────────────────────────────────────────

const TemplateLoadAcceptedSchema = z.object({
  ...base,
  event: z.literal('template.load.accepted'),
  templateId: TemplateIdSchema,
  version: z.string(),
});

// BR-002: emitted when a template fails catalogue load (e.g. empty stages).
const TemplateLoadRejectedSchema = z.object({
  ...base,
  event: z.literal('template.load.rejected'),
  filePath: z.string(),
  reason: z.string(),
});

// ── Tools ──────────────────────────────────────────────────────────────────

const ToolInvokedSchema = z.object({
  ...base,
  event: z.literal('tool.invoked'),
  toolId: z.string(),
  durationMs: z.number().int().min(0),
  status: ToolInvocationStatusSchema,
});

// BR-201: hard deny-pattern matched; no process was spawned.
const ToolDeniedSchema = z.object({
  ...base,
  event: z.literal('tool.denied'),
  toolId: z.string(),
  pattern: z.string(),
});

const ToolFailedSchema = z.object({
  ...base,
  event: z.literal('tool.failed'),
  toolId: z.string(),
  error: z.string(),
});

// BR-402: in-flight tool killed during pipeline cancellation.
const ToolKilledSchema = z.object({
  ...base,
  event: z.literal('tool.killed'),
  toolId: z.string(),
  reason: z.string(),
});

// BR-202: human override flow events.
const ToolOverrideRequestedSchema = z.object({
  ...base,
  event: z.literal('tool.override_requested'),
  runId: RunIdSchema,
  toolId: z.string(),
  cmd: z.string(),
});

const ToolOverrideGrantedSchema = z.object({
  ...base,
  event: z.literal('tool.override_granted'),
  runId: RunIdSchema,
  toolId: z.string(),
  cmd: z.string(),
});

const ToolOverrideDeniedSchema = z.object({
  ...base,
  event: z.literal('tool.override_denied'),
  runId: RunIdSchema,
  toolId: z.string(),
  cmd: z.string(),
  reason: z.string(),
});

// BR-201: attempt to override a hard deny pattern rejected (cannot be unlocked per-project).
const ToolRegistryDenyOverrideRejectedSchema = z.object({
  ...base,
  event: z.literal('tool.registry.deny_override_rejected'),
  attemptedPattern: z.string(),
});

// BR-405: side-effecting tool call with a known dedup-key returned prior result without re-execution.
const ToolRetryDedupedSchema = z.object({
  ...base,
  event: z.literal('tool.retry.deduped'),
  runId: RunIdSchema,
  toolId: z.string(),
  dedupKey: z.string(),
});

// BR-406: circuit breaker tripped after N consecutive failures; fast-failing until cooldown.
const ToolBreakerOpenedSchema = z.object({
  ...base,
  event: z.literal('tool.breaker.opened'),
  toolId: z.string(),
  failureCount: z.number().int().min(1),
});

// BR-406: circuit breaker entered half-open state; next call is a probe.
const ToolBreakerHalfOpenSchema = z.object({
  ...base,
  event: z.literal('tool.breaker.half_open'),
  toolId: z.string(),
});

// ── LLM ───────────────────────────────────────────────────────────────────

const LlmCallStartedSchema = z.object({
  ...base,
  event: z.literal('llm.call.started'),
  runId: RunIdSchema,
  role: z.string(),
  modelName: z.string(),
});

// BR-302: promptTokens / completionTokens / latencyMs must be present on every call.
const LlmCallFinishedSchema = z.object({
  ...base,
  event: z.literal('llm.call.finished'),
  runId: RunIdSchema,
  status: LlmCallStatusSchema,
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  latencyMs: z.number().int().min(0),
});

// BR-303: routing-role not in map → fallback to 'reason'.
const LlmRoutingFallbackSchema = z.object({
  ...base,
  event: z.literal('llm.routing.fallback'),
  requested: z.string(),
  used: z.string(),
});

// US-006 (M5): hot-swap completed; in-flight calls finished on old endpoint.
const LlmBackendSwappedSchema = z.object({
  ...base,
  event: z.literal('llm.backend.swapped'),
  fromUrl: z.string(),
  toUrl: z.string(),
});

// ── Cron ──────────────────────────────────────────────────────────────────

const CronTickReceivedSchema = z.object({
  ...base,
  event: z.literal('cron.tick.received'),
  scheduleId: CronScheduleIdSchema,
});

const CronTickDispatchedSchema = z.object({
  ...base,
  event: z.literal('cron.tick.dispatched'),
  scheduleId: CronScheduleIdSchema,
  runId: RunIdSchema,
});

// BR-403: missed tick while agent was offline is not replayed.
const CronTickSkippedSchema = z.object({
  ...base,
  event: z.literal('cron.tick.skipped'),
  scheduleId: CronScheduleIdSchema,
  reason: z.string(),
});

// ── Surfaces ──────────────────────────────────────────────────────────────

const McpToolListedSchema = z.object({
  ...base,
  event: z.literal('mcp.tool.listed'),
  count: z.number().int().min(0),
});

const McpToolInvokedSchema = z.object({
  ...base,
  event: z.literal('mcp.tool.invoked'),
  toolName: z.string(),
});

const RestRequestSchema = z.object({
  ...base,
  event: z.literal('rest.request'),
  method: z.string(),
  path: z.string(),
  status: z.number().int().min(100).max(599),
  durationMs: z.number().int().min(0),
});

// BR-101: request rejected due to missing or invalid bearer token.
const RestAuthDeniedSchema = z.object({
  ...base,
  event: z.literal('rest.auth.denied'),
  reason: z.string(),
});

// ── Observability ─────────────────────────────────────────────────────────

const OtelSpansExportedSchema = z.object({
  ...base,
  event: z.literal('otel.spans.exported'),
  count: z.number().int().min(0),
});

// BR-503: buffer cap reached; oldest spans dropped, count reflects how many were lost.
const OtelSpansDroppedSchema = z.object({
  ...base,
  event: z.literal('otel.spans.dropped'),
  count: z.number().int().min(1),
  reason: z.string(),
});

// ── Retention ─────────────────────────────────────────────────────────────

const RetentionCleanupExecutedSchema = z.object({
  ...base,
  event: z.literal('retention.cleanup.executed'),
  table: z.string(),
  deletedCount: z.number().int().min(0),
});

// ── GPU sessions (Wave 2, DL-0021) ─────────────────────────────────────────

// GpuSession created; provisioning a rented box (gpu-up).
const GpuSessionProvisioningSchema = z.object({
  ...base,
  event: z.literal('gpu.session.provisioning'),
  gpuSessionId: GpuSessionIdSchema,
  provider: z.string(),
});

// Box answered + BR-301/BR-304 guards passed + fingerprint captured; endpoint in dynamic allowlist.
const GpuSessionActiveSchema = z.object({
  ...base,
  event: z.literal('gpu.session.active'),
  gpuSessionId: GpuSessionIdSchema,
  endpointUrl: z.string(),
});

// BR-408: drain triggered (no new dispatches; in-flight stages finish).
const GpuSessionDrainingSchema = z.object({
  ...base,
  event: z.literal('gpu.session.draining'),
  gpuSessionId: GpuSessionIdSchema,
  reason: z.string(),
});

// Terminal: teardown complete (gpu-down); endpoint removed from allowlist.
const GpuSessionEndedSchema = z.object({
  ...base,
  event: z.literal('gpu.session.ended'),
  gpuSessionId: GpuSessionIdSchema,
  terminationReason: GpuTerminationReasonSchema,
});

// BR-408: budget hard-kill — in-flight on-gpu stages failed at 100% wallclock.
const GpuSessionBudgetKillSchema = z.object({
  ...base,
  event: z.literal('gpu.session.budget_kill'),
  gpuSessionId: GpuSessionIdSchema,
});

// BR-407: an on-gpu stage queued with no active session; pipeline stays running.
const PipelineSuspendedWaitingGpuSchema = z.object({
  ...base,
  event: z.literal('pipeline.suspended_waiting_gpu'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
});

// BR-407: a queued on-gpu stage dispatched into a newly active session.
const PipelineResumedOnGpuSessionSchema = z.object({
  ...base,
  event: z.literal('pipeline.resumed_on_gpu_session'),
  runId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  gpuSessionId: GpuSessionIdSchema,
});

// BR-305: dispatch rejected (e.g. reason='rented_gpu_policy').
const PipelineDispatchRejectedSchema = z.object({
  ...base,
  event: z.literal('pipeline.dispatch_rejected'),
  templateId: TemplateIdSchema,
  reason: z.string(),
});

// BR-305: project allowsRentedGpu flag changed (must be an explicit operator action).
const ProjectRentedGpuPolicyChangedSchema = z.object({
  ...base,
  event: z.literal('project.rented_gpu_policy_changed'),
  projectId: ProjectIdSchema,
  allowsRentedGpu: z.boolean(),
});

// ── Discriminated union (closed taxonomy) ──────────────────────────────────

export const LogEventSchema = z.discriminatedUnion('event', [
  // Orchestration
  PipelineQueueRejectedSchema,
  PipelineQueuedSchema,
  PipelineStartedSchema,
  PipelineStageStartedSchema,
  PipelineStageFinishedSchema,
  PipelineStageRetrySchema,
  PipelineTimeoutSchema,
  PipelineCancelledSchema,
  PipelineFinishedSchema,
  StageLoopBudgetExceededSchema,
  StageLoopStallSchema,
  // Templates
  TemplateLoadAcceptedSchema,
  TemplateLoadRejectedSchema,
  // Tools
  ToolInvokedSchema,
  ToolDeniedSchema,
  ToolFailedSchema,
  ToolKilledSchema,
  ToolOverrideRequestedSchema,
  ToolOverrideGrantedSchema,
  ToolOverrideDeniedSchema,
  ToolRegistryDenyOverrideRejectedSchema,
  ToolRetryDedupedSchema,
  ToolBreakerOpenedSchema,
  ToolBreakerHalfOpenSchema,
  // LLM
  LlmCallStartedSchema,
  LlmCallFinishedSchema,
  LlmRoutingFallbackSchema,
  LlmBackendSwappedSchema,
  // Cron
  CronTickReceivedSchema,
  CronTickDispatchedSchema,
  CronTickSkippedSchema,
  // Surfaces
  McpToolListedSchema,
  McpToolInvokedSchema,
  RestRequestSchema,
  RestAuthDeniedSchema,
  // Observability
  OtelSpansExportedSchema,
  OtelSpansDroppedSchema,
  // Retention
  RetentionCleanupExecutedSchema,
  // GPU sessions (Wave 2)
  GpuSessionProvisioningSchema,
  GpuSessionActiveSchema,
  GpuSessionDrainingSchema,
  GpuSessionEndedSchema,
  GpuSessionBudgetKillSchema,
  PipelineSuspendedWaitingGpuSchema,
  PipelineResumedOnGpuSessionSchema,
  PipelineDispatchRejectedSchema,
  ProjectRentedGpuPolicyChangedSchema,
]);

export type LogEvent = z.infer<typeof LogEventSchema>;

// Convenience: the set of all valid event name literals.
// Referenced by @specker/eslint-plugin/no-untyped-log-event (verification.md §2).
export type LogEventName = LogEvent['event'];
