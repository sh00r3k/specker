/**
 * @spec BR-404 — Stage agent-loop budget & anti-spin
 * @verifies createBudgetTracker correctly instantiates and tracks budgets
 * @verifies budget_exceeded identifies which limit was breached (iterations|toolCalls|tokens|wallclock)
 * @verifies loop_stall detects ≥3 consecutive identical (toolId, argsHash) calls
 *
 * CONTRACT:
 *   createBudgetTracker(limits: { maxIterations: number; maxToolCalls: number; maxStageTokens: number; timeoutMs: number }, now?: () => number): BudgetTracker
 *     - Returns a BudgetTracker object with recording and checking methods
 *     - now parameter defaults to Date.now if not provided
 *     - Initializes wall-clock start time from now()
 *   recordIteration(): void
 *     - Increments iteration counter by 1
 *   recordToolCall(toolId: string, argsHash: string): void
 *     - Records one tool call with toolId + argsHash pair
 *     - Tracks last 3 consecutive calls for anti-spin detection
 *   recordTokens(n: number): void
 *     - Accumulates token count (can be positive, zero, or negative)
 *   check(): CheckResult
 *     - Returns { exceeded: false } if all budgets are within limits and no stall detected
 *     - Returns { exceeded: true; reason: 'budget_exceeded'; kind: 'iterations'|'toolCalls'|'tokens'|'wallclock' } when limit breached
 *     - Returns { exceeded: true; reason: 'loop_stall'; toolId: string } when same (toolId, argsHash) appears 3+ times in a row
 *     - Call is idempotent (no side effects)
 */

import { describe, it, expect } from 'vitest';
import { createBudgetTracker } from '../src/budget.js';

