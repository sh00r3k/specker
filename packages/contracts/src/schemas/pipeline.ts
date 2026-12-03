// § orchestration context — PipelineTemplate, StageDefinition, PipelineRun, StageRun, CronSchedule
// Spec: docs/domain-model.md, contracts-extracted.yaml § orchestration
// BR-001 BR-002 BR-003 BR-401 BR-402 BR-403 BR-404 / US-001 US-003

import { z } from 'zod';

import {
  CronScheduleIdSchema,
  GpuSessionIdSchema,
  RunIdSchema,
  StageRunIdSchema,
  TemplateIdSchema,
} from '../ids.js';
import {
  ExecutionModeSchema,
  PipelineRunStatusSchema,
  StageOnFailureSchema,
  StageRoleSchema,
  StageRunStatusSchema,
  TriggerSourceSchema,
} from '../enums.js';
import {
  AcceptanceGateSchema,
  InputDigestEntrySchema,
  RetryPolicySchema,
} from '../value-objects.js';

// Serialised JSON Schema object (Zod-derived on the template-author side).
// Used for PipelineTemplate.inputSchema and ToolDefinition.inputSchema/outputSchema.
export const JsonSchemaSchema = z.record(z.string(), z.unknown());
export type JsonSchema = z.infer<typeof JsonSchemaSchema>;

// private — not exported to avoid polluting barrel
const SemverSchema = z.string().regex(
  /^\d+\.\d+\.\d+(?:-[\w.]+)?(?:\+[\w.]+)?$/,
  'must be a valid semver string',
);

// § StageDefinition — pipeline template schema
// BR-003: retryPolicy.maxAttempts >= 1 (enforced in RetryPolicySchema)
// BR-401: timeoutMs optional — inherits template.defaultTimeoutMs when absent
// Stage role vs LLM routing role are distinct enums (domain-model.md § StageDefinition note)
export const StageDefinitionSchema = z
  .object({
    name: z.string().min(1),
    role: StageRoleSchema,
    // Wave 2 (DL-0021, BR-305): off-gpu runs on the orchestrator host; on-gpu runs only in an active GpuSession.
    executionMode: ExecutionModeSchema,
    prompt: z.string().optional(),
    tools: z.array(z.string()),
    retryPolicy: RetryPolicySchema,
    timeoutMs: z.number().int().positive().optional(),
    onFailure: StageOnFailureSchema,
  })
  .superRefine((stage, ctx) => {
    // prompt is required when role != tool-only and role != human-wait
    if (
      stage.role !== 'tool-only' &&
      stage.role !== 'human-wait' &&
      stage.prompt === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `prompt is required for stage role "${stage.role}"`,
        path: ['prompt'],
      });
    }
    // tool-only stage must declare at least one tool (domain-model.md § StageDefinition invariants)
    if (stage.role === 'tool-only' && stage.tools.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'tool-only stage must declare at least one tool',
        path: ['tools'],
      });
    }
    // Wave 2 invariant (domain-model.md § StageDefinition): human-wait must be off-gpu —
    // a human gate never burns idle GPU minutes.
    if (stage.role === 'human-wait' && stage.executionMode !== 'off-gpu') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'human-wait stage must have executionMode "off-gpu"',
        path: ['executionMode'],
      });
    }
  });
export type StageDefinition = z.infer<typeof StageDefinitionSchema>;

// § PipelineTemplate — docs/domain-model.md#entity-pipelinetemplate
// BR-002: stages.length >= 1 — empty-stages template rejected at catalogue load
// persistence: yaml_file_canonical; optional audit-mirror in pipeline_templates table
export const PipelineTemplateSchema = z.object({
  id: TemplateIdSchema,
  name: z.string().min(1),
  description: z.string().min(1),
  stages: z.array(StageDefinitionSchema).min(1),
  inputSchema: JsonSchemaSchema,
  defaultTimeoutMs: z.number().int().positive(),
  version: SemverSchema,
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type PipelineTemplate = z.infer<typeof PipelineTemplateSchema>;

// § PipelineRun — docs/domain-model.md#entity-pipelinerun
// BR-001: input validated against template.inputSchema before run creation
// correlationId: specker-minted, unique in DB, serves as OTel root span id
// startedAt: absent while status=queued; finishedAt: absent until terminal
export const PipelineRunSchema = z.object({
  id: RunIdSchema,
  templateId: TemplateIdSchema,
  templateVersion: SemverSchema,
  triggeredBy: TriggerSourceSchema,
  triggerActor: z.string().optional(),
  input: z.record(z.string(), z.unknown()),
  status: PipelineRunStatusSchema,
  startedAt: z.date().optional(),
  finishedAt: z.date().optional(),
  output: z.record(z.string(), z.unknown()).optional(),
  failureReason: z.string().optional(),
  correlationId: z.string().min(1),
  createdAt: z.date(),
});
export type PipelineRun = z.infer<typeof PipelineRunSchema>;

// § StageRun — docs/domain-model.md#entity-stagerun
// BR-003: attemptNumber <= stageDefinition.retryPolicy.maxAttempts
// llmCallIds / toolInvocationIds are reverse FKs in DB, not array columns (contracts-extracted.yaml note)
export const StageRunSchema = z.object({
  id: StageRunIdSchema,
  pipelineRunId: RunIdSchema,
  stageName: z.string().min(1),
  attemptNumber: z.number().int().min(1),
  status: StageRunStatusSchema,
  // Wave 2 (DL-0021): snapshot of StageDefinition.executionMode (survives template supersedure).
  executionMode: ExecutionModeSchema,
  // Wave 2: FK to the GpuSession this stage ran in. null for off-gpu stages and for
  // on-gpu stages still awaiting a session (BR-407).
  gpuSessionId: GpuSessionIdSchema.nullable(),
  // ADR-0017: (sourceRef, sha256) over every frozen artifact — zero-LLM staleness gate at dispatch.
  // null until the capsule is frozen on enqueue.
  inputDigest: z.array(InputDigestEntrySchema).nullable(),
  // ADR-0017: two-class acceptance oracle carried with the capsule. null when no gates apply.
  acceptance: z.array(AcceptanceGateSchema).nullable(),
  startedAt: z.date().optional(),
  finishedAt: z.date().optional(),
  input: z.record(z.string(), z.unknown()),
  output: z.record(z.string(), z.unknown()).optional(),
  failureReason: z.string().optional(),
});
export type StageRun = z.infer<typeof StageRunSchema>;

// § CronSchedule — docs/domain-model.md#entity-cronschedule
// BR-403: missed tick while agent offline is NOT replayed (skip-if-late)
// US-003: M5 scope
export const CronScheduleSchema = z.object({
  id: CronScheduleIdSchema,
  templateId: TemplateIdSchema,
  cronExpression: z.string().min(1),
  timezone: z.string().min(1),
  enabled: z.boolean(),
  lastTickAt: z.date().optional(),
  lastRunId: RunIdSchema.optional(),
  defaultInput: z.record(z.string(), z.unknown()),
});
export type CronSchedule = z.infer<typeof CronScheduleSchema>;
