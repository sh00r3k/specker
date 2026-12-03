/** @spec BR-201 — Hard deny patterns cannot be overridden by project config */

// Property-based tests for deny-pattern-matcher using fast-check
// These tests verify structural properties and invariants of the matching logic

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '../src/deny.js';

describe('deny-pattern-matcher - property-based tests', () => {
  describe('structural invariants - result shape', () => {
    it('should always return DenyMatchResult with denied boolean (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          expect(typeof result.denied).toBe('boolean');
          expect(result).toHaveProperty('denied');
        })
      );
    });

    it('should return pattern string only when denied=true (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          if (result.denied) {
            expect(typeof result.pattern).toBe('string');
            expect(result.pattern!.length).toBeGreaterThan(0);
          } else {
            expect(result.pattern).toBeUndefined();
          }
        })
      );
    });
  });

  describe('canonical patterns immutability - BR-201', () => {
    it('should not be modified when used in matching (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const originalLength = CANONICAL_DENY_PATTERNS.length;
          matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          expect(CANONICAL_DENY_PATTERNS.length).toBe(originalLength);
        })
      );
    });

    it('should remain deterministic across multiple calls (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const result1 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          const result2 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          const result3 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          expect(result1.denied).toBe(result2.denied);
          expect(result2.denied).toBe(result3.denied);
          expect(result1.pattern).toBe(result2.pattern);
          expect(result2.pattern).toBe(result3.pattern);
        })
      );
    });
  });

  describe('pattern composition - additive extension (BR-201)', () => {
    it('should support extending canonical patterns without losing original patterns (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (customPattern: string): void => {
          const extendedPatterns = [...CANONICAL_DENY_PATTERNS, customPattern];

          // Original canonical pattern matching should still work
          const rm_cmd = 'rm -rf /';
          const rmResult = matchDenyPattern(rm_cmd, extendedPatterns);
          const rmResultCanonical = matchDenyPattern(rm_cmd, CANONICAL_DENY_PATTERNS);
          expect(rmResult.denied).toBe(rmResultCanonical.denied);

          // New custom pattern is checked
          const customResult = matchDenyPattern(customPattern, extendedPatterns);
          if (customPattern.length > 0) {
            expect(customResult.denied).toBe(true);
          }
        })
      );
    });

    it('should never lose canonical patterns when extended', (): void => {
      fc.assert(
        fc.property(fc.array(fc.string()), (extensions: string[]): void => {
          const extended = [...CANONICAL_DENY_PATTERNS, ...extensions];
          for (const pattern of CANONICAL_DENY_PATTERNS) {
            expect(extended).toContain(pattern);
          }
        })
      );
    });
  });

  describe('determinism - same input always produces same result', () => {
    it('should be deterministic: same cmd and patterns yield same result (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const r1 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          const r2 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          const r3 = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);

          expect(r1.denied).toBe(r2.denied);
          expect(r2.denied).toBe(r3.denied);
          expect(r1.pattern).toBe(r2.pattern);
          expect(r2.pattern).toBe(r3.pattern);
        })
      );
    });
  });

  describe('negative properties - what should NOT happen', () => {
    it('should not throw for any input (property-based robustness)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          expect((): void => {
            matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
          }).not.toThrow();
        })
      );
    });

    it('should not modify the patterns array passed in (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          const patterns = [...CANONICAL_DENY_PATTERNS];
          const originalJson = JSON.stringify(patterns);

          matchDenyPattern(cmd, patterns);

          expect(JSON.stringify(patterns)).toBe(originalJson);
        })
      );
    });

    it('should handle empty pattern arrays safely (property-based)', (): void => {
      fc.assert(
        fc.property(fc.string(), (cmd: string): void => {
          expect((): void => {
            matchDenyPattern(cmd, []);
          }).not.toThrow();

          const result = matchDenyPattern(cmd, []);
          expect(result.denied).toBe(false);
        })
      );
    });
  });

  describe('pattern matching properties (assertion-based)', () => {
    it('should deny known dangerous patterns like "rm -rf /"', (): void => {
      const result = matchDenyPattern('rm -rf /', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny destructive SQL commands (case-insensitive)', (): void => {
      fc.assert(
        fc.property(
          fc.constantFrom('DROP DATABASE', 'drop database', 'Drop Database'),
          (keyword: string): void => {
            const cmd = `${keyword} test_db`;
            const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
            expect(result.denied).toBe(true);
          }
        )
      );
    });

    it('should deny shell fork bombs', (): void => {
      const result = matchDenyPattern(':(){:|:&};:', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });
  });

  describe('known dangerous commands assertion matrix', () => {
    const dangerousCmds: string[] = [
      'rm -rf /',
      'mkfs /dev/sda',
      'DROP DATABASE test',
      'shutdown -h now',
      'docker rm -f container',
      'cat .env',
      'echo $LLM_API_KEY',
      ':(){:|:&};:',
    ];

    const safeCmds: string[] = [
      'ls -la',
      'cat README.md',
      'SELECT * FROM users',
      'echo hello',
      'docker images',
      'systemctl status',
    ];

    it('should always deny dangerous commands', (): void => {
      for (const cmd of dangerousCmds) {
        const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
        expect(result.denied).toBe(true);
      }
    });

    it('should always allow safe commands', (): void => {
      for (const cmd of safeCmds) {
        const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
        expect(result.denied).toBe(false);
      }
    });
  });

  describe('performance and scalability (property-based)', () => {
    it('should handle arbitrary number of custom pattern extensions (property-based)', (): void => {
      fc.assert(
        fc.property(
          fc.array(fc.string(), { maxLength: 100 }),
          (customPatterns: string[]): void => {
            const extended = [...CANONICAL_DENY_PATTERNS, ...customPatterns];
            const result = matchDenyPattern('rm -rf /', extended);
            expect(result.denied).toBe(true);
          }
        )
      );
    });

    it('should process dangerous command regardless of pattern list size', (): void => {
      const cmd = 'DROP DATABASE test';
      const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });
  });
});
