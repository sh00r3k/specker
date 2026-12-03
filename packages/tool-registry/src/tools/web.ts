import { z } from 'zod';
import { ok, err, ErrorCode } from '@specker/contracts';
import type { ToolDefinition } from '../registry.js';

/** Block obvious internal targets (basic SSRF guard). Not DNS-rebinding-proof; see WEB_FETCH allow flag. */
function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

export interface WebFetchOpts {
  timeoutMs?: number;
  /** Allow fetching loopback/private hosts (default false — SSRF guard on). */
  allowPrivate?: boolean;
  /** Injectable fetch for tests (defaults to global fetch). */
  fetchImpl?: typeof fetch;
}

/** web_fetch — GET a URL and return its (truncated) text. http/https only; private hosts blocked. */
export function createWebFetchTool(opts: WebFetchOpts = {}): ToolDefinition<
  { url: string; maxChars?: number },
  { status: number; contentType: string; text: string }
> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    id: 'web_fetch',
    description: 'Fetch a public http(s) URL and return its text content (truncated). No private/loopback hosts.',
    inputSchema: z.object({ url: z.string().url(), maxChars: z.number().int().min(1).max(200000).optional() }),
    outputSchema: z.object({ status: z.number(), contentType: z.string(), text: z.string() }),
    requiresWorkspace: false,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs,
    async exec(input) {
      let parsed: URL;
      try {
        parsed = new URL(input.url);
      } catch {
        return err(ErrorCode.INVALID_INPUT, `invalid URL: ${input.url}`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return err(ErrorCode.INVALID_INPUT, `unsupported scheme ${parsed.protocol} — use http(s)`);
      }
      if (!opts.allowPrivate && isPrivateHost(parsed.hostname)) {
        return err(ErrorCode.TOOL_DENIED, `refusing to fetch a private/loopback host: ${parsed.hostname}`);
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await doFetch(input.url, { signal: ac.signal, redirect: 'follow' });
        const body = await res.text();
        const max = input.maxChars ?? 20000;
        return ok({
          status: res.status,
          contentType: res.headers.get('content-type') ?? '',
          text: body.length > max ? `${body.slice(0, max)}\n…[truncated ${body.length - max} chars]` : body,
        });
      } catch (e) {
        const aborted = e instanceof Error && e.name === 'AbortError';
        return aborted
          ? err(ErrorCode.TIMEOUT, `web_fetch timed out after ${timeoutMs}ms`)
          : err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `web_fetch failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Normalize text for deterministic term matching: lowercase, collapse whitespace, drop most punctuation. */
function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * cite_check — DETERMINISTIC citation/attribution check (ReasonGraph-style "deterministic chunk check
 * before the LLM"). Fetches a URL and reports which of the given claim terms actually appear in the page
 * text. The critic uses `coverage` as ground truth instead of judging support by vibe (which let a
 * confident-wrong / post-rationalized citation through). NOT an LLM call — pure string matching.
 *
 * A claim term counts as found if its normalized form is a substring of the normalized page text, OR
 * (for multi-word terms) every word of it appears in the page. Unreachable/non-2xx → reachable:false,
 * coverage:0 (a defect the critic must act on).
 */
export function createCiteCheckTool(opts: WebFetchOpts = {}): ToolDefinition<
  { url: string; claims: string[]; maxChars?: number },
  { reachable: boolean; httpStatus: number; found: string[]; missing: string[]; coverage: number }
> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    id: 'cite_check',
    description:
      'Deterministically verify a citation: fetch the URL and report which of the given claim terms ' +
      'actually appear in the page (coverage). Use this — not your own judgement — to decide whether a ' +
      'Source genuinely supports a claim. Returns { reachable, httpStatus, found, missing, coverage }.',
    inputSchema: z.object({
      url: z.string().url(),
      claims: z.array(z.string().min(1)).min(1).max(20),
      maxChars: z.number().int().min(1).max(200000).optional(),
    }),
    outputSchema: z.object({
      reachable: z.boolean(),
      httpStatus: z.number(),
      found: z.array(z.string()),
      missing: z.array(z.string()),
      coverage: z.number(),
    }),
    requiresWorkspace: false,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs,
    async exec(input) {
      let parsed: URL;
      try {
        parsed = new URL(input.url);
      } catch {
        return err(ErrorCode.INVALID_INPUT, `invalid URL: ${input.url}`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return err(ErrorCode.INVALID_INPUT, `unsupported scheme ${parsed.protocol} — use http(s)`);
      }
      if (!opts.allowPrivate && isPrivateHost(parsed.hostname)) {
        return err(ErrorCode.TOOL_DENIED, `refusing to fetch a private/loopback host: ${parsed.hostname}`);
      }
      const unreachable = (httpStatus: number) =>
        ok({ reachable: false, httpStatus, found: [], missing: input.claims, coverage: 0 });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await doFetch(input.url, { signal: ac.signal, redirect: 'follow' });
        if (res.status < 200 || res.status >= 300) return unreachable(res.status);
        const body = await res.text();
        const max = input.maxChars ?? 50000;
        const hay = normalizeForMatch(body.slice(0, max));
        const found: string[] = [];
        const missing: string[] = [];
        for (const claim of input.claims) {
          const needle = normalizeForMatch(claim);
          const words = needle.split(' ').filter((w) => w.length > 0);
          const hit = needle.length > 0 && (hay.includes(needle) || (words.length > 1 && words.every((w) => hay.includes(w))));
          (hit ? found : missing).push(claim);
        }
        const coverage = input.claims.length > 0 ? found.length / input.claims.length : 0;
        return ok({ reachable: true, httpStatus: res.status, found, missing, coverage });
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return unreachable(0);
        return unreachable(0);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchOpts {
  /** SearXNG base URL (JSON API). When unset, web_search is not registered. */
  searxngUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** web_search — query a self-hosted SearXNG instance, return top results. Local-first (no SaaS). */
export function createWebSearchTool(opts: WebSearchOpts): ToolDefinition<
  { query: string; limit?: number },
  { results: WebSearchResult[] }
> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const doFetch = opts.fetchImpl ?? fetch;
  const base = opts.searxngUrl.replace(/\/+$/, '');
  return {
    id: 'web_search',
    description: 'Search the web via a self-hosted SearXNG and return the top results (title, url, snippet).',
    inputSchema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(20).optional() }),
    outputSchema: z.object({ results: z.array(z.any()) }),
    requiresWorkspace: false,
    sandboxLevel: 'none',
    sideEffecting: false,
    timeoutMs,
    async exec(input) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const url = `${base}/search?q=${encodeURIComponent(input.query)}&format=json`;
        const res = await doFetch(url, { signal: ac.signal });
        if (!res.ok) return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `web_search HTTP ${res.status}`);
        const data = (await res.json()) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> };
        const limit = input.limit ?? 5;
        const results: WebSearchResult[] = (Array.isArray(data.results) ? data.results : []).slice(0, limit).map((r) => ({
          title: typeof r.title === 'string' ? r.title : '',
          url: typeof r.url === 'string' ? r.url : '',
          snippet: typeof r.content === 'string' ? r.content : '',
        }));
        return ok({ results });
      } catch (e) {
        const aborted = e instanceof Error && e.name === 'AbortError';
        return aborted
          ? err(ErrorCode.TIMEOUT, `web_search timed out after ${timeoutMs}ms`)
          : err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `web_search failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
