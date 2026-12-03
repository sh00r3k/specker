export interface BudgetLimits {
  maxIterations: number;
  maxToolCalls: number;
  maxStageTokens: number;
  timeoutMs: number;
}

export type CheckResult =
  | { exceeded: false }
  | {
      exceeded: true;
      reason: 'budget_exceeded';
      kind: 'iterations' | 'toolCalls' | 'tokens' | 'wallclock';
    }
  | { exceeded: true; reason: 'loop_stall'; toolId: string };

export interface BudgetTracker {
  recordIteration(): void;
  recordToolCall(toolId: string, argsHash: string): void;
  recordTokens(n: number): void;
  check(): CheckResult;
}

export function createBudgetTracker(
  limits: BudgetLimits,
  now: () => number = Date.now
): BudgetTracker {
  const startedAt = now();
  let iterations = 0;
  let toolCalls = 0;
  let cumulativeTokens = 0;

  let consecutiveKey = '';
  let consecutiveCount = 0;
  let stallToolId: string | null = null;

  return {
    recordIteration(): void {
      iterations++;
    },

    recordToolCall(toolId: string, argsHash: string): void {
      toolCalls++;
      const key = `${toolId}\0${argsHash}`;
      if (consecutiveCount > 0 && key === consecutiveKey) {
        consecutiveCount++;
        if (consecutiveCount >= 3) {
          stallToolId = toolId;
        }
      } else {
        consecutiveKey = key;
        consecutiveCount = 1;
      }
    },

    recordTokens(n: number): void {
      cumulativeTokens += n;
    },

    check(): CheckResult {
      if (stallToolId !== null) {
        return { exceeded: true, reason: 'loop_stall', toolId: stallToolId };
      }
      if (iterations > limits.maxIterations) {
        return { exceeded: true, reason: 'budget_exceeded', kind: 'iterations' };
      }
      if (toolCalls > limits.maxToolCalls) {
        return { exceeded: true, reason: 'budget_exceeded', kind: 'toolCalls' };
      }
      if (cumulativeTokens > limits.maxStageTokens) {
        return { exceeded: true, reason: 'budget_exceeded', kind: 'tokens' };
      }
      if (now() - startedAt > limits.timeoutMs) {
        return { exceeded: true, reason: 'budget_exceeded', kind: 'wallclock' };
      }
      return { exceeded: false };
    },
  };
}
