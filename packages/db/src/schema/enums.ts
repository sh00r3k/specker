import { pgEnum } from 'drizzle-orm/pg-core'

export const pipelineRunStatusEnum = pgEnum('pipeline_run_status', [
  'queued', 'running', 'succeeded', 'failed', 'cancelled',
])

export const stageRunStatusEnum = pgEnum('stage_run_status', [
  'queued', 'running', 'succeeded', 'failed', 'skipped',
])

export const triggerSourceEnum = pgEnum('trigger_source', [
  'cli', 'mcp', 'rest', 'cron',
])

export const toolInvocationStatusEnum = pgEnum('tool_invocation_status', [
  'succeeded', 'failed', 'denied', 'denied_pending_override', 'timeout',
])

export const llmCallStatusEnum = pgEnum('llm_call_status', [
  'succeeded', 'failed', 'timeout', 'refused',
])

export const noteCategoryEnum = pgEnum('note_category', [
  'progress', 'decisions', 'bugs', 'general',
])

export const noteAuthorEnum = pgEnum('note_author', [
  'agent', 'human', 'pipeline',
])

export const embeddingCollectionEnum = pgEnum('embedding_collection', [
  'conversations', 'decisions', 'code-context', 'agent-reports',
])

// Wave 2 (DL-0021) — value-sets mirror @specker/contracts EXACTLY.

export const executionModeEnum = pgEnum('execution_mode', [
  'off-gpu', 'on-gpu',
])

export const gpuSessionStatusEnum = pgEnum('gpu_session_status', [
  'provisioning', 'active', 'draining', 'ended',
])

export const gpuTerminationReasonEnum = pgEnum('gpu_termination_reason', [
  'queue_drained', 'budget_exhausted', 'manual_stop', 'provider_failure', 'safety_kill',
])

export const gpuTriggeredByEnum = pgEnum('gpu_triggered_by', [
  'manual', 'cron', 'threshold',
])
