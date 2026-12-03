import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import { chatCompletion, resolveModel, type ModelEntry } from '@specker/llm-client';
import type { ChatTurn, ChatRequest, HarnessMessage } from '@specker/harness';

/**
 * Adapter: raw OpenAI-compatible chat-completion response → harness `ChatTurn`.
 * Defensive (input is `unknown`): any shape problem → typed LLM_INVALID_OUTPUT (LR-3).
 */
export function toChatTurn(raw: unknown): Result<ChatTurn> {
  if (typeof raw !== 'object' || raw === null) {
    return err(ErrorCode.LLM_INVALID_OUTPUT, 'LLM response is not an object');
  }
  const obj = raw as { choices?: unknown; usage?: unknown };
  if (!Array.isArray(obj.choices) || obj.choices.length === 0) {
    return err(ErrorCode.LLM_INVALID_OUTPUT, 'LLM response has no choices');
  }
  const first = obj.choices[0] as { message?: unknown };
  if (typeof first.message !== 'object' || first.message === null) {
    return err(ErrorCode.LLM_INVALID_OUTPUT, 'LLM choice has no message');
  }
  const msg = first.message as { content?: unknown; tool_calls?: unknown };
  const content = typeof msg.content === 'string' ? msg.content : null;

  const toolCalls: ChatTurn['toolCalls'] = [];
  if (Array.isArray(msg.tool_calls)) {
    for (const raw of msg.tool_calls) {
      const tc = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
      const name = typeof tc.function?.name === 'string' ? tc.function.name : '';
      if (name === '') {
        return err(ErrorCode.LLM_INVALID_OUTPUT, 'tool_call is missing a function name');
      }
      const argsStr = typeof tc.function?.arguments === 'string' ? tc.function.arguments : '{}';
      let args: unknown;
      try {
        args = JSON.parse(argsStr);
      } catch {
        return err(ErrorCode.LLM_INVALID_OUTPUT, `tool_call '${name}' has non-JSON arguments`);
      }
      toolCalls.push({ id: typeof tc.id === 'string' ? tc.id : '', name, args });
    }
  }

  const usageRaw = obj.usage as { prompt_tokens?: unknown; completion_tokens?: unknown } | undefined;
  return ok({
    content,
    toolCalls,
    usage: {
      promptTokens: typeof usageRaw?.prompt_tokens === 'number' ? usageRaw.prompt_tokens : 0,
      completionTokens: typeof usageRaw?.completion_tokens === 'number' ? usageRaw.completion_tokens : 0,
    },
  });
}

/** harness messages → OpenAI-compatible message objects. */
export function toOpenAIMessages(messages: HarnessMessage[]): Array<Record<string, unknown>> {
  return messages.map((m) =>
    m.role === 'tool'
      ? { role: 'tool', content: m.content, tool_call_id: m.toolCallId ?? '' }
      : { role: m.role, content: m.content },
  );
}

export interface OpenAIToolSpec {
  name: string;
  description: string;
  parameters: unknown;
}

/** One LLM call's telemetry (BR-302) — emitted per call so the runtime can persist an LlmCall row. */
export interface LlmCallObservation {
  role: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: 'succeeded' | 'failed';
}

export interface CreateChatDeps {
  modelMap: Record<string, ModelEntry>;
  apiKey: string;
  toolSpecs?: Record<string, OpenAIToolSpec>;
  temperature?: number;
  /** Injectable HTTP call (defaults to the real chatCompletion) — fake it in tests. */
  chat?: typeof chatCompletion;
  /** Per-call telemetry sink (BR-302) — fires once per LLM call, success or failure. */
  onCall?: (obs: LlmCallObservation) => void;
  logger?: { warn(event: unknown): void };
}

/**
 * Build the harness `chat` dependency: route role→model (BR-303), assemble an OpenAI-compatible
 * request body, call the LLM over HTTP, and adapt the response back to a ChatTurn.
 */
export function createChat(deps: CreateChatDeps): (req: ChatRequest) => Promise<Result<ChatTurn>> {
  const doChat = deps.chat ?? chatCompletion;
  return async (req: ChatRequest): Promise<Result<ChatTurn>> => {
    const model = resolveModel(req.llmRole, deps.modelMap, { logger: deps.logger });

    // Build the wire tool list AND a wire-name → tool-id map (the OpenAI function name is the
    // sanitized id, e.g. fs_write_file; the harness invokes by the real id, e.g. fs.write_file).
    const wireToId = new Map<string, string>();
    const tools = req.tools
      .map((id) => {
        const s = deps.toolSpecs?.[id];
        if (s !== undefined) wireToId.set(s.name, id);
        return s;
      })
      .filter((s): s is OpenAIToolSpec => s !== undefined)
      .map((s) => ({ type: 'function', function: { name: s.name, description: s.description, parameters: s.parameters } }));

    const body: Record<string, unknown> = {
      model: model.model,
      messages: toOpenAIMessages(req.messages),
      ...(deps.temperature !== undefined ? { temperature: deps.temperature } : {}),
      // tool_choice 'auto' lets the model decide when to call a tool (needs vLLM
      // --enable-auto-tool-choice + a --tool-call-parser on the backend).
      ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    };

    const startedAt = Date.now();
    const raw = await doChat({ baseUrl: model.baseUrl, apiKey: deps.apiKey, body });
    const latencyMs = Date.now() - startedAt;
    const observe = (promptTokens: number, completionTokens: number, status: 'succeeded' | 'failed'): void => {
      deps.onCall?.({ role: req.llmRole, model: model.model, promptTokens, completionTokens, latencyMs, status });
    };
    if (!raw.ok) {
      observe(0, 0, 'failed');
      return raw;
    }
    const turn = toChatTurn(raw.data);
    if (!turn.ok) {
      observe(0, 0, 'failed');
      return turn;
    }
    observe(turn.data.usage.promptTokens, turn.data.usage.completionTokens, 'succeeded');
    // Map wire function names back to registry tool ids before the harness invokes them.
    const toolCalls = turn.data.toolCalls.map((tc) => ({ ...tc, name: wireToId.get(tc.name) ?? tc.name }));
    return ok({ ...turn.data, toolCalls });
  };
}
