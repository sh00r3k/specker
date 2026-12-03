import { validateLlmEndpoint } from '@specker/llm-client';

/** Minimal env surface the endpoint guard reads (BR-301 / BR-304). */
export interface LlmEndpointEnv {
  LLM_BASE_URL?: string | undefined;
  LLM_ALLOWED_REMOTE_HOSTS?: string | undefined;
  LLM_REMOTE_IS_PRIVATE?: string | undefined;
}

export type AssertEndpointResult = { ok: true; url: URL } | { ok: false; message: string };

/**
 * Validate the configured LLM endpoint at process startup — the SR-4 local-only mandate made
 * enforceable (BR-301 host allowlist + BR-304 https-for-remote). Without this the apps would call
 * whatever `LLM_BASE_URL` points at, defeating the whole product thesis.
 *
 * Loopback (127.0.0.1 / localhost / ::1) always passes — our prod link is a loopback SSH reverse
 * tunnel (DL-0012), so this never breaks the real deployment. A non-loopback host must be listed in
 * `LLM_ALLOWED_REMOTE_HOSTS` (comma-separated) and reached over https unless
 * `LLM_REMOTE_IS_PRIVATE=true` (VPN/LAN). Returns a plain ok/message so callers can exit(5) without
 * importing Result.
 */
export function assertLlmEndpoint(env: LlmEndpointEnv): AssertEndpointResult {
  const baseUrl = env.LLM_BASE_URL;
  if (baseUrl === undefined || baseUrl === '') {
    return { ok: false, message: 'LLM_BASE_URL is not set' };
  }
  const allowlist = (env.LLM_ALLOWED_REMOTE_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter((h) => h !== '');
  const remoteIsPrivate = env.LLM_REMOTE_IS_PRIVATE === 'true';

  const res = validateLlmEndpoint(baseUrl, { allowlist, remoteIsPrivate });
  return res.ok ? { ok: true, url: res.data } : { ok: false, message: `${res.code}: ${res.error}` };
}
