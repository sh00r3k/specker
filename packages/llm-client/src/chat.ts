import { type Result, ok, err, ErrorCode } from '@specker/contracts';

export async function chatCompletion(args: {
  baseUrl: string;
  apiKey: string;
  body: unknown;
  signal?: AbortSignal;
}): Promise<Result<unknown>> {
  const { baseUrl, apiKey, body, signal } = args;

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (res.ok) {
      const text = await res.text();
      if (text === '') {
        return ok(null);
      }
      try {
        return ok(JSON.parse(text) as unknown);
      } catch {
        return err(ErrorCode.LLM_CALL_FAILED, 'Invalid JSON response');
      }
    }

    if (res.status === 429) {
      return err(ErrorCode.LLM_RATE_LIMIT, `Rate limited: HTTP ${res.status}`);
    }

    if (res.status >= 500) {
      return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `Backend unavailable: HTTP ${res.status}`);
    }

    return err(ErrorCode.LLM_CALL_FAILED, `Request failed: HTTP ${res.status}`);
  } catch (e) {
    return err(
      ErrorCode.LLM_BACKEND_UNAVAILABLE,
      `Network error: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
