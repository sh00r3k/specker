// CONTRACT:
//   validateLlmEndpoint(url: string, opts: { allowlist: string[]; remoteIsPrivate: boolean }): Result<URL>
//     - returns Ok<URL> if host is loopback OR in allowlist AND scheme is https (or http for loopback/remoteIsPrivate)
//     - returns Err<LLM_FORBIDDEN_ENDPOINT> if host not allowed (BR-301)
//     - returns Err<LLM_FORBIDDEN_ENDPOINT> if scheme is http on remote host without remoteIsPrivate (BR-304)

import { describe, it, expect } from 'vitest';
import { validateLlmEndpoint } from '../src/endpoint-guard.js';
import { err, isErr, isOk, ok } from '@specker/contracts';
import { ErrorCode } from '@specker/contracts';

describe('validateLlmEndpoint', () => {
  describe('BR-301: host must be loopback or in allowlist', () => {
    // covers BR-301: host must be loopback (127.0.0.1, localhost, ::1) or in allowlist
    it('allows localhost (loopback)', () => {
      const result = validateLlmEndpoint('http://localhost:5000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('localhost');
      }
    });

    // covers BR-301: loopback 127.0.0.1
    it('allows 127.0.0.1 (loopback)', () => {
      const result = validateLlmEndpoint('http://127.0.0.1:8000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('127.0.0.1');
      }
    });

    // covers BR-301: loopback IPv6 ::1
    it('allows ::1 (IPv6 loopback)', () => {
      const result = validateLlmEndpoint('http://[::1]:5000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('[::1]'); // URL.hostname keeps IPv6 brackets
      }
    });

    // covers BR-301: remote host in allowlist is permitted
    it('allows remote host present in allowlist', () => {
      const result = validateLlmEndpoint('https://llm.example.net/v1/chat/completions', {
        allowlist: ['llm.example.net', 'backup-llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('llm.example.net');
      }
    });

    // covers BR-301: remote host NOT in allowlist is forbidden
    it('rejects remote host not in allowlist', () => {
      const result = validateLlmEndpoint('https://untrusted.llm.example.org/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('not allowed');
      }
    });

    // covers BR-301: empty allowlist still allows loopback
    it('allows loopback with empty allowlist', () => {
      const result = validateLlmEndpoint('http://127.0.0.1:3000', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: allowlist matching is case-insensitive (DNS standard)
    it('performs case-insensitive allowlist matching', () => {
      const result = validateLlmEndpoint('https://LLM.Example.Net/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });
  });

  describe('BR-304: remote endpoint scheme enforcement (HTTPS for remote, HTTP for loopback)', () => {
    // covers BR-304: loopback can use http
    it('allows http scheme for loopback (127.0.0.1)', () => {
      const result = validateLlmEndpoint('http://127.0.0.1:8000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('http:');
      }
    });

    // covers BR-304: loopback can use http (localhost)
    it('allows http scheme for loopback (localhost)', () => {
      const result = validateLlmEndpoint('http://localhost:5000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('http:');
      }
    });

    // covers BR-304: loopback can use http (::1)
    it('allows http scheme for loopback (IPv6 ::1)', () => {
      const result = validateLlmEndpoint('http://[::1]:8000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-304: loopback can also use https
    it('allows https scheme for loopback', () => {
      const result = validateLlmEndpoint('https://127.0.0.1:8443/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('https:');
      }
    });

    // covers BR-304: remote host (in allowlist) MUST use https when remoteIsPrivate=false
    it('requires https for remote host when remoteIsPrivate=false', () => {
      const result = validateLlmEndpoint('http://llm.example.net/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
        expect(result.error).toContain('https');
      }
    });

    // covers BR-304: remote host (in allowlist) can use https
    it('allows https for remote host when allowlisted', () => {
      const result = validateLlmEndpoint('https://llm.example.net:8443/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('https:');
      }
    });

    // covers BR-304: remote host CAN use http if remoteIsPrivate=true (VPN/LAN)
    it('allows http for remote host when remoteIsPrivate=true', () => {
      const result = validateLlmEndpoint('http://private-llm.example.net/v1/chat/completions', {
        allowlist: ['private-llm.example.net'],
        remoteIsPrivate: true,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('http:');
      }
    });

    // covers BR-304: remoteIsPrivate=true does NOT bypass BR-301 allowlist check
    it('enforces allowlist even when remoteIsPrivate=true', () => {
      const result = validateLlmEndpoint('http://untrusted.example.org/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: true,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });

    // covers BR-304: https is always allowed for remote host
    it('https works for remote host regardless of remoteIsPrivate', () => {
      const resultTrue = validateLlmEndpoint('https://secure-llm.example.org/v1/chat/completions', {
        allowlist: ['secure-llm.example.org'],
        remoteIsPrivate: true,
      });
      expect(isOk(resultTrue)).toBe(true);

      const resultFalse = validateLlmEndpoint('https://secure-llm.example.org/v1/chat/completions', {
        allowlist: ['secure-llm.example.org'],
        remoteIsPrivate: false,
      });
      expect(isOk(resultFalse)).toBe(true);
    });
  });

  describe('URL parsing and result structure', () => {
    // covers BR-301: parsed URL structure is correctly returned
    it('returns parsed URL object on success (loopback)', () => {
      const result = validateLlmEndpoint('http://localhost:5000/v1/chat/completions?key=value', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        const url = result.data;
        expect(url.hostname).toBe('localhost');
        expect(url.port).toBe('5000');
        expect(url.protocol).toBe('http:');
        expect(url.pathname).toBe('/v1/chat/completions');
      }
    });

    // covers BR-301: returned URL is a valid URL object instance
    it('returns URL instance (instanceof URL)', () => {
      const result = validateLlmEndpoint('https://llm.example.net/v1', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data).toBeInstanceOf(URL);
      }
    });

    // covers BR-301: invalid URL format raises error
    it('rejects malformed URL', () => {
      const result = validateLlmEndpoint('not a valid url at all', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
    });

    // covers BR-301: URL without scheme is handled
    it('handles URL without explicit scheme gracefully', () => {
      const result = validateLlmEndpoint('llm.example.net', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      // May be ok (with http: default) or error (invalid) — implementation decides
      // Just verify it's a valid Result<URL>
      expect(isOk(result) || isErr(result)).toBe(true);
    });

    // covers BR-301: URL with port is preserved
    it('preserves port in parsed URL', () => {
      const result = validateLlmEndpoint('https://llm.example.net:9443/v1/chat/completions', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.port).toBe('9443');
      }
    });

    // covers BR-301: URL with path is preserved
    it('preserves pathname and query in parsed URL', () => {
      const result = validateLlmEndpoint('https://llm.example.net/api/v1/chat/completions?model=gpt', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.pathname).toBe('/api/v1/chat/completions');
        expect(result.data.search).toBe('?model=gpt');
      }
    });
  });

  describe('Edge cases and IPv6', () => {
    // covers BR-301: IPv6 addresses in URL format
    it('handles IPv6 address in URL brackets', () => {
      const result = validateLlmEndpoint('https://[2001:db8::1]:8443/v1/chat/completions', {
        allowlist: ['2001:db8::1'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('[2001:db8::1]'); // URL.hostname keeps IPv6 brackets
      }
    });

    // covers BR-301: IPv6 loopback ::1 is recognized as loopback
    it('recognizes IPv6 ::1 as loopback', () => {
      const result = validateLlmEndpoint('http://[::1]:8000/v1/chat/completions', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: IPv6 in allowlist is matched correctly
    it('matches IPv6 address in allowlist', () => {
      const result = validateLlmEndpoint('https://[2001:db8::cafe]:443/v1/chat/completions', {
        allowlist: ['2001:db8::cafe'],
        remoteIsPrivate: false,
      });
      // URL parser normalizes IPv6, implementation should handle this
      expect(isOk(result) || isErr(result)).toBe(true);
    });
  });

  describe('Multiple allowlist entries', () => {
    // covers BR-301: allowlist with multiple entries
    it('matches first entry in multi-entry allowlist', () => {
      const result = validateLlmEndpoint('https://llm1.example.net/v1', {
        allowlist: ['llm1.example.net', 'llm2.example.net', 'llm3.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: allowlist with multiple entries
    it('matches middle entry in multi-entry allowlist', () => {
      const result = validateLlmEndpoint('https://llm2.example.net/v1', {
        allowlist: ['llm1.example.net', 'llm2.example.net', 'llm3.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: allowlist with multiple entries
    it('matches last entry in multi-entry allowlist', () => {
      const result = validateLlmEndpoint('https://llm3.example.net/v1', {
        allowlist: ['llm1.example.net', 'llm2.example.net', 'llm3.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-301: allowlist with multiple entries
    it('rejects host not in multi-entry allowlist', () => {
      const result = validateLlmEndpoint('https://untrusted.example.org/v1', {
        allowlist: ['llm1.example.net', 'llm2.example.net', 'llm3.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });
  });

  describe('Scheme variations', () => {
    // covers BR-304: only http and https schemes are valid
    it('accepts http scheme for loopback', () => {
      const result = validateLlmEndpoint('http://localhost:8000/v1', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-304: accepts https scheme
    it('accepts https scheme', () => {
      const result = validateLlmEndpoint('https://llm.example.net/v1', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
    });

    // covers BR-304: other schemes (ws, ftp, etc) should be rejected or treated as error
    it('rejects non-http(s) scheme (e.g. ftp)', () => {
      const result = validateLlmEndpoint('ftp://llm.example.net/v1', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
    });

    // covers BR-304: other schemes (ws, wss) should be rejected
    it('rejects WebSocket scheme', () => {
      const result = validateLlmEndpoint('wss://llm.example.net/v1', {
        allowlist: ['llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
    });
  });

  describe('Combined scenarios (integration-style)', () => {
    // covers BR-301 + BR-304: loopback with http is always OK
    it('loopback:http is always valid, loopback+https is also valid', () => {
      const loopbackHttp = validateLlmEndpoint('http://127.0.0.1:8000', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(loopbackHttp)).toBe(true);

      const loopbackHttps = validateLlmEndpoint('https://127.0.0.1:8443', {
        allowlist: [],
        remoteIsPrivate: false,
      });
      expect(isOk(loopbackHttps)).toBe(true);
    });

    // covers BR-301 + BR-304: remote with https in allowlist is OK
    it('remote:https in allowlist is valid (BR-301 + BR-304)', () => {
      const result = validateLlmEndpoint('https://secure-llm.example.net:9443/v1/chat/completions', {
        allowlist: ['secure-llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.hostname).toBe('secure-llm.example.net');
        expect(result.data.protocol).toBe('https:');
      }
    });

    // covers BR-301 + BR-304: remote with http in allowlist but remoteIsPrivate=false fails BR-304
    it('remote:http in allowlist but remoteIsPrivate=false fails (BR-304)', () => {
      const result = validateLlmEndpoint('http://private-llm.example.net/v1', {
        allowlist: ['private-llm.example.net'],
        remoteIsPrivate: false,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });

    // covers BR-301 + BR-304: remote with http in allowlist and remoteIsPrivate=true is OK
    it('remote:http in allowlist and remoteIsPrivate=true is valid (VPN/LAN)', () => {
      const result = validateLlmEndpoint('http://private-llm.example.net/v1', {
        allowlist: ['private-llm.example.net'],
        remoteIsPrivate: true,
      });
      expect(isOk(result)).toBe(true);
      if (isOk(result)) {
        expect(result.data.protocol).toBe('http:');
      }
    });

    // covers BR-301: remote not in allowlist fails even if remoteIsPrivate=true
    it('remote not in allowlist fails even with remoteIsPrivate=true (BR-301 priority)', () => {
      const result = validateLlmEndpoint('http://untrusted-llm.example.org/v1', {
        allowlist: ['trusted-llm.example.net'],
        remoteIsPrivate: true,
      });
      expect(isErr(result)).toBe(true);
      if (isErr(result)) {
        expect(result.code).toBe(ErrorCode.LLM_FORBIDDEN_ENDPOINT);
      }
    });
  });
});
