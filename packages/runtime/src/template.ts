import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { PipelineStage } from './agent.js';

const RetrySchema = z
  .object({
    maxAttempts: z.number().int().min(1).default(1),
    backoffMs: z.number().int().min(0).default(0),
    backoffMultiplier: z.number().min(1).default(1),
  })
  .default({ maxAttempts: 1, backoffMs: 0, backoffMultiplier: 1 });

const StageRoleSchema = z.enum(['reason', 'classify', 'embed', 'tool-only', 'human-wait']);
const OnFailureSchema = z.enum(['fail-pipeline', 'skip', 'continue']).default('fail-pipeline');

const YamlStageSchema = z.object({
  name: z.string().min(1),
  role: StageRoleSchema,
  // Optional explicit LLM routing role (open enum — api.md LlmRole). When set, it overrides the
  // default stage-role→llm-role mapping below, letting a stage run on a DIFFERENT model than `reason`
  // (e.g. a heterogeneous critic on `critique` → qwen-coder, or a `code` stage). The router resolves
  // it via modelMap; an unmapped role falls back to `reason` (BR-303). See DL-0018 / ADR-0013.
  llmRole: z.string().min(1).optional(),
  prompt: z.string().nullable().optional(),
  userPrompt: z.string().optional(),
  tools: z.array(z.string()).default([]),
  // Output post-condition (ADR-0015): workspace-relative files the stage MUST produce. After the loop,
  // if any is missing the stage fails → retry → onFailure. Kills "vacuous success" (model ends with a
  // no-tool-call message having written nothing — e.g. a coder printing file contents instead of
  // calling fs.write_file). Empty/omitted = no post-condition.
  expectFiles: z.array(z.string().min(1)).optional(),
  retryPolicy: RetrySchema,
  timeoutMs: z.number().int().positive().optional(),
  onFailure: OnFailureSchema,
  budget: z
    .object({
      maxIterations: z.number().int().positive().optional(),
      maxToolCalls: z.number().int().positive().optional(),
      maxStageTokens: z.number().int().positive().optional(),
    })
    .optional(),
});

const YamlTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  description: z.string().default(''),
  defaultTimeoutMs: z.number().int().positive().default(60_000),
  inputSchema: z.unknown().optional(),
  stages: z.array(YamlStageSchema),
});

export interface PipelineTemplate {
  id: string;
  name: string;
  description: string;
  /** JSON Schema for the run input (api-openapi.yaml PipelineTemplate.inputSchema). Passthrough. */
  inputSchema?: unknown;
  stages: PipelineStage[];
}

const DEFAULT_BUDGET = { maxIterations: 12, maxToolCalls: 25, maxStageTokens: 16_000 };

/**
 * Parse a pipeline template (YAML, pipeline-authoring.md shape) into runtime PipelineStage[].
 * Fills BR-404 budget defaults + retry defaults. Rejects empty stages (BR-002). Pure.
 */
export function parseTemplate(yamlText: string): Result<PipelineTemplate> {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    return err(ErrorCode.INVALID_INPUT, `YAML parse error: ${e instanceof Error ? e.message : String(e)}`);
  }

  const parsed = YamlTemplateSchema.safeParse(raw);
  if (!parsed.success) {
    return err(ErrorCode.INVALID_INPUT, 'template failed schema validation', parsed.error.issues);
  }
  const tpl = parsed.data;
  if (tpl.stages.length === 0) {
    return err(ErrorCode.INVALID_INPUT, 'template has no stages (BR-002)');
  }

  const stages: PipelineStage[] = tpl.stages.map((s) => ({
    name: s.name,
    stageRole: s.role,
    llmRole: s.llmRole ?? (s.role === 'classify' ? 'classify' : s.role === 'embed' ? 'embed' : 'reason'),
    systemPrompt: s.prompt ?? '',
    userPrompt: s.userPrompt ?? '',
    tools: s.tools,
    budget: {
      maxIterations: s.budget?.maxIterations ?? DEFAULT_BUDGET.maxIterations,
      maxToolCalls: s.budget?.maxToolCalls ?? DEFAULT_BUDGET.maxToolCalls,
      maxStageTokens: s.budget?.maxStageTokens ?? DEFAULT_BUDGET.maxStageTokens,
      timeoutMs: s.timeoutMs ?? tpl.defaultTimeoutMs,
    },
    retry: s.retryPolicy,
    onFailure: s.onFailure,
    ...(s.expectFiles !== undefined ? { expectFiles: s.expectFiles } : {}),
  }));

  return ok({
    id: tpl.id,
    name: tpl.name,
    description: tpl.description,
    ...(tpl.inputSchema !== undefined ? { inputSchema: tpl.inputSchema } : {}),
    stages,
  });
}
