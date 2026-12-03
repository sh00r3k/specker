/**
 * @spec BR-000  Context Pipeline M1 minimal assembler
 * @verifies systemPrompt selection, message windowing, token count estimation
 *
 * CONTRACT:
 *   createContextAssembler(deps: ContextAssemblerDeps): ContextAssembler
 *     — Factory returning assembler with .assemble(input) method
 *   ContextAssembler.assemble(input: AssembleInput): AssembledContext
 *     — Synchronous; returns system prompt + windowed messages + trace
 *   ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string }
 *   AssembledContext {
 *     systemPrompt: string;
 *     messages: ChatMessage[];
 *     trace: { historyTokens: number; retrievedChunks: number; notesIncluded: number }
 *   }
 */

import { describe, it, expect } from 'vitest'
import {
  createContextAssembler,
  type ContextAssembler,
  type ChatMessage,
  type AssembledContext,
  type ContextAssemblerDeps,
  type AssembleInput,
} from '../src/assembler'

describe('context-pipeline/assembler (M1)', () => {
  describe('createContextAssembler', () => {
    it('creates an assembler instance with assemble method', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'You are a helpful assistant.',
      }
      const assembler = createContextAssembler(deps)
      expect(assembler).toBeDefined()
      expect(typeof assembler.assemble).toBe('function')
    })
  })

  describe('assemble - systemPrompt selection', () => {
    it('uses systemPromptsByRole when role is available', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {
          reason: 'You are a reasoning agent.',
          classify: 'You are a classification agent.',
        },
        defaultSystemPrompt: 'Default fallback.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: [],
      })
      expect(result.systemPrompt).toBe('You are a reasoning agent.')
    })

    it('uses defaultSystemPrompt when role is not in systemPromptsByRole', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {
          reason: 'Reason prompt.',
        },
        defaultSystemPrompt: 'I am the default.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'unknown-role',
        history: [],
      })
      expect(result.systemPrompt).toBe('I am the default.')
    })

    it('uses defaultSystemPrompt when systemPromptsByRole is empty', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'The only prompt.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'any-role',
        history: [],
      })
      expect(result.systemPrompt).toBe('The only prompt.')
    })
  })

  describe('assemble - message windowing (maxHistory)', () => {
    it('includes all messages if history.length <= maxHistory (default 20)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'msg1' },
        { role: 'assistant', content: 'msg2' },
        { role: 'user', content: 'msg3' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toHaveLength(3)
      expect(result.messages).toEqual(msgs)
    })

    it('keeps only the last maxHistory messages (with custom maxHistory)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
        maxHistory: 2,
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'msg1' },
        { role: 'assistant', content: 'msg2' },
        { role: 'user', content: 'msg3' },
        { role: 'assistant', content: 'msg4' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toHaveLength(2)
      expect(result.messages[0]?.content).toBe('msg3')
      expect(result.messages[1]?.content).toBe('msg4')
    })

    it('keeps only the last 20 messages with default maxHistory', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
        maxHistory: 20, // explicit for clarity
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = Array.from({ length: 30 }, (_, i: number) => ({
        role: (i % 2 === 0 ? 'user' : 'assistant') as
          | 'user'
          | 'assistant',
        content: `msg${i + 1}`,
      }))
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toHaveLength(20)
      expect(result.messages[0]?.content).toBe('msg11') // index 10 → msg11
      expect(result.messages[19]?.content).toBe('msg30')
    })

    it('returns empty messages array when history is empty', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: [],
      })
      expect(result.messages).toEqual([])
    })
  })

  describe('assemble - token count estimation', () => {
    it('estimates historyTokens as sum of message lengths / 4', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'a'.repeat(40) }, // 40 chars ≈ 10 tokens
        { role: 'assistant', content: 'b'.repeat(80) }, // 80 chars ≈ 20 tokens
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      // (40 + 80) / 4 = 30
      expect(result.trace.historyTokens).toBe(30)
    })

    it('rounds token count to nearest integer', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'a'.repeat(43) }, // 43 / 4 = 10.75
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.trace.historyTokens).toBe(
        Math.round(43 / 4)
      ) // 11
    })

    it('computes token count only for messages in assembled context', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
        maxHistory: 1,
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'a'.repeat(100) }, // included in history, but windowed out
        { role: 'assistant', content: 'b'.repeat(40) }, // kept
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      // Only the last 1 message: 40 / 4 = 10
      expect(result.trace.historyTokens).toBe(10)
    })

    it('returns 0 historyTokens when messages is empty', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: [],
      })
      expect(result.trace.historyTokens).toBe(0)
    })
  })

  describe('assemble - trace (M1 defaults)', () => {
    it('sets retrievedChunks to 0 (no retrieval in M1)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: [{ role: 'user', content: 'hello' }],
      })
      expect(result.trace.retrievedChunks).toBe(0)
    })

    it('sets notesIncluded to 0 (no notes in M1)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: [{ role: 'user', content: 'hello' }],
      })
      expect(result.trace.notesIncluded).toBe(0)
    })
  })

  describe('assemble - immutability', () => {
    it('does not mutate the input history array', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
        maxHistory: 2,
      }
      const assembler = createContextAssembler(deps)
      const originalMsgs: ChatMessage[] = [
        { role: 'user', content: 'msg1' },
        { role: 'assistant', content: 'msg2' },
        { role: 'user', content: 'msg3' },
      ]
      const originalLength = originalMsgs.length
      const originalFirst = originalMsgs[0]

      assembler.assemble({
        role: 'reason',
        history: originalMsgs,
      })

      expect(originalMsgs).toHaveLength(originalLength)
      expect(originalMsgs[0]).toBe(originalFirst) // same reference
    })

    it('returns a new array (not the same reference as input)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'hello' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).not.toBe(msgs)
    })
  })

  describe('assemble - all roles (ChatMessage.role variants)', () => {
    it('preserves all ChatMessage.role types', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'system', content: 'system msg' },
        { role: 'user', content: 'user msg' },
        { role: 'assistant', content: 'assistant msg' },
        { role: 'tool', content: 'tool result' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toHaveLength(4)
      expect(result.messages[0]?.role).toBe('system')
      expect(result.messages[1]?.role).toBe('user')
      expect(result.messages[2]?.role).toBe('assistant')
      expect(result.messages[3]?.role).toBe('tool')
    })
  })

  describe('edge cases', () => {
    it('handles maxHistory of 0 (empty context)', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
        maxHistory: 0,
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'msg1' },
        { role: 'assistant', content: 'msg2' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toHaveLength(0)
      expect(result.trace.historyTokens).toBe(0)
    })

    it('handles single-character messages', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = [
        { role: 'user', content: 'a' },
      ]
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toEqual(msgs)
      expect(result.trace.historyTokens).toBe(
        Math.round(1 / 4)
      ) // 0
    })

    it('handles very long messages', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const longMsg = 'a'.repeat(100000)
      const msgs: ChatMessage[] = [
        { role: 'user', content: longMsg },
      ]
      const assembler = createContextAssembler(deps)
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages).toEqual(msgs)
      expect(result.trace.historyTokens).toBe(Math.round(100000 / 4))
    })

    it('preserves message order', () => {
      const deps: ContextAssemblerDeps = {
        systemPromptsByRole: {},
        defaultSystemPrompt: 'Prompt.',
      }
      const assembler = createContextAssembler(deps)
      const msgs: ChatMessage[] = Array.from({ length: 5 }, (_, i: number) => ({
        role: (i % 2 === 0 ? 'user' : 'assistant') as
          | 'user'
          | 'assistant',
        content: `msg${i}`,
      }))
      const result: AssembledContext = assembler.assemble({
        role: 'reason',
        history: msgs,
      })
      expect(result.messages.map((m: ChatMessage) => m.content)).toEqual([
        'msg0',
        'msg1',
        'msg2',
        'msg3',
        'msg4',
      ])
    })
  })
})
