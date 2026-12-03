import { z } from 'zod';
import { ErrorCode, err, type Result } from '@specker/contracts';

/** Per-invocation context handed to a tool's exec (workspace scoping, cancellation). */
export interface InvocationContext {
  readonly pipelineRunId?: string;
  readonly stageRunId?: string;
  readonly workspaceDir?: string;
  readonly signal?: AbortSignal;
}

/**
 * Runtime tool — the EXECUTABLE interface (api.md §5). Distinct from the persisted
 * `ToolDefinition` metadata in @specker/contracts (which is JSON-Schema based, for MCP
 * discovery). Here `inputSchema`/`outputSchema` are live Zod schemas and `exec` runs it.
 */
export interface ToolDefinition<I = unknown, O = unknown> {
  readonly id: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<I>;
  readonly outputSchema: z.ZodType<O>;
  readonly requiresWorkspace: boolean;
  readonly sandboxLevel: 'none' | 'workspace-bound' | 'process-isolated';
  /** ADR-0011: true = mutating tool; harness won't blind-retry without a dedup key (BR-405). */
  readonly sideEffecting: boolean;
  readonly timeoutMs: number;
  exec(input: I, ctx: InvocationContext): Promise<Result<O>>;
}

/** Discovery view — no exec, no Zod objects (what `list()` / MCP tools/list expose). */
export interface ToolSummary {
  readonly id: string;
  readonly description: string;
  readonly requiresWorkspace: boolean;
  readonly sandboxLevel: ToolDefinition['sandboxLevel'];
  readonly sideEffecting: boolean;
  readonly timeoutMs: number;
}

export interface ToolRegistry {
  register<I, O>(tool: ToolDefinition<I, O>): void;
  has(id: string): boolean;
  list(): ToolSummary[];
  invoke(toolId: string, input: unknown, ctx: InvocationContext): Promise<Result<unknown>>;
}

export function createToolRegistry(): ToolRegistry {
  const tools = new Map<string, ToolDefinition>();

  return {
    register<I, O>(tool: ToolDefinition<I, O>): void {
      if (tools.has(tool.id)) {
        // Setup-time programmer error (not an orchestration boundary) — fail loudly.
        throw new Error(`tool already registered: ${tool.id}`);
      }
      tools.set(tool.id, tool as unknown as ToolDefinition);
    },

    has(id: string): boolean {
      return tools.has(id);
    },

    list(): ToolSummary[] {
      return [...tools.values()].map((t) => ({
        id: t.id,
        description: t.description,
        requiresWorkspace: t.requiresWorkspace,
        sandboxLevel: t.sandboxLevel,
        sideEffecting: t.sideEffecting,
        timeoutMs: t.timeoutMs,
      }));
    },

    async invoke(toolId: string, input: unknown, ctx: InvocationContext): Promise<Result<unknown>> {
      const tool = tools.get(toolId);
      if (tool === undefined) {
        return err(ErrorCode.INVALID_INPUT, `unknown tool: ${toolId}`);
      }
      if (tool.requiresWorkspace && ctx.workspaceDir === undefined) {
        return err(ErrorCode.INVALID_INPUT, `tool ${toolId} requires a workspace but none was provided`);
      }
      const parsed = tool.inputSchema.safeParse(input);
      if (!parsed.success) {
        return err(ErrorCode.INVALID_INPUT, `invalid input for tool ${toolId}`, parsed.error.issues);
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<Result<unknown>>((resolve) => {
          timer = setTimeout(
            () => resolve(err(ErrorCode.TIMEOUT, `tool ${toolId} timed out after ${tool.timeoutMs}ms`)),
            tool.timeoutMs,
          );
        });
        return await Promise.race([tool.exec(parsed.data, ctx), timeout]);
      } catch (e) {
        // Public boundary never throws (CR-4): a tool that throws becomes a typed Result.
        return err(ErrorCode.INTERNAL, `tool ${toolId} threw during execution`, { cause: String(e) });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}
