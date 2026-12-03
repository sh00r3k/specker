import { z } from 'zod';

const uuidBase = z.string().uuid();

export const RunIdSchema = uuidBase.brand<'RunId'>();
export type RunId = z.infer<typeof RunIdSchema>;

export const StageRunIdSchema = uuidBase.brand<'StageRunId'>();
export type StageRunId = z.infer<typeof StageRunIdSchema>;

export const ToolInvocationIdSchema = uuidBase.brand<'ToolInvocationId'>();
export type ToolInvocationId = z.infer<typeof ToolInvocationIdSchema>;

export const LlmCallIdSchema = uuidBase.brand<'LlmCallId'>();
export type LlmCallId = z.infer<typeof LlmCallIdSchema>;

export const CronScheduleIdSchema = uuidBase.brand<'CronScheduleId'>();
export type CronScheduleId = z.infer<typeof CronScheduleIdSchema>;

export const ProjectIdSchema = uuidBase.brand<'ProjectId'>();
export type ProjectId = z.infer<typeof ProjectIdSchema>;

export const NoteIdSchema = uuidBase.brand<'NoteId'>();
export type NoteId = z.infer<typeof NoteIdSchema>;

export const EmbeddingIdSchema = uuidBase.brand<'EmbeddingId'>();
export type EmbeddingId = z.infer<typeof EmbeddingIdSchema>;

// Wave 2 (DL-0021): one rented GPU rental cycle (gpu-up → gpu-down).
export const GpuSessionIdSchema = uuidBase.brand<'GpuSessionId'>();
export type GpuSessionId = z.infer<typeof GpuSessionIdSchema>;

// TemplateId is a slug (kebab-case string), not a UUID — e.g. "review-and-fix"
export const TemplateIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9-]+$/, 'TemplateId must be a lowercase kebab slug')
  .brand<'TemplateId'>();
export type TemplateId = z.infer<typeof TemplateIdSchema>;
