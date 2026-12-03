import {
  type Result,
  ok,
  err,
  ErrorCode,
  type ExecutionMode,
} from '@specker/contracts';
import { type EphemeralAllowlist } from './ephemeral-allowlist.js';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const VALID_SCHEMES = new Set(['http:', 'https:']);

function isLoopback(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

// URL parses IPv6 hosts with brackets (e.g. "[::1]"); strip them so loopback/allowlist
// comparisons match bare forms like "::1".
function normalizeHostname(raw: string): string {
  return raw.toLowerCase().replace(/^\[|\]$/g, '');
}

export function validateLlmEndpoint(
  url: string,
  opts: { allowlist: string[]; remoteIsPrivate: boolean },
): Result<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(ErrorCode.LLM_FORBIDDEN_ENDPOINT, 'invalid URL: failed to parse');
  }

  if (!VALID_SCHEMES.has(parsed.protocol)) {
    return err(
      ErrorCode.LLM_FORBIDDEN_ENDPOINT,
      `scheme ${parsed.protocol} not allowed, use http or https`,
    );
  }

  const hostname = normalizeHostname(parsed.hostname);

  if (isLoopback(hostname)) {
    return ok(parsed);
  }

  const allowlistLower = opts.allowlist.map((h) => h.toLowerCase());
  if (!allowlistLower.includes(hostname)) {
    return err(
      ErrorCode.LLM_FORBIDDEN_ENDPOINT,
      `host ${hostname} not allowed: not in allowlist`,
    );
  }

  if (parsed.protocol === 'http:' && !opts.remoteIsPrivate) {
    return err(
      ErrorCode.LLM_FORBIDDEN_ENDPOINT,
      `remote host requires https when remoteIsPrivate is false`,
    );
  }

  return ok(parsed);
}

// Wave 2 (DL-0021) guard — extends BR-301 with the dynamic ephemeral allowlist and BR-305/BR-304
// sovereignty + transport constraints. The static path (loopback / static allowlist / HTTPS) is
// delegated to validateLlmEndpoint above and stays byte-for-byte unchanged.
//
// Resolution order for a requesting stage's executionMode:
//   - loopback            → always allowed (local process OR SSH-tunneled, encrypted-by-construction)
//   - static allowlist    → allowed for any executionMode (subject to the existing HTTPS rule)
//   - ephemeral (rented)  → allowed ONLY for on-gpu stages, and ONLY when the endpoint resolves to
//                           loopback (BR-304 / DL-0021 #6: rented endpoints are reverse-tunneled to
//                           a the orchestrator host loopback address; a direct non-loopback rented outbound is
//                           rejected with LLM_FORBIDDEN_ENDPOINT).
//   - off-gpu stages      → loopback / static allowlist ONLY; never an ephemeral endpoint
//                           (sovereignty floor — off-gpu work must not leave the orchestrator host for rented infra).
export interface GuardOpts {
  /** Static remote hosts (Wave 1 always-on self-hosted inference). */
  allowlist: string[];
  /** Whether the static remote link is a private network (VPN/LAN) permitting plaintext http. */
  remoteIsPrivate: boolean;
  /** Dynamic ephemeral allowlist owned by the GPU Session Manager. */
  ephemeral: EphemeralAllowlist;
  /** Execution mode of the stage requesting the call (sovereignty discriminator). */
  executionMode: ExecutionMode;
}

export function guardLlmEndpoint(url: string, opts: GuardOpts): Result<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(ErrorCode.LLM_FORBIDDEN_ENDPOINT, 'invalid URL: failed to parse');
  }

  if (!VALID_SCHEMES.has(parsed.protocol)) {
    return err(
      ErrorCode.LLM_FORBIDDEN_ENDPOINT,
      `scheme ${parsed.protocol} not allowed, use http or https`,
    );
  }

  const hostname = normalizeHostname(parsed.hostname);
  const loopback = isLoopback(hostname);
  const ephemeral = opts.ephemeral.has(hostname);

  // 1. Ephemeral (rented GPU session) path takes precedence when the host is currently registered,
  //    because rented endpoints carry sovereignty + transport rules even when they resolve to a
  //    loopback address (the reverse-tunnel case). Without this precedence an off-gpu stage could
  //    sneak onto a rented loopback endpoint via the static loopback rule.
  if (ephemeral) {
    // Sovereignty (BR-305 floor): off-gpu stages never reach an ephemeral endpoint.
    if (opts.executionMode === 'off-gpu') {
      return err(
        ErrorCode.LLM_FORBIDDEN_ENDPOINT,
        `off-gpu stage may not use ephemeral rented endpoint ${hostname}`,
      );
    }

    // BR-304 / DL-0021 #6: rented endpoints must be reached over a loopback reverse tunnel; a
    // direct non-loopback rented outbound is forbidden.
    if (!loopback) {
      return err(
        ErrorCode.LLM_FORBIDDEN_ENDPOINT,
        `rented endpoint ${hostname} must be reached over a loopback reverse tunnel, not a direct outbound`,
      );
    }

    return ok(parsed);
  }

  // 2. Static path (loopback or static allowlist) — reuse the canonical guard so HTTPS-for-remote
  //    behavior is identical to the Wave 1 guard. Authoritative for non-ephemeral hosts.
  return validateLlmEndpoint(url, {
    allowlist: opts.allowlist,
    remoteIsPrivate: opts.remoteIsPrivate,
  });
}
