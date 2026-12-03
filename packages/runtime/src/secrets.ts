import { createScrubber } from '@specker/security-manager';

/**
 * Env vars whose VALUES must never appear in a persisted tool input or trace (BR-203 / SR-2).
 * The LLM key + the REST bearer token are the secrets the agent actually handles today; once an
 * encrypted vault lands, its entries get folded into the same scrubber.
 */
const SECRET_ENV_KEYS = ['LLM_API_KEY', 'REST_API_AUTH_TOKEN'] as const;

/**
 * Build a BR-203 scrubber from the process's sensitive env values. Wired into the telemetry
 * collector's `scrubInput` seam so `tool_invocations.input` (and any trace) has secrets replaced
 * by `[SECRET:<KEY>]` before persistence. Empty values are ignored (a scrubber can't mask "").
 */
export function buildSecretScrubber(env: Record<string, string | undefined>): (v: unknown) => unknown {
  const vault = new Map<string, string>();
  for (const key of SECRET_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== '') vault.set(key, value);
  }
  return createScrubber(vault);
}
