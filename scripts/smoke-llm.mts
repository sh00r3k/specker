/**
 * Real-vLLM smoke test for @specker/llm-client (NOT a mock).
 * Proves our OpenAI-compatible client talks to a live backend end-to-end.
 *
 * Usage:
 *   LLM_BASE_URL=http://host[/path] LLM_API_KEY=... LLM_MODEL=... pnpm tsx scripts/smoke-llm.mts
 *
 * baseUrl must NOT include /v1 — the client appends /v1/chat/completions.
 */
import { chatCompletion, validateLlmEndpoint } from '../packages/llm-client/src/index.ts';

const baseUrl = process.env.LLM_BASE_URL;
const apiKey = process.env.LLM_API_KEY;
const model = process.env.LLM_MODEL ?? process.env.LLM_MODEL_REASON;

if (baseUrl === undefined || apiKey === undefined || model === undefined) {
  process.stderr.write('set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL\n');
  process.exit(2);
}

// Show what our BR-301/BR-304 endpoint guard thinks of this endpoint (advisory here).
const guard = validateLlmEndpoint(baseUrl, {
  allowlist: (process.env.LLM_ALLOWED_REMOTE_HOSTS ?? '').split(',').filter(Boolean),
  remoteIsPrivate: process.env.LLM_REMOTE_IS_PRIVATE === 'true',
});
process.stderr.write(`endpoint-guard: ${JSON.stringify(guard)}\n`);

const started = Date.now();
const res = await chatCompletion({
  baseUrl,
  apiKey,
  body: {
    model,
    messages: [{ role: 'user', content: 'Reply with exactly the token SPECKER_OK and nothing else.' }],
    max_tokens: 256,
    temperature: 0,
  },
  signal: AbortSignal.timeout(90_000),
});
const ms = Date.now() - started;

if (!res.ok) {
  process.stderr.write(`FAIL (${ms}ms): ${res.code} ${res.error}\n`);
  process.exit(1);
}

const data = res.data as {
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
};
const content = data.choices?.[0]?.message?.content ?? '(no content)';
process.stdout.write(
  `OK (${ms}ms) model=${data.model ?? '?'} ` +
    `tokens=${data.usage?.prompt_tokens ?? '?'}/${data.usage?.completion_tokens ?? '?'}\n` +
    `reply: ${content.trim()}\n`,
);
