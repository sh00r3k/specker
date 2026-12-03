import { ErrorCode, ok, err, type Result } from '@specker/contracts';
import { createBudgetTracker, type BudgetLimits, type CheckResult } from './budget.js';

// ── Harness-internal chat contract ───────────────────────────────────────────
// The LLM call is injected as `chat` so the loop is testable without HTTP. An adapter
// (llm-client) maps a raw OpenAI-compatible response → ChatTurn.

export interface HarnessMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
}

export interface HarnessToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface ChatTurn {
  content: string | null;
  toolCalls: HarnessToolCall[];
  usage: { promptTokens: number; completionTokens: number };
}

export interface ChatRequest {
  messages: HarnessMessage[];
  tools: string[];
  llmRole: string;
}

// ── Stage execution ──────────────────────────────────────────────────────────

export type StageRole = 'reason' | 'classify' | 'embed' | 'tool-only' | 'human-wait';

export interface StageExecInput {
  stageRole: StageRole;
  llmRole: string;
  systemPrompt: string;
  history: HarnessMessage[];
  tools: string[];
  budget: BudgetLimits;
}

export interface StageOutput {
  content: string;
  iterations: number;
  toolCalls: number;
}

export interface StageExecutorDeps {
  chat(req: ChatRequest): Promise<Result<ChatTurn>>;
  invokeTool(toolId: string, args: unknown): Promise<Result<unknown>>;
  isDenied(command: string): { denied: boolean; pattern?: string };
  logger?: { warn(event: unknown): void };
}

export interface StageExecutor {
  execute(input: StageExecInput): Promise<Result<StageOutput>>;
}

function budgetError(check: Extract<CheckResult, { exceeded: true }>): Result<never> {
  if (check.reason === 'loop_stall') {
    return err(ErrorCode.INTERNAL, `stage loop stalled on tool '${check.toolId}'`, {
      reason: 'loop_stall',
      toolId: check.toolId,
    });
  }
  if (check.kind === 'wallclock') {
    return err(ErrorCode.TIMEOUT, 'stage exceeded its wall-clock budget', {
      reason: 'budget_exceeded',
      kind: 'wallclock',
    });
  }
  return err(ErrorCode.INTERNAL, `stage exceeded its ${check.kind} budget`, {
    reason: 'budget_exceeded',
    kind: check.kind,
  });
}

/** Extract a denylist-checkable command from tool args (only the `command` field, if a string). */
function commandOf(args: unknown): string {
  if (typeof args === 'object' && args !== null && 'command' in args) {
    const c = (args as { command: unknown }).command;
    return typeof c === 'string' ? c : '';
  }
  return '';
}

/**
 * The Specker agent harness (ADR-0008): execute ONE StageRun.
 * - `reason` → bounded LLM↔tools loop with budgets (BR-404), anti-spin, and deny-checked tools.
 * - `classify` → a single LLM call.
 * - other roles → not handled by the harness core in M1.
 *
 * A weaker local model is made reliable by the harness, not the model: every iteration is
 * budget-checked, repeated tool calls trip loop_stall, and the loop never throws (CR-4).
 */
export function createStageExecutor(deps: StageExecutorDeps): StageExecutor {
  async function runSingleCall(input: StageExecInput): Promise<Result<StageOutput>> {
    const messages: HarnessMessage[] = [
      { role: 'system', content: input.systemPrompt },
      ...input.history,
    ];
    const resp = await deps.chat({ messages, tools: [], llmRole: input.llmRole });
    if (!resp.ok) return resp;
    return ok({ content: resp.data.content ?? '', iterations: 1, toolCalls: 0 });
  }

  async function runReasonLoop(input: StageExecInput): Promise<Result<StageOutput>> {
    const budget = createBudgetTracker(input.budget);
    const messages: HarnessMessage[] = [
      { role: 'system', content: input.systemPrompt },
      ...input.history,
    ];
    let iterations = 0;
    let toolCalls = 0;

    for (;;) {
      budget.recordIteration();
      iterations++;
      const pre = budget.check();
      if (pre.exceeded) return budgetError(pre);

      const resp = await deps.chat({ messages, tools: input.tools, llmRole: input.llmRole });
      if (!resp.ok) return resp;
      budget.recordTokens(resp.data.usage.promptTokens + resp.data.usage.completionTokens);

      const turn = resp.data;
      if (turn.toolCalls.length === 0) {
        const post = budget.check();
        if (post.exceeded) return budgetError(post);
        return ok({ content: turn.content ?? '', iterations, toolCalls });
      }

      messages.push({ role: 'assistant', content: turn.content ?? '' });

      for (const tc of turn.toolCalls) {
        toolCalls++;
        budget.recordToolCall(tc.name, JSON.stringify(tc.args));
        const spin = budget.check();
        if (spin.exceeded) return budgetError(spin);

        const command = commandOf(tc.args);
        if (command !== '') {
          const deny = deps.isDenied(command);
          if (deny.denied) {
            deps.logger?.warn({ event: 'tool.denied', toolId: tc.name, pattern: deny.pattern });
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              content: `DENIED by policy${deny.pattern !== undefined ? ` (pattern: ${deny.pattern})` : ''}`,
            });
            continue;
          }
        }

        const result = await deps.invokeTool(tc.name, tc.args);
        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          content: result.ok ? JSON.stringify(result.data) : `ERROR ${result.code}: ${result.error}`,
        });
      }

      const after = budget.check();
      if (after.exceeded) return budgetError(after);
    }
  }

  return {
    async execute(input: StageExecInput): Promise<Result<StageOutput>> {
      switch (input.stageRole) {
        case 'reason':
          return runReasonLoop(input);
        case 'classify':
          return runSingleCall(input);
        default:
          return err(
            ErrorCode.INVALID_INPUT,
            `stage role '${input.stageRole}' is not handled by the harness core (M1 supports reason + classify)`,
          );
      }
    },
  };
}
