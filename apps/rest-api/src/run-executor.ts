import {
  runPipeline,
  buildDefaultRegistry,
  buildDefaultToolSpecs,
  createTelemetryCollector,
  buildSecretScrubber,
  pipelineStatusToRunStatus,
  type PipelineTemplate,
  type RunPipelineDeps,
  type RunStore,
  type RunRecord,
  type RunJob,
  type EventPublisher,
} from '@specker/runtime';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS, type MemoryService } from '@specker/tool-registry';

/** Run-relevant slice of the app config — shared by the inline (no-Redis) and worker paths. */
export interface ExecContext {
  baseUrl: string;
  apiKey: string;
  token: string;
  store: RunStore;
  reasonModel?: string;
  embedBaseUrl?: string;
  embedModel?: string;
  memory?: MemoryService;
  searxngUrl?: string;
  events?: EventPublisher;
  chat?: RunPipelineDeps['chat']['chat'];
  logger?: { warn(event: unknown): void };
}

/**
 * Execute one pipeline run end-to-end: mark running → harness loop → persist the final record
 * (status + stages + telemetry). Used by both the synchronous handler (no queue) and the BullMQ
 * worker (Cap 5.2.1). Returns the persisted RunRecord.
 */
export async function executeRun(job: RunJob, tpl: PipelineTemplate, ctx: ExecContext): Promise<RunRecord> {
  const startedAt = new Date().toISOString();
  await ctx.store.upsertStatus({ runId: job.runId, templateId: tpl.id, status: 'running', startedAt });

  const reasonModel = ctx.reasonModel ?? 'reason-model';
  const telemetry = createTelemetryCollector({
    scrubInput: buildSecretScrubber({ LLM_API_KEY: ctx.apiKey, REST_API_AUTH_TOKEN: ctx.token }),
  });
  const toolOpts = {
    ...(ctx.memory !== undefined ? { memory: ctx.memory } : {}),
    ...(ctx.searxngUrl !== undefined && ctx.searxngUrl !== '' ? { searxngUrl: ctx.searxngUrl } : {}),
  };
  const runDeps: RunPipelineDeps = {
    chat: {
      modelMap: {
        reason: { model: reasonModel, baseUrl: ctx.baseUrl },
        classify: { model: reasonModel, baseUrl: ctx.baseUrl },
        embed: { model: ctx.embedModel ?? 'embed-model', baseUrl: ctx.embedBaseUrl ?? ctx.baseUrl },
      },
      apiKey: ctx.apiKey,
      toolSpecs: buildDefaultToolSpecs(toolOpts),
      ...(ctx.chat !== undefined ? { chat: ctx.chat } : {}),
    },
    registry: buildDefaultRegistry(toolOpts),
    isDenied: (cmd) => matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS),
    invocationContext: { workspaceDir: job.project },
    telemetry,
    correlationId: job.runId,
    ...(ctx.events !== undefined ? { events: ctx.events } : {}),
    ...(ctx.logger !== undefined ? { logger: ctx.logger } : {}),
  };

  const stages =
    job.input !== ''
      ? tpl.stages.map((s, i) =>
          i === 0 ? { ...s, userPrompt: s.userPrompt === '' ? job.input : `${s.userPrompt}\n\n${job.input}` } : s,
        )
      : tpl.stages;

  const result = await runPipeline(stages, runDeps);
  const record: RunRecord = {
    runId: job.runId,
    templateId: tpl.id,
    status: result.ok ? pipelineStatusToRunStatus(result.data.status) : 'failed',
    startedAt,
    finishedAt: new Date().toISOString(),
    stages: result.ok ? result.data.stages.map((s) => ({ name: s.name, status: s.status, attempts: s.attempts })) : [],
    llmCalls: [...telemetry.llmCalls],
    toolInvocations: [...telemetry.toolInvocations],
  };
  await ctx.store.save(record);
  return record;
}
