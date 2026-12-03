// CONTRACT:
//   createEphemeralAllowlist(): EphemeralAllowlist
//     - register(endpointUrl, gpuSessionId): bool — adds the URL's host while a session is live (BR-301 Wave 2)
//     - unregister(gpuSessionId): void — removes the session's endpoint on transition to `ended`
//     - has(hostname): bool — true while registered, false after unregister
//     - list(): readonly string[] — snapshot of registered hostnames
//   Endpoint lifecycle mirrors domain-model.md § GpuSession (in allowlist while
//   provisioning/active/draining; removed on ended).

import { describe, it, expect } from 'vitest';
import { GpuSessionIdSchema, type GpuSessionId } from '@specker/contracts';
import { createEphemeralAllowlist } from '../src/ephemeral-allowlist.js';

const SESSION_A = GpuSessionIdSchema.parse('11111111-1111-4111-8111-111111111111');
const SESSION_B = GpuSessionIdSchema.parse('22222222-2222-4222-8222-222222222222');

describe('createEphemeralAllowlist', () => {
  // covers BR-301 Wave 2: a registered ephemeral endpoint is recognised while the session lives
  it('registers an endpoint and reports its host as present', () => {
    const reg = createEphemeralAllowlist();
    const okFlag = reg.register('http://127.0.0.1:11440/v1', SESSION_A);
    expect(okFlag).toBe(true);
    expect(reg.has('127.0.0.1')).toBe(true);
  });

  // covers BR-301 Wave 2: an unparseable URL is ignored and not registered
  it('returns false and registers nothing for an unparseable URL', () => {
    const reg = createEphemeralAllowlist();
    const okFlag = reg.register('not a url', SESSION_A);
    expect(okFlag).toBe(false);
    expect(reg.list()).toHaveLength(0);
  });

  // covers domain-model § GpuSession: endpoint removed on transition to `ended`
  it('unregisters the endpoint by session id', () => {
    const reg = createEphemeralAllowlist();
    reg.register('http://127.0.0.1:11440/v1', SESSION_A);
    expect(reg.has('127.0.0.1')).toBe(true);
    reg.unregister(SESSION_A);
    expect(reg.has('127.0.0.1')).toBe(false);
  });

  // covers domain-model § GpuSession: unregister only affects the named session
  it('unregister only removes the named session, leaving others intact', () => {
    const reg = createEphemeralAllowlist();
    reg.register('https://a.rented.example/v1', SESSION_A);
    reg.register('https://b.rented.example/v1', SESSION_B);
    reg.unregister(SESSION_A);
    expect(reg.has('a.rented.example')).toBe(false);
    expect(reg.has('b.rented.example')).toBe(true);
  });

  // covers BR-301 Wave 2: host matching is case-insensitive and IPv6-bracket tolerant
  it('matches hosts case-insensitively and strips IPv6 brackets', () => {
    const reg = createEphemeralAllowlist();
    reg.register('https://Rented.Example.NET/v1', SESSION_A);
    reg.register('http://[::1]:11440/v1', SESSION_B);
    expect(reg.has('rented.example.net')).toBe(true);
    expect(reg.has('RENTED.EXAMPLE.NET')).toBe(true);
    expect(reg.has('::1')).toBe(true);
    expect(reg.has('[::1]')).toBe(true);
  });

  // covers BR-301 Wave 2: re-registering the same session replaces its endpoint
  it('re-registering the same session id replaces its previous endpoint', () => {
    const reg = createEphemeralAllowlist();
    reg.register('http://127.0.0.1:11440/v1', SESSION_A);
    reg.register('http://127.0.0.1:11441/v1', SESSION_A);
    // still loopback host, but only one entry for the session
    expect(reg.list()).toEqual(['127.0.0.1']);
  });

  // covers BR-301 Wave 2: unregistering an unknown session is a no-op (idempotent)
  it('unregistering an unknown session is a no-op', () => {
    const reg = createEphemeralAllowlist();
    reg.register('http://127.0.0.1:11440/v1', SESSION_A);
    const unknown: GpuSessionId = SESSION_B;
    reg.unregister(unknown);
    expect(reg.has('127.0.0.1')).toBe(true);
  });

  // covers BR-301 Wave 2: list reflects all currently-registered hosts
  it('list() returns all registered hostnames', () => {
    const reg = createEphemeralAllowlist();
    reg.register('http://127.0.0.1:11440/v1', SESSION_A);
    reg.register('http://127.0.0.1:11441/v1', SESSION_B);
    expect(reg.list()).toHaveLength(2);
    expect(reg.list()).toContain('127.0.0.1');
  });
});
