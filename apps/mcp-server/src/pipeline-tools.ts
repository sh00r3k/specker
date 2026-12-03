import { z } from 'zod';
import {
  runPipeline,
  buildDefaultRegistry,
  type PipelineTemplate,
  type RunPipelineDeps,
} from '@specker/runtime';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '@specker/tool-registry';

/** MCP tool-call result shape (SDK-agnostic; the SDK bin maps it 1:1). */
export interface McpTextResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  handler(args: { project_path: string; input?: string }): Promise<McpTextResult>;
}

export interface BuildPipelineToolsDeps {
  templates: PipelineTemplate[];
  baseUrl: string;
  apiKey: string;
  reasonModel?: string;
  /** Injectable LLM transport (defaults to the real HTTP one) — fake it in tests. */
  chat?: RunPipelineDeps['chat']['chat'];
  logger?: { warn(event: unknown): void };
}

/**
 * One MCP tool per registered PipelineTemplate (US-002): `tools/list` → these descriptors,
 * `tools/call(name, { project_path, input })` → the same PipelineManager.dispatch path as the CLI.
 * SDK-agnostic so the loop is unit-tested without a transport; the stdio bin just registers them.
 */
export function buildPipelineTools(deps: BuildPipelineToolsDeps): McpToolDescriptor[] {
  const inputSchema = z.object({
    project_path: z.string().min(1).describe('Absolute path to the project workspace'),
    input: z.string().optional().describe('Task description fed to the first stage'),
  });
  const reasonModel = deps.reasonModel ?? 'reason-model';

  return deps.templates.map((tpl) => ({
    name: tpl.id,
    description: tpl.description.trim() !== '' ? tpl.description.trim() : `Run the '${tpl.id}' pipeline`,
    inputSchema,
    async handler(args): Promise<McpTextResult> {
      const runDeps: RunPipelineDeps = {
        chat: {
          modelMap: {
            reason: { model: reasonModel, baseUrl: deps.baseUrl },
            classify: { model: reasonModel, baseUrl: deps.baseUrl },
            embed: { model: 'embed-model', baseUrl: deps.baseUrl },
          },
          apiKey: deps.apiKey,
          ...(deps.chat !== undefined ? { chat: deps.chat } : {}),
        },
        registry: buildDefaultRegistry(),
        isDenied: (cmd) => matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS),
        invocationContext: { workspaceDir: args.project_path },
        ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
      };

      const task = args.input;
      const stages =
        task !== undefined && task !== ''
          ? tpl.stages.map((s, i) =>
              i === 0 ? { ...s, userPrompt: s.userPrompt === '' ? task : `${s.userPrompt}\n\n${task}` } : s,
            )
          : tpl.stages;

      const result = await runPipeline(stages, runDeps);
      if (!result.ok) {
        return { content: [{ type: 'text', text: `runner error: ${result.error}` }], isError: true };
      }
      const lines = result.data.stages.map((s) => `  ${s.status} — ${s.name} (${s.attempts})`).join('\n');
      return {
        content: [{ type: 'text', text: `pipeline ${result.data.status}\n${lines}` }],
        isError: result.data.status !== 'succeeded',
      };
    },
  }));
}
