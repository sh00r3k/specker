# @specker/context-pipeline

Context assembly for LLM calls — builds the system prompt + windowed message history + trace metadata.

## M1 (MVP)

Minimal synchronous assembler (no pgvector retrieval, no compaction):

- **systemPrompt selection:** from `systemPromptsByRole[role]` or `defaultSystemPrompt` fallback
- **message windowing:** last `maxHistory` (default 20) messages
- **token estimation:** cheap heuristic = sum of content lengths / 4
- **immutability:** input history array is never mutated
- **pure sync:** no I/O, no async

## API

```typescript
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
}

export interface AssembledContext {
  systemPrompt: string
  messages: ChatMessage[]
  trace: {
    historyTokens: number
    retrievedChunks: number  // 0 in M1
    notesIncluded: number    // 0 in M1
  }
}

export function createContextAssembler(deps: {
  systemPromptsByRole: Record<string, string>
  defaultSystemPrompt: string
  maxHistory?: number  // default 20
}): { assemble(input: { role: string; history: ChatMessage[] }): AssembledContext }
```

## Tests

```bash
pnpm test
```

## Roadmap

- **M2:** pgvector retrieval + message compaction
- **M2:** NoteKeeper integration
