/**
 * @spec Cap 3.1.4 (functional-decomposition) — web tools
 * @verifies web_fetch (http(s) only, SSRF guard on private hosts, truncation, timeout) and
 *           web_search (SearXNG JSON → results). Network is faked via an injected fetch.
 */
import { describe, it, expect, vi } from 'vitest';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { createWebFetchTool, createWebSearchTool, createCiteCheckTool } from '../src/tools/web.js';

const resp = (body: string, init: { status?: number; contentType?: string } = {}): Response =>
  new Response(body, { status: init.status ?? 200, headers: { 'content-type': init.contentType ?? 'text/plain' } });

describe('tools :: web_fetch', () => {
  it('fetches an http(s) URL and returns text', async () => {
    const t = createWebFetchTool({ fetchImpl: vi.fn(async () => resp('hello world')) });
    const r = await t.exec({ url: 'https://example.com' }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.data.text).toBe('hello world');
  });

  it('truncates to maxChars', async () => {
    const t = createWebFetchTool({ fetchImpl: vi.fn(async () => resp('x'.repeat(100))) });
    const r = await t.exec({ url: 'https://example.com', maxChars: 10 }, {});
    if (isOk(r)) expect(r.data.text).toContain('[truncated 90 chars]');
  });

  it('refuses a private/loopback host → TOOL_DENIED (SSRF guard)', async () => {
    const spy = vi.fn(async () => resp('secret'));
    const t = createWebFetchTool({ fetchImpl: spy });
    const r = await t.exec({ url: 'http://127.0.0.1:5432' }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
    expect(spy).not.toHaveBeenCalled();
  });

  it('allows a private host when allowPrivate=true', async () => {
    const t = createWebFetchTool({ allowPrivate: true, fetchImpl: vi.fn(async () => resp('ok')) });
    expect(isOk(await t.exec({ url: 'http://localhost/x' }, {}))).toBe(true);
  });

  it('rejects a non-http scheme → INVALID_INPUT', async () => {
    const t = createWebFetchTool({ fetchImpl: vi.fn(async () => resp('')) });
    const r = await t.exec({ url: 'ftp://example.com/x' }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
});

describe('tools :: web_search', () => {
  it('maps SearXNG json results', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://u', content: 'snip' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const t = createWebSearchTool({ searxngUrl: 'http://search.example.net', fetchImpl });
    const r = await t.exec({ query: 'specker', limit: 3 }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.results).toHaveLength(1);
      expect(r.data.results[0]).toEqual({ title: 'T', url: 'https://u', snippet: 'snip' });
    }
    expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining('format=json'), expect.anything());
  });
});

describe('tools :: cite_check (deterministic attribution — ADR-0013 follow-up)', () => {
  it('reports a supported claim (term present) → coverage 1', async () => {
    const t = createCiteCheckTool({
      fetchImpl: vi.fn(async () => resp('The Sample Registry (SR) records business registrations.')),
    });
    const r = await t.exec({ url: 'https://registry.example.org', claims: ['SR', 'business registrations'] }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.reachable).toBe(true);
      expect(r.data.coverage).toBe(1);
      expect(r.data.found).toEqual(['SR', 'business registrations']);
    }
  });

  it('flags a post-rationalized citation (terms absent) → coverage 0, listed in missing', async () => {
    const t = createCiteCheckTool({
      fetchImpl: vi.fn(async () => resp('How to issue a qualified electronic signature.')),
    });
    const r = await t.exec({ url: 'https://signing.example.org/articles/signatures', claims: ['building permits', 'cadastral number'] }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.coverage).toBe(0);
      expect(r.data.missing).toEqual(['building permits', 'cadastral number']);
    }
  });

  it('matches a multi-word claim when all its words appear (any order)', async () => {
    const t = createCiteCheckTool({ fetchImpl: vi.fn(async () => resp('ascending price auction with bids that increase')) });
    const r = await t.exec({ url: 'https://x.test', claims: ['auction ascending price'] }, {});
    if (isOk(r)) expect(r.data.found).toEqual(['auction ascending price']);
  });

  it('treats a non-2xx response as unreachable → coverage 0', async () => {
    const t = createCiteCheckTool({ fetchImpl: vi.fn(async () => resp('not found', { status: 404 })) });
    const r = await t.exec({ url: 'https://x.test/missing', claims: ['anything'] }, {});
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.reachable).toBe(false);
      expect(r.data.httpStatus).toBe(404);
      expect(r.data.coverage).toBe(0);
    }
  });

  it('keeps the SSRF guard (private host → TOOL_DENIED)', async () => {
    const spy = vi.fn(async () => resp('x'));
    const r = await createCiteCheckTool({ fetchImpl: spy }).exec({ url: 'http://127.0.0.1', claims: ['x'] }, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.TOOL_DENIED);
    expect(spy).not.toHaveBeenCalled();
  });
});
