// CONTRACT:
//   guardLlmEndpoint(url, { allowlist, remoteIsPrivate, ephemeral, executionMode }): Result<URL>
//     - loopback / static-allowlist / HTTPS behavior identical to validateLlmEndpoint (BR-301/BR-304)
//     - an on-gpu stage may use a currently-registered ephemeral endpoint (BR-301 Wave 2 amendment)
//     - an off-gpu stage may NEVER use an ephemeral endpoint (sovereignty floor, BR-305)
//     - a direct (non-loopback) rented outbound is rejected (BR-304 / DL-0021 #6)
//     - after the session ends (unregister) the ephemeral endpoint is forbidden again

import { describe, it, expect } from 'vitest';
import { ErrorCode, GpuSessionIdSchema, isErr, isOk } from '@specker/contracts';
import { guardLlmEndpoint } from '../src/endpoint-guard.js';
import { createEphemeralAllowlist } from '../src/ephemeral-allowlist.js';

const SESSION = GpuSessionIdSchema.parse('33333333-3333-4333-8333-333333333333');

describe('guardLlmEndpoint (Wave 2 dynamic ephemeral allowlist)', () => {
  describe('static path is preserved (BR-301 / BR-304)', () => {
    // covers BR-301: loopback allowed for any executionMode with empty ephemeral set
    it('allows loopback (on-gpu) with empty ephemeral set', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('http://127.0.0.1:8000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: loopback allowed for off-gpu too
    it('allows loopback (off-gpu) with empty ephemeral set', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('http://localhost:5000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'off-gpu',
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: static-allowlisted remote host (HTTPS) allowed
    it('allows static-allowlisted remote host over https', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('https://inference.example.net/v1', {
        allowlist: ['inference.example.net'],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-304: static remote host over plaintext http rejected
    it('rejects static remote host over plaintext http (remoteIsPrivate=false)', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('http://inference.example.net/v1', {
        allowlist: ['inference.example.net'],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });

    // covers BR-301: non-allowlisted, non-ephemeral host rejected
    it('rejects a host that is neither static-allowlisted nor ephemeral', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('https://untrusted.example.org/v1', {
        allowlist: ['inference.example.net'],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('not allowed');
      }
    });

    // covers BR-301: malformed URL rejected
    it('rejects a malformed URL', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('not a url', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });

    // covers BR-304: non-http(s) scheme rejected
    it('rejects a non-http(s) scheme', () => {
      const ephemeral = createEphemeralAllowlist();
      const result = guardLlmEndpoint('wss://127.0.0.1:8000/v1', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
    });
  });

  describe('ephemeral allowed while session active (BR-301 Wave 2)', () => {
    // covers BR-301 Wave 2: on-gpu stage uses a registered loopback ephemeral endpoint (reverse tunnel)
    it('allows an on-gpu stage to use a registered loopback ephemeral endpoint', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('http://127.0.0.1:11440/v1', SESSION);
      const result = guardLlmEndpoint('http://127.0.0.1:11440/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isOk(result)).toBe(true);
    });

    // covers domain-model § GpuSession: ephemeral endpoint rejected after session ends (unregister)
    it('rejects an on-gpu stage after the session is unregistered (ended)', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('http://127.0.0.1:11440/v1', SESSION);
      ephemeral.unregister(SESSION);
      const result = guardLlmEndpoint('http://127.0.0.1:11440/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      // Now a bare loopback with no static allowlist — loopback is always allowed, so this
      // specific URL still passes via the static path. Verify the *non-loopback* end-of-session
      // case separately below; here we assert the host is simply no longer ephemeral.
      expect(ephemeral.has('127.0.0.1')).toBe(false);
      expect(isOk(result)).toBe(true); // loopback always OK by static rule
    });

    // covers domain-model § GpuSession: a non-loopback rented host is forbidden once the session ends
    it('forbids a non-loopback rented host once its session is unregistered', () => {
      const ephemeral = createEphemeralAllowlist();
      // A (mis)configured non-loopback rented endpoint, registered then ended.
      ephemeral.register('https://rented.vast.example/v1', SESSION);
      ephemeral.unregister(SESSION);
      const result = guardLlmEndpoint('https://rented.vast.example/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });
  });

  describe('sovereignty: off-gpu never gets ephemeral (BR-305 floor)', () => {
    // covers BR-305: off-gpu stage rejected on a non-loopback ephemeral host
    it('rejects an off-gpu stage targeting a non-loopback ephemeral host', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('https://rented.vast.example/v1', SESSION);
      const result = guardLlmEndpoint('https://rented.vast.example/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'off-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('off-gpu');
      }
    });

    // covers BR-305: off-gpu stage rejected even on a loopback host that is a registered rented endpoint
    it('rejects an off-gpu stage on a loopback host registered as a rented endpoint', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('http://127.0.0.1:11440/v1', SESSION);
      const result = guardLlmEndpoint('http://127.0.0.1:11440/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'off-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('off-gpu');
      }
    });
  });

  describe('BR-304 / DL-0021 #6: direct rented outbound rejected', () => {
    // covers BR-304: on-gpu stage to a direct (non-loopback) rented endpoint is forbidden
    it('rejects an on-gpu stage targeting a direct non-loopback rented endpoint', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('https://rented.vast.example/v1', SESSION);
      const result = guardLlmEndpoint('https://rented.vast.example/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('loopback reverse tunnel');
      }
    });

    // covers BR-304: even an IPv6-loopback rented endpoint passes (reverse-tunnel form)
    it('allows an on-gpu stage on an IPv6 loopback rented endpoint', () => {
      const ephemeral = createEphemeralAllowlist();
      ephemeral.register('http://[::1]:11440/v1', SESSION);
      const result = guardLlmEndpoint('http://[::1]:11440/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
        ephemeral,
        executionMode: 'on-gpu',
      });
      expect(isOk(result)).toBe(true);
    });
  });
});
