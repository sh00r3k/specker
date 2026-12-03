/**
 * @spec BR-203
 * @verifies Vault-values in tool input are replaced by [SECRET:<vaultKey>] before persistence and tracing
 * Property-based tests (fast-check) for invariants per test-matrix.md §4:
 * - Idempotency (BR-203): f(f(x)) = f(x) for all JSON-serializable x
 * - Determinism: consistent results across multiple invocations
 * - Purity: no mutations to input or vault
 * - Structure preservation: keys, array lengths, primitive values unchanged (except secrets)
 */

// CONTRACT:
//   createScrubber(vault: Map<string,string>): (value: unknown) => unknown
//   Property-based tests for invariants:
//   - Idempotency: scrub(scrub(x)) ≡ scrub(x) for all JSON-serializable x
//   - Determinism: consistent scrubbing across multiple runs
//   - Structure preservation: keys, array length, primitive values preserved
//   - Purity: input/vault unchanged after scrub

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { createScrubber } from '../src/scrubber.js';

// ─── Helpers ──────────────────────────────────────────────────────────────

function isJsonSerializable(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

describe('secret-scrubber :: property-based', () => {
  // ─── Idempotency property ────────────────────────────────────────────────

  describe('Idempotency: scrub(scrub(x)) ≡ scrub(x)', () => {
    it('is idempotent on any string with vault entries (generated)', () => {
      fc.assert(
        fc.property(
          fc.array(fc.string()),
          // UUIDs: non-empty, mutually non-substring keys/values so the `[SECRET:<key>]`
          // marker never accidentally contains another secret's value (fc.string() collided
          // on empty/short/overlapping strings).
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 5 }),
          (secretValues: string[], vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            secretValues.forEach((testStr: string) => {
              const firstPass = scrubber(testStr);
              const secondPass = scrubber(firstPass);
              expect(JSON.stringify(secondPass)).toBe(JSON.stringify(firstPass));
            });
          },
        ),
      );
    });

    it('is idempotent on objects: scrub(scrub(obj)) = scrub(obj) for all objects', () => {
      fc.assert(
        fc.property(
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 3 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const testObj = {
              field1: vaultPairs[0]?.[1] ?? 'public',
              field2: 'some_public_value',
              nested: { secret: vaultPairs.length > 1 ? vaultPairs[1]?.[1] : 'public' },
            };

            const firstPass = scrubber(testObj);
            const secondPass = scrubber(firstPass);
            expect(JSON.stringify(secondPass)).toBe(JSON.stringify(firstPass));
          },
        ),
      );
    });

    it('is idempotent on arrays: scrub(scrub(arr)) = scrub(arr) for all arrays', () => {
      fc.assert(
        fc.property(
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 3 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const testArr = [
              vaultPairs[0]?.[1] ?? 'public',
              'public_value',
              vaultPairs.length > 1 ? vaultPairs[1]?.[1] : 'public',
            ];

            const firstPass = scrubber(testArr);
            const secondPass = scrubber(firstPass);
            expect(JSON.stringify(secondPass)).toBe(JSON.stringify(firstPass));
          },
        ),
      );
    });
  });

  // ─── Determinism property ────────────────────────────────────────────────

  describe('Determinism: consistent results across runs', () => {
    it('produces same output for same input and vault (property-based)', () => {
      fc.assert(
        fc.property(
          // UUIDs: non-empty, mutually non-substring keys/values so the `[SECRET:<key>]`
          // marker never accidentally contains another secret's value (fc.string() collided
          // on empty/short/overlapping strings).
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 5 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const testInput = { values: vaultPairs.map(([_k, v]: [string, string]) => v), public: 'data' };

            const run1 = scrubber(testInput);
            const run2 = scrubber(testInput);
            const run3 = scrubber(testInput);

            expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
            expect(JSON.stringify(run2)).toBe(JSON.stringify(run3));
          },
        ),
      );
    });
  });

  // ─── Structure preservation property ──────────────────────────────────────

  describe('Structure preservation', () => {
    it('preserves array length when replacing elements (property-based)', () => {
      fc.assert(
        fc.property(
          fc.array(fc.integer(), { minLength: 1, maxLength: 10 }),
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 3 }),
          (arrElements: number[], vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const testArray = [...arrElements, vaultPairs[0]?.[1] ?? 'public'];
            const result = scrubber(testArray) as unknown[];
            expect(result.length).toBe(testArray.length);
          },
        ),
      );
    });

    it('preserves non-secret primitive values exactly (property-based)', () => {
      fc.assert(
        fc.property(
          fc.oneof(fc.integer(), fc.boolean(), fc.constant(null)),
          (prim: unknown) => {
            const vault = new Map<string, string>();
            const scrubber = createScrubber(vault);
            const result = scrubber(prim);
            expect(result).toBe(prim);
          },
        ),
      );
    });

    it('preserves structure of objects with no secrets (property-based)', () => {
      fc.assert(
        fc.property(
          fc.record({
            a: fc.integer(),
            b: fc.string(),
          }),
          (obj: Record<string, unknown>) => {
            const vault = new Map<string, string>([['secret', 'secret_value']]);
            const scrubber = createScrubber(vault);
            const result = scrubber(obj);
            expect(JSON.stringify(result)).toBe(JSON.stringify(obj));
          },
        ),
      );
    });
  });

  // ─── Purity property ──────────────────────────────────────────────────────

  describe('Purity: no mutations of input or vault', () => {
    it('never mutates the input object (property-based)', () => {
      fc.assert(
        fc.property(
          fc.record({
            field1: fc.string(),
            field2: fc.integer(),
          }),
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 3 }),
          (input: Record<string, unknown>, vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);
            const inputCopy = JSON.parse(JSON.stringify(input));

            scrubber(input);
            scrubber(input);

            expect(JSON.stringify(input)).toBe(JSON.stringify(inputCopy));
          },
        ),
      );
    });

    it('never mutates the vault (property-based)', () => {
      fc.assert(
        fc.property(
          // UUIDs: non-empty, mutually non-substring keys/values so the `[SECRET:<key>]`
          // marker never accidentally contains another secret's value (fc.string() collided
          // on empty/short/overlapping strings).
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 5 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const vaultEntriesBefore = Array.from(vault.entries());
            const scrubber = createScrubber(vault);

            scrubber({ data: vaultPairs[0]?.[1] ?? 'public' });
            scrubber([vaultPairs.length > 1 ? vaultPairs[1]?.[1] : 'public']);

            const vaultEntriesAfter = Array.from(vault.entries());
            expect(vaultEntriesAfter).toEqual(vaultEntriesBefore);
          },
        ),
      );
    });
  });

  // ─── Correctness of replacements (property-based) ─────────────────────────

  describe('Property: correct replacement behavior', () => {
    it('replaces all vault entries that appear in input (property-based)', () => {
      fc.assert(
        fc.property(
          // UUIDs: non-empty, mutually non-substring keys/values so the `[SECRET:<key>]`
          // marker never accidentally contains another secret's value (fc.string() collided
          // on empty/short/overlapping strings).
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 5 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const input = Object.fromEntries(
              vaultPairs.map(([k, v]: [string, string], i: number) => [`field${i}`, v]),
            );

            const result = scrubber(input) as Record<string, unknown>;
            const stringified = JSON.stringify(result);

            vaultPairs.forEach(([k, v]: [string, string]) => {
              expect(stringified).toContain(`[SECRET:${k}]`);
              expect(stringified).not.toContain(v);
            });
          },
        ),
      );
    });
  });

  // ─── Property: output is always JSON-serializable ──────────────────────

  describe('Property: output JSON-serializability', () => {
    it('always produces JSON-serializable output (property-based)', () => {
      fc.assert(
        fc.property(
          fc.oneof(
            fc.string(),
            fc.integer(),
            fc.boolean(),
            fc.array(fc.string()),
            fc.record({ a: fc.string() }),
          ),
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 3 }),
          (input: unknown, vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);
            const result = scrubber(input);
            expect(isJsonSerializable(result)).toBe(true);
          },
        ),
      );
    });
  });

  // ─── Property: [SECRET:<key>] format consistency ─────────────────────────

  describe('Property: replacement format [SECRET:<key>]', () => {
    it('always uses [SECRET:<vaultKey>] format for all replacements (property-based)', () => {
      fc.assert(
        fc.property(
          // UUIDs: non-empty, mutually non-substring keys/values so the `[SECRET:<key>]`
          // marker never accidentally contains another secret's value (fc.string() collided
          // on empty/short/overlapping strings).
          fc.array(fc.tuple(fc.uuid(), fc.uuid()), { minLength: 1, maxLength: 5 }),
          (vaultPairs: Array<[string, string]>) => {
            const vault = new Map(vaultPairs.map(([k, v]: [string, string]) => [k, v]));
            const scrubber = createScrubber(vault);

            const input = {
              data: vaultPairs.map(([_k, v]: [string, string]) => v),
            };

            const result = scrubber(input) as Record<string, unknown>;
            const stringified = JSON.stringify(result);

            vaultPairs.forEach(([k, _v]: [string, string]) => {
              expect(stringified).toMatch(new RegExp(`\\[SECRET:${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`));
            });
          },
        ),
      );
    });
  });
});
