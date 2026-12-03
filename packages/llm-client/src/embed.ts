import { type Result, ok, err, ErrorCode } from '@specker/contracts';

/** Extract `data[0].embedding` (a number[]) from an OpenAI-compatible embeddings response. */
export function extractEmbedding(parsed: unknown): number[] | undefined {
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const data = (parsed as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const emb = (data[0] as { embedding?: unknown }).embedding;
  if (!Array.isArray(emb) || !emb.every((n) => typeof n === 'number')) return undefined;
  return emb;
}

/**
 * OpenAI-compatible embeddings call (POST /v1/embeddings). Returns the first embedding vector.
 * Native fetch only (SR-4); same error taxonomy as chatCompletion. The model dim must match the
 * embedding_chunks.vector column (768 — nomic-embed-text-v1.5, ADR-0004).
 */
export async function embedText(args: {
  baseUrl: string;
  apiKey: string;
  model: string;
  input: string;
  signal?: AbortSignal;
}): Promise<Result<number[]>> {
  const { baseUrl, apiKey, model, input, signal } = args;
  try {
    const res = await fetch(`${baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, input }),
      signal,
    });
    if (res.ok) {
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return err(ErrorCode.LLM_CALL_FAILED, 'Invalid JSON response');
      }
      const vec = extractEmbedding(parsed);
      return vec === undefined
        ? err(ErrorCode.LLM_INVALID_OUTPUT, 'embeddings response missing data[0].embedding')
        : ok(vec);
    }
    if (res.status === 429) return err(ErrorCode.LLM_RATE_LIMIT, `Rate limited: HTTP ${res.status}`);
    if (res.status >= 500) return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `Backend unavailable: HTTP ${res.status}`);
    return err(ErrorCode.LLM_CALL_FAILED, `Request failed: HTTP ${res.status}`);
  } catch (e) {
    return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `Network error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
