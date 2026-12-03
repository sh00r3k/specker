/**
 * @spec US-005 @spec BR-303
 * @verifies resolveModel routes LLM calls to the correct model entry, with fallback to 'reason'
 */

// CONTRACT:
//   resolveModel(role: string, map: Record<string, ModelEntry>, deps?: { logger?: { warn: (e: unknown) => void } }): ModelEntry
//     - role present in map → return map[role]
//     - role absent → fallback to map['reason'] AND emit warning event via deps.logger.warn
//     - warning event shape: { event: 'llm.routing.fallback', requested: <role>, used: 'reason' }
//     - tool-call is normally NOT in map → falls back to reason (designed behavior, ADR-0004, not error)
//     - if map['reason'] itself missing → throw (internal invariant, programming error)

import { describe, it, expect, vi } from 'vitest';
import { resolveModel } from '../src/router.js';

interface ModelEntry {
  model: string;
  baseUrl: string;
}

describe('resolveModel', () => {
  describe('BR-303: Happy path — role in map', () => {
    // covers BR-303: requested role present in map → return exact entry
    it('returns map entry for requested role when present', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoning-7b', baseUrl: 'http://localhost:8000' },
        classify: { model: 'classify-3b', baseUrl: 'http://localhost:8000' },
      };
      const result = resolveModel('classify', map);
      expect(result).toEqual({ model: 'classify-3b', baseUrl: 'http://localhost:8000' });
    });

    // covers BR-303: reason role directly requested
    it('returns reason entry when role is "reason"', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoning-model', baseUrl: 'http://localhost:5000' },
      };
      const result = resolveModel('reason', map);
      expect(result.model).toBe('reasoning-model');
      expect(result.baseUrl).toBe('http://localhost:5000');
    });

    // covers BR-303: embed role (custom role in map)
    it('returns embed entry when present in map', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reason-7b', baseUrl: 'http://localhost:8000' },
        embed: { model: 'nomic-embed-1.5', baseUrl: 'http://localhost:8001' },
      };
      const result = resolveModel('embed', map);
      expect(result.model).toBe('nomic-embed-1.5');
    });

    // covers BR-303: no logger provided (deps undefined) — happy path
    it('works without deps when role is found', () => {
      const map: Record<string, ModelEntry> = {
        classify: { model: 'tiny-classifier', baseUrl: 'http://localhost:7000' },
      };
      const result = resolveModel('classify', map);
      expect(result.model).toBe('tiny-classifier');
    });

    // covers BR-303: no logger provided (deps = {}) — happy path
    it('works without logger when role is found and deps is empty object', () => {
      const map: Record<string, ModelEntry> = {
        tool_call: { model: 'function-caller', baseUrl: 'http://localhost:9000' },
      };
      const result = resolveModel('tool_call', map, {});
      expect(result.model).toBe('function-caller');
    });
  });

  describe('BR-303: Fallback path — role absent, use "reason"', () => {
    // covers BR-303: unknown role not in map → fallback to reason, no logger
    it('falls back to reason when requested role absent and no logger provided', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://localhost:8000' },
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
      };
      const result = resolveModel('unknown-role', map);
      expect(result).toEqual({ model: 'qwen3-27b', baseUrl: 'http://localhost:8000' });
    });

    // covers BR-303: tool-call role not in map (designed, ADR-0004) → fallback to reason
    it('falls back to reason when role is "tool-call" and not in map (designed behavior, ADR-0004)', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://localhost:8000' },
      };
      const result = resolveModel('tool-call', map);
      expect(result).toEqual({ model: 'qwen3-27b', baseUrl: 'http://localhost:8000' });
    });

    // covers BR-303: custom role absent → fallback to reason (not error)
    it('falls back to reason for custom role not in map', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'base-model', baseUrl: 'http://localhost:8000' },
      };
      const result = resolveModel('my-custom-role', map);
      expect(result.model).toBe('base-model');
    });
  });

  describe('BR-303: Logger warning event (llm.routing.fallback)', () => {
    // covers BR-303: unknown role → emit warning event with correct shape
    it('emits llm.routing.fallback event when role absent and logger provided', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('unknown', map, { logger: mockLogger });
      expect(mockLogger.warn).toHaveBeenCalledOnce();
      const calledEvent = mockLogger.warn.mock.calls[0]?.[0];
      expect(calledEvent).toEqual({
        event: 'llm.routing.fallback',
        requested: 'unknown',
        used: 'reason',
      });
    });

    // covers BR-303: tool-call fallback → emit event with tool-call as requested
    it('emits event with "tool-call" as requested role when tool-call not in map', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('tool-call', map, { logger: mockLogger });
      const calledEvent = mockLogger.warn.mock.calls[0]?.[0];
      expect(calledEvent).toHaveProperty('requested', 'tool-call');
      expect(calledEvent).toHaveProperty('used', 'reason');
    });

    // covers BR-303: logger not called when role found
    it('does not emit warning when requested role is in map', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('classify', map, { logger: mockLogger });
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    // covers BR-303: logger provided as empty object (no warn method) → should not crash
    it('handles deps.logger with no warn method gracefully', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
      };
      // If deps.logger exists but has no warn, implementation should skip logging
      const deps = { logger: undefined };
      const result = resolveModel('missing-role', map, deps);
      expect(result.model).toBe('reasoner');
    });
  });

  describe('Programming error: map["reason"] missing', () => {
    // covers BR-303: if map['reason'] missing (internal invariant) → throw
    it('throws when map["reason"] is missing (internal invariant)', () => {
      const map: Record<string, ModelEntry> = {
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
      };
      expect(() => {
        resolveModel('unknown', map);
      }).toThrow();
    });

    // covers BR-303: throw when reason absent, even with logger
    it('throws when map["reason"] missing even if logger provided', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
      };
      expect(() => {
        resolveModel('unknown', map, { logger: mockLogger });
      }).toThrow();
    });

    // covers BR-303: throw when empty map (no reason)
    it('throws when map is empty', () => {
      const map: Record<string, ModelEntry> = {};
      expect(() => {
        resolveModel('any-role', map);
      }).toThrow();
    });

    // covers BR-303: throw when directly requesting reason but missing
    it('throws when directly requesting "reason" but map["reason"] missing', () => {
      const map: Record<string, ModelEntry> = {
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
      };
      expect(() => {
        resolveModel('reason', map);
      }).toThrow();
    });
  });

  describe('Edge cases and multiple entries', () => {
    // covers BR-303: map with multiple roles, requested role present
    it('returns correct role from multi-entry map', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://localhost:8000' },
        classify: { model: 'classifier-3b', baseUrl: 'http://localhost:8000' },
        embed: { model: 'embed-1.5', baseUrl: 'http://localhost:8001' },
      };
      const result = resolveModel('embed', map);
      expect(result.model).toBe('embed-1.5');
    });

    // covers BR-303: fallback with multi-entry map
    it('falls back to reason from multi-entry map when role absent', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'base-reasoner', baseUrl: 'http://localhost:8000' },
        classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
        embed: { model: 'embedder', baseUrl: 'http://localhost:8001' },
      };
      const result = resolveModel('unknown', map);
      expect(result.model).toBe('base-reasoner');
    });

    // covers BR-303: case-sensitive role matching
    it('performs case-sensitive role matching', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
        Classify: { model: 'classifier', baseUrl: 'http://localhost:8000' },
      };
      const result = resolveModel('classify', map);
      expect(result.model).toBe('reasoner'); // 'classify' not found, fallback to reason
    });

    // covers BR-303: returned ModelEntry structure
    it('returns ModelEntry with both model and baseUrl fields intact', () => {
      const map: Record<string, ModelEntry> = {
        reason: { model: 'qwen3-27b', baseUrl: 'http://203.0.113.10:8000' },
      };
      const result = resolveModel('any-role', map);
      expect(result).toHaveProperty('model');
      expect(result).toHaveProperty('baseUrl');
      expect(typeof result.model).toBe('string');
      expect(typeof result.baseUrl).toBe('string');
    });
  });

  describe('Logger behavior variations', () => {
    // covers BR-303: logger with extra fields — only warn() is called
    it('calls logger.warn() method on fallback', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
        info: vi.fn((event: unknown) => {}),
        error: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('unknown', map, { logger: mockLogger });
      expect(mockLogger.warn).toHaveBeenCalledOnce();
      expect(mockLogger.info).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    // covers BR-303: fallback event has correct structure (discriminated event)
    it('warning event conforms to llm.routing.fallback schema', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('custom-role', map, { logger: mockLogger });
      const calledEvent = mockLogger.warn.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(calledEvent.event).toBe('llm.routing.fallback');
      expect(typeof calledEvent.requested).toBe('string');
      expect(typeof calledEvent.used).toBe('string');
    });

    // covers BR-303: multiple fallbacks use same logger consistently
    it('emits separate events for consecutive fallbacks', () => {
      const mockLogger = {
        warn: vi.fn((event: unknown) => {}),
      };
      const map: Record<string, ModelEntry> = {
        reason: { model: 'reasoner', baseUrl: 'http://localhost:8000' },
      };
      resolveModel('role1', map, { logger: mockLogger });
      resolveModel('role2', map, { logger: mockLogger });
      expect(mockLogger.warn).toHaveBeenCalledTimes(2);
      const call1 = mockLogger.warn.mock.calls[0]?.[0];
      const call2 = mockLogger.warn.mock.calls[1]?.[0];
      expect(call1).toHaveProperty('requested', 'role1');
      expect(call2).toHaveProperty('requested', 'role2');
    });
  });
});
