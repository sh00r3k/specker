/**
 * @spec BR-301 BR-304 (docs/business-rules.md)
 * @spec SR-4 (docs/constitution.md)
 * @verifies assertLlmEndpoint — the startup guard that makes the local-only mandate enforceable:
 *           loopback always passes; a remote host must be allowlisted and https (unless private).
 */
import { describe, it, expect } from 'vitest';
import { assertLlmEndpoint } from '../src/llm-config.js';

describe('runtime :: assertLlmEndpoint', () => {
  it('accepts a loopback endpoint (our prod SSH tunnel — DL-0012)', () => {
    const r = assertLlmEndpoint({ LLM_BASE_URL: 'http://127.0.0.1:11435' });
    expect(r.ok).toBe(true);
  });

  it('accepts localhost and ::1 too', () => {
    expect(assertLlmEndpoint({ LLM_BASE_URL: 'http://localhost:8000' }).ok).toBe(true);
    expect(assertLlmEndpoint({ LLM_BASE_URL: 'http://[::1]:8000' }).ok).toBe(true);
  });

  it('rejects a missing LLM_BASE_URL', () => {
    const r = assertLlmEndpoint({});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('LLM_BASE_URL');
  });

  it('BR-301: rejects a non-loopback host that is not allowlisted', () => {
    const r = assertLlmEndpoint({ LLM_BASE_URL: 'https://203.0.113.8/v1' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('llm_forbidden_endpoint');
  });

  it('BR-304: rejects plaintext http to an allowlisted remote (no private flag)', () => {
    const r = assertLlmEndpoint({
      LLM_BASE_URL: 'http://203.0.113.8/v1',
      LLM_ALLOWED_REMOTE_HOSTS: '203.0.113.8',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('https');
  });

  it('BR-304: accepts https to an allowlisted remote', () => {
    const r = assertLlmEndpoint({
      LLM_BASE_URL: 'https://203.0.113.8/v1',
      LLM_ALLOWED_REMOTE_HOSTS: ' 203.0.113.4 , 203.0.113.8 ', // tolerant of spaces
    });
    expect(r.ok).toBe(true);
  });

  it('BR-304: allows plaintext http to an allowlisted remote when marked private (VPN/LAN)', () => {
    const r = assertLlmEndpoint({
      LLM_BASE_URL: 'http://203.0.113.5:8000',
      LLM_ALLOWED_REMOTE_HOSTS: '203.0.113.5',
      LLM_REMOTE_IS_PRIVATE: 'true',
    });
    expect(r.ok).toBe(true);
  });
});