describe('budget-tracker — BR-404 loop budget & anti-spin', () => {
  describe('initialization and sanity', () => {
    it('should create a tracker with given limits and return an object with all required methods', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 10,
        maxToolCalls: 20,
        maxStageTokens: 5000,
        timeoutMs: 30000,
      });

      expect(tracker).toBeDefined();
      expect(typeof tracker.recordIteration).toBe('function');
      expect(typeof tracker.recordToolCall).toBe('function');
      expect(typeof tracker.recordTokens).toBe('function');
      expect(typeof tracker.check).toBe('function');
    });

    it('should return exceeded: false on fresh tracker', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });
  });

  describe('iterations budget (BR-404)', () => {
    it('covers BR-404: should exceed when iterations > maxIterations', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 2,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordIteration();
      tracker.recordIteration();
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordIteration();
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('iterations');
      }
    });

    it('should track iterations up to maxIterations boundary', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 5,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      for (let i = 0; i < 5; i++) {
        tracker.recordIteration();
        const result = tracker.check();
        expect(result.exceeded).toBe(false);
      }

      tracker.recordIteration();
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('iterations');
      }
    });

    it('should remain exceeded after exceeding iterations', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 1,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordIteration();
      tracker.recordIteration();
      const result1 = tracker.check();
      const result2 = tracker.check();

      expect(result1.exceeded).toBe(true);
      expect(result2.exceeded).toBe(true);
    });
  });

  describe('toolCalls budget (BR-404)', () => {
    it('covers BR-404: should exceed when toolCalls > maxToolCalls', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 2,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('tool_a', 'hash_1');
      tracker.recordToolCall('tool_b', 'hash_2');
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('tool_c', 'hash_3');
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('toolCalls');
      }
    });

    it('should count all tool calls regardless of tool ID or args', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 3,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('tool_x', 'hash_1');
      tracker.recordToolCall('tool_x', 'hash_2');
      tracker.recordToolCall('tool_y', 'hash_1');
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('tool_x', 'hash_1');
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('toolCalls');
      }
    });

    it('should track tool calls at maxToolCalls boundary', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 5,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      for (let i = 0; i < 5; i++) {
        tracker.recordToolCall(`tool_${i}`, `hash_${i}`);
      }
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('tool_extra', 'hash_extra');
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('toolCalls');
      }
    });
  });

  describe('tokens budget (BR-404)', () => {
    it('covers BR-404: should exceed when tokens > maxStageTokens', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 1000,
        timeoutMs: 60000,
      });

      tracker.recordTokens(500);
      tracker.recordTokens(400);
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordTokens(200);
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('tokens');
      }
    });

    it('should accumulate tokens cumulatively', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 500,
        timeoutMs: 60000,
      });

      tracker.recordTokens(100);
      tracker.recordTokens(150);
      tracker.recordTokens(200);
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordTokens(100);
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('tokens');
      }
    });

    it('should handle zero and fractional token values', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 1000,
        timeoutMs: 60000,
      });

      tracker.recordTokens(0);
      tracker.recordTokens(123.45);
      tracker.recordTokens(0);
      tracker.recordTokens(876.55);

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });
  });

  describe('wall-clock timeout (BR-404)', () => {
    it('covers BR-404: should exceed when wall-clock time > timeoutMs', (): void => {
      let currentTime = 1000;

      const tracker = createBudgetTracker(
        {
          maxIterations: 100,
          maxToolCalls: 100,
          maxStageTokens: 10000,
          timeoutMs: 100,
        },
        (): number => currentTime
      );

      currentTime = 1050;
      expect(tracker.check().exceeded).toBe(false);

      currentTime = 1100;
      expect(tracker.check().exceeded).toBe(false);

      currentTime = 1101;
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('wallclock');
      }
    });

    it('should use custom now() function when provided', (): void => {
      let customTime = 5000;

      const tracker = createBudgetTracker(
        {
          maxIterations: 100,
          maxToolCalls: 100,
          maxStageTokens: 10000,
          timeoutMs: 1000,
        },
        (): number => customTime
      );

      customTime = 5500;
      expect(tracker.check().exceeded).toBe(false);

      customTime = 6001;
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('wallclock');
      }
    });

    it('should use Date.now as default clock', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 999999999,
      });

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });

    it('should handle zero timeoutMs (immediate timeout)', (): void => {
      let time = 0;

      const tracker = createBudgetTracker(
        {
          maxIterations: 100,
          maxToolCalls: 100,
          maxStageTokens: 10000,
          timeoutMs: 0,
        },
        (): number => time
      );

      time = 1;
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('wallclock');
      }
    });
  });

  describe('anti-spin: loop_stall detection (BR-404)', () => {
    it('covers BR-404: should detect 3× consecutive identical (toolId, argsHash) as loop_stall', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('stuck_tool', 'same_args');
      tracker.recordToolCall('stuck_tool', 'same_args');
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('stuck_tool', 'same_args');
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'loop_stall') {
        expect(result.toolId).toBe('stuck_tool');
      }
    });

    it('should reset stall counter when a different toolId is recorded', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('tool_a', 'hash_x');
      tracker.recordToolCall('tool_a', 'hash_x');
      tracker.recordToolCall('tool_b', 'hash_x'); // Different toolId, resets counter
      tracker.recordToolCall('tool_a', 'hash_x');

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });

    it('should reset stall counter when different argsHash is recorded', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('tool_x', 'hash_a');
      tracker.recordToolCall('tool_x', 'hash_a');
      tracker.recordToolCall('tool_x', 'hash_b'); // Different hash, resets counter
      tracker.recordToolCall('tool_x', 'hash_a');

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });

    it('should track toolId in loop_stall result', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      const stuckToolId = 'problematic_tool';
      tracker.recordToolCall(stuckToolId, 'args');
      tracker.recordToolCall(stuckToolId, 'args');
      tracker.recordToolCall(stuckToolId, 'args');

      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'loop_stall') {
        expect(result.toolId).toBe(stuckToolId);
      }
    });

    it('should detect stall after exactly 3 consecutive calls', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('tool_s', 'hash_s');
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('tool_s', 'hash_s');
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordToolCall('tool_s', 'hash_s');
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'loop_stall') {
        expect(result.toolId).toBe('tool_s');
      }
    });

    it('should remain in stall state after detecting it', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('loop_tool', 'args');
      tracker.recordToolCall('loop_tool', 'args');
      tracker.recordToolCall('loop_tool', 'args');

      const result1 = tracker.check();
      const result2 = tracker.check();

      expect(result1.exceeded).toBe(true);
      expect(result2.exceeded).toBe(true);
    });

    it('should distinguish between loopstall and budget_exceeded reasons', (): void => {
      const tracker1 = createBudgetTracker({
        maxIterations: 1,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker1.recordIteration();
      tracker1.recordIteration();
      const budgetResult = tracker1.check();
      expect(budgetResult.reason).toBe('budget_exceeded');

      const tracker2 = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker2.recordToolCall('same', 'same');
      tracker2.recordToolCall('same', 'same');
      tracker2.recordToolCall('same', 'same');
      const stallResult = tracker2.check();
      expect(stallResult.reason).toBe('loop_stall');
    });
  });

  describe('combined budgets and interactions', () => {
    it('should respect multiple budgets operating together', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 3,
        maxToolCalls: 3,
        maxStageTokens: 600,
        timeoutMs: 60000,
      });

      tracker.recordIteration();
      tracker.recordToolCall('tool_a', 'hash_1');
      tracker.recordTokens(200);
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordIteration();
      tracker.recordToolCall('tool_b', 'hash_2');
      tracker.recordTokens(200);
      expect(tracker.check().exceeded).toBe(false);

      tracker.recordIteration();
      tracker.recordToolCall('tool_c', 'hash_3');
      tracker.recordTokens(200);
      expect(tracker.check().exceeded).toBe(false);

      // All three budgets are now at limit; any additional record should exceed
      tracker.recordIteration();
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
    });

    it('should handle mixed iterations, tool calls, and tokens without interference', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 10,
        maxToolCalls: 10,
        maxStageTokens: 1000,
        timeoutMs: 60000,
      });

      for (let i = 0; i < 5; i++) {
        tracker.recordIteration();
        tracker.recordToolCall(`t${i}`, `h${i}`);
        tracker.recordTokens(100);
      }

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });

    it('should prioritize first-exceeded budget (or stall) in check result', (): void => {
      let time = 0;

      const tracker = createBudgetTracker(
        {
          maxIterations: 1,
          maxToolCalls: 100,
          maxStageTokens: 10000,
          timeoutMs: 50,
        },
        (): number => time
      );

      tracker.recordIteration();
      tracker.recordIteration();
      time = 100;

      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(['iterations', 'wallclock']).toContain(result.kind);
      }
    });
  });

  describe('check() idempotence and side effects', () => {
    it('should return consistent results across multiple check() calls', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 10,
        maxToolCalls: 20,
        maxStageTokens: 5000,
        timeoutMs: 30000,
      });

      tracker.recordIteration();

      const result1 = tracker.check();
      const result2 = tracker.check();
      const result3 = tracker.check();

      expect(result1).toEqual(result2);
      expect(result2).toEqual(result3);
    });

    it('should not modify state when calling check()', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 10,
        maxToolCalls: 20,
        maxStageTokens: 5000,
        timeoutMs: 30000,
      });

      tracker.recordIteration();
      const before = tracker.check();

      tracker.check();
      tracker.check();
      tracker.check();

      const after = tracker.check();
      expect(before).toEqual(after);
    });
  });

  describe('edge cases and boundary conditions', () => {
    it('should handle zero limits correctly', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 0,
        maxToolCalls: 0,
        maxStageTokens: 0,
        timeoutMs: 0,
      });

      tracker.recordIteration();
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
    });

    it('should handle very large limits', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 999999,
        maxToolCalls: 999999,
        maxStageTokens: 999999999,
        timeoutMs: 999999999,
      });

      tracker.recordIteration();
      tracker.recordToolCall('tool', 'hash');
      tracker.recordTokens(1000000);

      const result = tracker.check();
      expect(result.exceeded).toBe(false);
    });

    it('should handle negative or zero token contributions', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 900,
        timeoutMs: 60000,
      });

      tracker.recordTokens(500);
      tracker.recordTokens(-100);
      tracker.recordTokens(0);
      tracker.recordTokens(600);

      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('tokens');
      }
    });

    it('should handle empty toolId or argsHash strings', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      tracker.recordToolCall('', '');
      tracker.recordToolCall('', '');
      tracker.recordToolCall('', '');

      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'loop_stall') {
        expect(result.toolId).toBe('');
      }
    });

    it('should handle very long toolId and argsHash strings', (): void => {
      const tracker = createBudgetTracker({
        maxIterations: 100,
        maxToolCalls: 100,
        maxStageTokens: 10000,
        timeoutMs: 60000,
      });

      const longId = 'x'.repeat(10000);
      const longHash = 'h'.repeat(10000);

      tracker.recordToolCall(longId, longHash);
      tracker.recordToolCall(longId, longHash);
      tracker.recordToolCall(longId, longHash);

      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'loop_stall') {
        expect(result.toolId).toBe(longId);
      }
    });
  });

  describe('deterministic clock injection', () => {
    it('should respect injected now() function for wall-clock measurement', (): void => {
      let injectedTime = 10000;

      const tracker = createBudgetTracker(
        {
          maxIterations: 100,
          maxToolCalls: 100,
          maxStageTokens: 10000,
          timeoutMs: 5000,
        },
        (): number => injectedTime
      );

      injectedTime = 14999;
      expect(tracker.check().exceeded).toBe(false);

      injectedTime = 15000;
      expect(tracker.check().exceeded).toBe(false);

      injectedTime = 15001;
      const result = tracker.check();
      expect(result.exceeded).toBe(true);
      if (result.exceeded && result.reason === 'budget_exceeded') {
        expect(result.kind).toBe('wallclock');
      }
    });

    it('should allow deterministic testing by providing predictable now() function', (): void => {
      // startedAt consumes the first now() tick; strict `>` means the boundary (diff==timeoutMs)
      // is NOT exceeded — so prepend a tick for startedAt and end just past 2000ms.
      const times: number[] = [1000, 1000, 1500, 2000, 2500, 3001];
      let timeIndex = 0;

      const tracker = createBudgetTracker(
        {
          maxIterations: 10,
          maxToolCalls: 10,
          maxStageTokens: 10000,
          timeoutMs: 2000,
        },
        (): number => times[timeIndex++] ?? times[times.length - 1]
      );

      expect(tracker.check().exceeded).toBe(false); // time: 1000, diff: 0
      expect(tracker.check().exceeded).toBe(false); // time: 1500, diff: 500
      expect(tracker.check().exceeded).toBe(false); // time: 2000, diff: 1000
      expect(tracker.check().exceeded).toBe(false); // time: 2500, diff: 1500
      const result = tracker.check(); // time: 3000, diff: 2000
      expect(result.exceeded).toBe(true);
    });
  });
});
