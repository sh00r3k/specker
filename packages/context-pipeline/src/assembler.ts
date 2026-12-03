/**
 * Context Pipeline M1 — Minimal Synchronous Assembler
 * No pgvector retrieval, no compaction — those are M2.
 * Pure synchronous functions for building LLM context.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
}

export interface AssembledContext {
  systemPrompt: string
  messages: ChatMessage[]
  trace: {
    historyTokens: number
    retrievedChunks: number
    notesIncluded: number
  }
}

export interface AssembleInput {
  role: string
  history: ChatMessage[]
}

export interface ContextAssemblerDeps {
  systemPromptsByRole: Record<string, string>
  defaultSystemPrompt: string
  maxHistory?: number
}

export interface ContextAssembler {
  assemble(input: AssembleInput): AssembledContext
}

export function createContextAssembler(
  deps: ContextAssemblerDeps
): ContextAssembler {
  const maxHistory = deps.maxHistory ?? 20

  return {
    assemble(input: AssembleInput): AssembledContext {
      // Select system prompt
      const systemPrompt =
        deps.systemPromptsByRole[input.role] ?? deps.defaultSystemPrompt

      // Window messages to last maxHistory
      // Guard maxHistory<=0: slice(-0) === slice(0) returns the WHOLE array, not none.
      const messages = maxHistory <= 0 ? [] : input.history.slice(-maxHistory)

      // Estimate tokens: sum of content lengths / 4, rounded
      const historyTokens = Math.round(
        messages.reduce((sum: number, msg: ChatMessage) => sum + msg.content.length, 0) / 4
      )

      return {
        systemPrompt,
        messages,
        trace: {
          historyTokens,
          retrievedChunks: 0,
          notesIncluded: 0,
        },
      }
    },
  }
}

export function createContextAssemblerSync(
  deps: ContextAssemblerDeps
): ContextAssembler {
  return createContextAssembler(deps)
}
