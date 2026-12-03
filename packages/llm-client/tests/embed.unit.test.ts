/**
 * @spec ADR-0004 (embeddings — nomic-embed-text-v1.5 / 768)
 * @verifies extractEmbedding — pulls data[0].embedding out of an OpenAI-compatible embeddings
 *           response, and rejects malformed shapes (defensive, like the chat adapter).
 */
import { describe, it, expect } from 'vitest';
import { extractEmbedding } from '../src/embed.js';

describe('llm-client :: extractEmbedding', () => {
  it('extracts the first embedding vector', () => {
    expect(extractEmbedding({ data: [{ embedding: [0.1, 0.2, 0.3] }] })).toEqual([0.1, 0.2, 0.3]);
  });

  it('returns undefined for missing/empty data', () => {
    expect(extractEmbedding({})).toBeUndefined();
    expect(extractEmbedding({ data: [] })).toBeUndefined();
    expect(extractEmbedding(null)).toBeUndefined();
    expect(extractEmbedding('nope')).toBeUndefined();
  });

  it('returns undefined when embedding is not a number array', () => {
    expect(extractEmbedding({ data: [{ embedding: 'x' }] })).toBeUndefined();
    expect(extractEmbedding({ data: [{ embedding: [1, 'two', 3] }] })).toBeUndefined();
  });
});
