// § llm context — ModelEntry, LlmCall
// Spec: docs/domain-model.md, contracts-extracted.yaml § llm
// BR-301 BR-302 BR-303 BR-304 / US-005

import { z } from 'zod';

import { LlmCallIdSchema, RunIdSchema, StageRunIdSchema } from '../ids.js';
import { LlmCallStatusSchema } from '../enums.js';

// § ModelEntry — docs/domain-model.md#entity-modelentry-config-level-not-persisted
// BR-301 BR-304: baseUrl must be loopback / allowlisted host; remote must use HTTPS via auth proxy
// apiKey is a vault reference path — never a plaintext secret value (BR-203)
// roleId is the LLM routing role key (reason|classify|embed|tool-call|<custom>)
//   — distinct from StageDefinition.role (stage role). BR-303: unknown role falls back to "reason".
// persistence: not_persisted — config-only
export const ModelEntrySchema = z.object({
  roleId: z.string().min(1),
  modelName: z.string().min(1),
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  maxContextTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  temperature: z.number().min(0).max(2),
});
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

// § LlmCall — docs/domain-model.md#entity-llmcall
// BR-302: promptTokens, completionTokens, latencyMs NOT NULL for every LlmCall
// promptTokens > 0 always; completionTokens > 0 when succeeded (domain invariant, not enforced here)
export const LlmCallSchema = z.object({
  id: LlmCallIdSchema,
  pipelineRunId: RunIdSchema,
  stageRunId: StageRunIdSchema,
  role: z.string().min(1),
  modelName: z.string().min(1),
  promptTokens: z.number().int().min(1),
  completionTokens: z.number().int().min(0),
  latencyMs: z.number().int().min(0),
  status: LlmCallStatusSchema,
  failureReason: z.string().optional(),
  startedAt: z.date(),
  traceSpanId: z.string().min(1),
});
export type LlmCall = z.infer<typeof LlmCallSchema>;
