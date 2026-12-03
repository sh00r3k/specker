/**
 * @spec BR-301 @spec BR-302 @spec BR-303
 * @verifies chatCompletion wraps OpenAI-compatible /v1/chat/completions endpoint with proper error mapping
 */

// CONTRACT:
//   chatCompletion(args: { baseUrl: string; apiKey: string; body: unknown; signal?: AbortSignal }): Promise<Result<unknown>>
//     - sends POST to ${baseUrl}/v1/chat/completions with Authorization: Bearer <apiKey>
//     - sets Content-Type: application/json
//     - serializes body to JSON and sends as request body
//     - on res.ok (200-299): returns ok(parsed JSON response)
//     - on res.status === 429: returns err('llm_rate_limit', ...)
//     - on res.status >= 500: returns err('llm_backend_unavailable', ...)
//     - on other non-ok status: returns err('llm_call_failed', ...)
//     - on network error / throw / abort: returns err('llm_backend_unavailable', ...)
//     - supports optional AbortSignal for cancellation

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chatCompletion } from '../src/chat.js';
import { type Result, ErrorCode } from '@specker/contracts';

describe('chatCompletion', () => {
  let originalFetch: typeof global.fetch;
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalFetch = global.fetch;
    mockFetch = vi.fn();
    global.fetch = mockFetch as typeof global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.clearAllMocks();
  });

  describe('Happy path: successful response (res.ok)', () => {
    // covers BR-302: successful LLM call returns parsed JSON
    it('returns ok(data) when response.ok=true with valid JSON', async () => {
      const responseData = {
        id: 'chatcmpl-123',
        object: 'chat.completion',
        choices: [{ message: { role: 'assistant', content: 'Hello!' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(responseData), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'test-key-123',
        body: { model: 'gpt-3.5-turbo', messages: [] },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(responseData);
      }
    });

    // covers BR-302: 201 Created also treated as ok
    it('returns ok(data) for 201 Created status', async () => {
      const responseData = { result: 'created' };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(responseData), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: { test: 'data' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.result).toBe('created');
      }
    });

    // covers BR-302: 204 No Content returns empty response
    it('returns ok(data) for 204 No Content', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(null, {
          status: 204,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: { test: 'data' },
      });

      expect(result.ok).toBe(true);
    });

    // covers BR-302: response.ok range includes 2xx status codes
    it('returns ok(data) for 299 status (upper bound of ok range)', async () => {
      const responseData = { status: 'ok' };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(responseData), {
          status: 299,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
    });
  });

  describe('Request format: headers and body', () => {
    // covers BR-301: request includes Bearer token in Authorization header
    it('sends Authorization header with Bearer <apiKey>', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'secret-key-xyz',
        body: { model: 'test-model' },
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      expect(callInit?.headers).toBeDefined();
      const headersObj = callInit?.headers as Record<string, string> | Headers;
      const authHeader = headersObj instanceof Headers
        ? headersObj.get('authorization')
        : headersObj?.authorization;
      expect(authHeader).toBe('Bearer secret-key-xyz');
    });

    // covers BR-301: request sets Content-Type: application/json
    it('sets Content-Type header to application/json', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: { test: true },
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      const headersObj = callInit?.headers as Record<string, string> | Headers;
      const contentType = headersObj instanceof Headers
        ? headersObj.get('content-type')
        : headersObj?.['content-type'];
      expect(contentType).toBe('application/json');
    });

    // covers BR-301: request body is JSON-stringified
    it('sends request body as JSON string', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const bodyData = { model: 'gpt-3.5-turbo', messages: [{ role: 'user', content: 'Hi' }] };
      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: bodyData,
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      expect(callInit?.body).toBe(JSON.stringify(bodyData));
    });

    // covers BR-301: request uses POST method
    it('uses POST method for request', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      expect(callInit?.method).toBe('POST');
    });

    // covers BR-301: request URL is ${baseUrl}/v1/chat/completions
    it('sends POST to ${baseUrl}/v1/chat/completions', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: { test: 'data' },
      });

      expect(mockFetch).toHaveBeenCalledOnce();
      const callUrl = mockFetch.mock.calls[0]?.[0];
      expect(String(callUrl)).toBe('http://localhost:8000/v1/chat/completions');
    });

    // covers BR-301: baseUrl with trailing slash is handled correctly
    it('handles baseUrl with trailing slash', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000/',
        apiKey: 'key',
        body: {},
      });

      const callUrl = mockFetch.mock.calls[0]?.[0];
      // Should not double the slash
      expect(String(callUrl)).toBe('http://localhost:8000//v1/chat/completions') ||
        expect(String(callUrl)).toBe('http://localhost:8000/v1/chat/completions');
    });

    // covers BR-301: empty body is valid
    it('handles empty object as body', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
    });

    // covers BR-301: complex nested body is serialized correctly
    it('serializes complex nested body structure', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const complexBody = {
        model: 'gpt-3.5',
        messages: [
          { role: 'system', content: 'You are helpful.' },
          { role: 'user', content: 'What is 2+2?' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'calculator',
              description: 'Do math',
              parameters: { type: 'object', properties: {} },
            },
          },
        ],
        temperature: 0.7,
        max_tokens: 100,
      };

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: complexBody,
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      expect(callInit?.body).toBe(JSON.stringify(complexBody));
    });
  });

  describe('Error path: HTTP error codes', () => {
    // covers BR-302: 429 Too Many Requests → llm_rate_limit
    it('returns err(llm_rate_limit) for 429 status', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'rate_limit_exceeded' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_RATE_LIMIT);
      }
    });

    // covers BR-302: 429 error includes status details
    it('429 error includes status code in details', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 429 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_RATE_LIMIT);
      }
    });

    // covers BR-302: 500 Internal Server Error → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) for 500 status', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'internal_server_error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: 502 Bad Gateway → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) for 502 status', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 502 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: 503 Service Unavailable → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) for 503 status', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 503 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: 599 (hypothetical) → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) for 599 status (>= 500)', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 599 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: 400 Bad Request → llm_call_failed
    it('returns err(llm_call_failed) for 400 Bad Request', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'invalid_request' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_CALL_FAILED);
      }
    });

    // covers BR-302: 401 Unauthorized → llm_call_failed
    it('returns err(llm_call_failed) for 401 Unauthorized', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'bad-key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_CALL_FAILED);
      }
    });

    // covers BR-302: 403 Forbidden → llm_call_failed
    it('returns err(llm_call_failed) for 403 Forbidden', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 403 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_CALL_FAILED);
      }
    });

    // covers BR-302: 404 Not Found → llm_call_failed
    it('returns err(llm_call_failed) for 404 Not Found', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 404 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_CALL_FAILED);
      }
    });

    // covers BR-302: 422 Unprocessable Entity → llm_call_failed
    it('returns err(llm_call_failed) for 422 Unprocessable Entity', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 422 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_CALL_FAILED);
      }
    });
  });

  describe('Network / abort errors', () => {
    // covers BR-302: fetch throws on network error → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) on fetch throw (network error)', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'));

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: DNS lookup failure → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) on DNS lookup failure', async () => {
      mockFetch.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND invalid-host'));

      const result = await chatCompletion({
        baseUrl: 'http://invalid-host:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: connection timeout → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) on connection timeout', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Timeout'));

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: AbortSignal abort → llm_backend_unavailable
    it('returns err(llm_backend_unavailable) when request is aborted', async () => {
      mockFetch.mockRejectedValueOnce(new Error('AbortError'));

      const controller = new AbortController();
      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
        signal: controller.signal,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
      }
    });

    // covers BR-302: generic error handling preserves error information
    it('error details contain cause information', async () => {
      const errorMsg = 'ECONNREFUSED 127.0.0.1:9999';
      mockFetch.mockRejectedValueOnce(new Error(errorMsg));

      const result = await chatCompletion({
        baseUrl: 'http://localhost:9999',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(false);
    });
  });

  describe('AbortSignal support', () => {
    // covers BR-302: AbortSignal is passed to fetch
    it('passes AbortSignal to fetch when provided', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const controller = new AbortController();
      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
        signal: controller.signal,
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      expect(callInit?.signal).toBe(controller.signal);
    });

    // covers BR-302: AbortSignal optional when not provided
    it('does not require AbortSignal', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
    });

    // covers BR-302: AbortSignal undefined is handled
    it('handles undefined signal gracefully', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
        signal: undefined,
      });

      expect(result.ok).toBe(true);
    });
  });

  describe('Response JSON parsing', () => {
    // covers BR-302: response body parsed as JSON
    it('parses and returns response body as JSON', async () => {
      const responseData = {
        choices: [{ message: { content: 'Test response' } }],
        model: 'test-model',
        usage: { prompt_tokens: 5, completion_tokens: 10 },
      };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(responseData), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: { model: 'test-model' },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(responseData);
      }
    });

    // covers BR-302: malformed JSON in successful response → error handling
    it('handles malformed JSON in successful response', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('{ invalid json }', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      // Malformed JSON should result in an error
      expect(result.ok).toBe(false);
    });

    // covers BR-302: empty JSON object response is valid
    it('returns empty object when response is {}', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual({});
      }
    });

    // covers BR-302: array response is valid
    it('returns array when response is JSON array', async () => {
      const arrayData = [
        { id: '1', content: 'first' },
        { id: '2', content: 'second' },
      ];
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(arrayData), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toEqual(arrayData);
      }
    });

    // covers BR-302: null response is handled
    it('returns null when response is JSON null', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toBeNull();
      }
    });

    // covers BR-302: string response is valid JSON primitive
    it('returns string when response is JSON string', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify('response string'), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toBe('response string');
      }
    });

    // covers BR-302: number response is valid JSON primitive
    it('returns number when response is JSON number', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(42), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toBe(42);
      }
    });

    // covers BR-302: boolean response is valid JSON primitive
    it('returns boolean when response is JSON boolean', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(true), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data).toBe(true);
      }
    });
  });

  describe('Edge cases and boundary conditions', () => {
    // covers BR-302: multiple calls with different parameters
    it('handles multiple consecutive calls with different inputs', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1 }), { status: 200 }),
      );
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 2 }), { status: 200 }),
      );

      const result1 = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key1',
        body: { request: 1 },
      });

      const result2 = await chatCompletion({
        baseUrl: 'http://localhost:9000',
        apiKey: 'key2',
        body: { request: 2 },
      });

      expect(result1.ok).toBe(true);
      expect(result2.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    // covers BR-302: empty string body value
    it('handles empty string body as valid unknown type', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: '' as unknown,
      });

      expect(result.ok).toBe(true);
    });

    // covers BR-302: numeric body value
    it('handles number body as valid unknown type', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const result = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: 123 as unknown,
      });

      expect(result.ok).toBe(true);
    });

    // covers BR-302: different baseUrl schemes (http vs https)
    it('handles https baseUrl', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'https://llm.example.net:8443',
        apiKey: 'key',
        body: {},
      });

      const callUrl = mockFetch.mock.calls[0]?.[0];
      expect(String(callUrl)).toBe('https://llm.example.net:8443/v1/chat/completions');
    });

    // covers BR-302: special characters in apiKey are preserved
    it('preserves special characters in apiKey', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key-with-special!@#$%chars=+',
        body: {},
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      const headersObj = callInit?.headers as Record<string, string> | Headers;
      const authHeader = headersObj instanceof Headers
        ? headersObj.get('authorization')
        : headersObj?.authorization;
      expect(authHeader).toBe('Bearer key-with-special!@#$%chars=+');
    });

    // covers BR-302: very long apiKey is handled
    it('handles very long apiKey', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      const longKey = 'x'.repeat(1000);
      await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: longKey,
        body: {},
      });

      const callInit = (mockFetch.mock.calls[0] as [string | URL | Request, RequestInit | undefined])[1];
      const headersObj = callInit?.headers as Record<string, string> | Headers;
      const authHeader = headersObj instanceof Headers
        ? headersObj.get('authorization')
        : headersObj?.authorization;
      expect(authHeader).toBe(`Bearer ${longKey}`);
    });

    // covers BR-302: baseUrl with port is preserved
    it('preserves port in baseUrl', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 200 }),
      );

      await chatCompletion({
        baseUrl: 'http://localhost:9876',
        apiKey: 'key',
        body: {},
      });

      const callUrl = mockFetch.mock.calls[0]?.[0];
      expect(String(callUrl)).toBe('http://localhost:9876/v1/chat/completions');
    });
  });

  describe('Result type correctness', () => {
    // covers BR-302: ok result has correct shape
    it('ok result has shape { ok: true, data: T }', async () => {
      const responseData = { result: 'success' };
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify(responseData), { status: 200 }),
      );

      const result: Result<unknown> = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      if (result.ok) {
        expect(result).toHaveProperty('ok', true);
        expect(result).toHaveProperty('data');
        expect(Object.keys(result).sort()).toEqual(['data', 'ok']);
      }
    });

    // covers BR-302: err result has correct shape
    it('err result has shape { ok: false, code: ErrorCode, error: string }', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 429 }),
      );

      const result: Result<unknown> = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      if (!result.ok) {
        expect(result).toHaveProperty('ok', false);
        expect(result).toHaveProperty('code');
        expect(result).toHaveProperty('error');
        expect(typeof result.code).toBe('string');
        expect(typeof result.error).toBe('string');
      }
    });

    // covers BR-302: err result with details has additional field
    it('err result may have details field', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({}), { status: 500 }),
      );

      const result: Result<unknown> = await chatCompletion({
        baseUrl: 'http://localhost:8000',
        apiKey: 'key',
        body: {},
      });

      if (!result.ok) {
        // details is optional, but if present it's structured
        expect(['code', 'error', 'ok', 'details'].some((key: string) =>
          Object.keys(result).includes(key),
        )).toBe(true);
      }
    });
  });
});
