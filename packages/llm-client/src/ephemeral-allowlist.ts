// Wave 2 (DL-0021) dynamic ephemeral allowlist (BR-301 amendment).
//
// A rented GPU session, while it is provisioning/active/draining, exposes an OpenAI-compatible
// endpoint that on-gpu stages may call. The GPU Session Manager registers that endpoint here when
// the session becomes reachable and unregisters it when the session transitions to `ended`
// (domain-model.md § GpuSession). Off-gpu stages NEVER reach an ephemeral endpoint — the guard
// (endpoint-guard.ts) checks the requesting stage's executionMode (sovereignty constraint).
//
// Per DL-0021 Locked answer #6, a rented endpoint is always reached over a reverse SSH tunnel to a
// the orchestrator host loopback address, so a registered ephemeral endpoint is expected to be loopback. The guard
// rejects a direct (non-loopback) rented outbound with LLM_FORBIDDEN_ENDPOINT (BR-304).

import { type GpuSessionId } from '@specker/contracts';

interface EphemeralEntry {
  readonly sessionId: GpuSessionId;
  readonly hostname: string;
}

/**
 * In-memory registry of ephemeral (rented GPU session) endpoints. One instance lives in the agent
 * process; the GPU Session Manager owns its lifecycle. Created via `createEphemeralAllowlist()` —
 * no module-level mutable state (AR-2).
 */
export interface EphemeralAllowlist {
  /**
   * Register a rented endpoint URL for an active GPU session. Idempotent per (sessionId, hostname).
   * The hostname is extracted from `endpointUrl`; an unparseable URL is ignored (registry stays
   * unchanged) and reported via the returned flag.
   */
  register(endpointUrl: string, sessionId: GpuSessionId): boolean;
  /** Remove every endpoint owned by `sessionId` (called on transition to `ended`). */
  unregister(sessionId: GpuSessionId): void;
  /** True iff `hostname` (already lowercased + de-bracketed) is currently registered. */
  has(hostname: string): boolean;
  /** Snapshot of currently registered hostnames (lowercased). For diagnostics/tests. */
  list(): readonly string[];
}

function normalizeHostname(raw: string): string {
  // Mirror endpoint-guard normalization: lowercase + strip IPv6 brackets.
  return raw.toLowerCase().replace(/^\[|\]$/g, '');
}

export function createEphemeralAllowlist(): EphemeralAllowlist {
  // sessionId -> entry. Keyed by session so unregister is O(1) per session.
  const bySession = new Map<string, EphemeralEntry>();

  return {
    register(endpointUrl: string, sessionId: GpuSessionId): boolean {
      let hostname: string;
      try {
        hostname = normalizeHostname(new URL(endpointUrl).hostname);
      } catch {
        return false;
      }
      bySession.set(sessionId as unknown as string, { sessionId, hostname });
      return true;
    },

    unregister(sessionId: GpuSessionId): void {
      bySession.delete(sessionId as unknown as string);
    },

    has(hostname: string): boolean {
      const target = normalizeHostname(hostname);
      for (const entry of bySession.values()) {
        if (entry.hostname === target) {
          return true;
        }
      }
      return false;
    },

    list(): readonly string[] {
      return Array.from(bySession.values(), (e) => e.hostname);
    },
  };
}
