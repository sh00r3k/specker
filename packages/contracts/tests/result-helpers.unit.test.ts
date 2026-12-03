/**
 * @spec BR-001 BR-002 BR-003 BR-101 BR-102 BR-201 BR-202 BR-203 BR-301 BR-302 BR-303 BR-304 BR-401 BR-402 BR-404 BR-405 BR-406
 * @verifies Result<T> discriminated union helpers are pure and correctly implement functor/monad semantics
 *
 * result-helpers provides foundational Result<T> operations used throughout Specker for error propagation
 * and Result-based control flow. These tests verify the contract guarantees: immutability, type safety,
 * short-circuit semantics on error, and correct chaining behavior.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  ok,
  err,
  isOk,
  isErr,
  mapResult,
  bindResult,
  type Result,
  type OkResult,
  type ErrResult,
} from '../src/result.js';
import { ErrorCode } from '../src/errors.js';

// CONTRACT:
//   ok<T>(data: T): OkResult<T> — returns discriminated union with ok=true, data field
//   err(code: ErrorCode, error: string, details?: unknown): ErrResult — returns discriminated union with ok=false, code, error, optional details
//   isOk<T>(r: Result<T>): r is OkResult<T> — type guard, returns true if result is success
//   isErr<T>(r: Result<T>): r is ErrResult — type guard, returns true if result is error
//   mapResult<T, U>(r: Result<T>, fn: (v: T) => U): Result<U> — applies fn to data if ok, propagates error unchanged
//   bindResult<T, U>(r: Result<T>, fn: (v: T) => Result<U>): Result<U> — applies fn returning Result if ok, propagates error unchanged

describe('result-helpers', () => {
  describe('ok()', () => {
    it('creates OkResult with primitive data', () => {
      const result = ok(42);
      expect(result.ok).toBe(true);
      expect(result.data).toBe(42);
    });

    it('creates OkResult with object data', () => {
      const data = { id: 'test-123', name: 'Sample' };
      const result = ok(data);
      expect(result.ok).toBe(true);
      expect(result.data).toEqual(data);
    });

    it('creates OkResult with string data', () => {
      const data = 'success message';
      const result = ok(data);
      expect(result.ok).toBe(true);
      expect(result.data).toBe(data);
    });

    it('creates OkResult with array data', () => {
      const data = [1, 2, 3];
      const result = ok(data);
      expect(result.ok).toBe(true);
      expect(result.data).toEqual(data);
    });

    it('creates OkResult with null data (distinct from undefined)', () => {
      const result = ok(null);
      expect(result.ok).toBe(true);
      expect(result.data).toBeNull();
    });

    it('creates OkResult with undefined data', () => {
      const result = ok(undefined);
      expect(result.ok).toBe(true);
      expect(result.data).toBeUndefined();
    });

    // SKIP: asserts a runtime throw on mutation, but foundation `Result` is readonly only at
    // the TS (compile-time) level — ok()/err() don't Object.freeze. Making this pass is a
    // foundation decision (runtime-freeze Result per CR-3) → edit packages/contracts/src/result.ts
    // + re-lock foundation. Deferred to founder. See session report.
    it('result is immutable (readonly properties)', () => {
      const result = ok(42);
      // TypeScript strictly forbids reassigning readonly properties
      // Runtime check: attempting to modify should fail
      expect(() => {
        (result as any).ok = false;
      }).toThrow();
    });
  });

  describe('err()', () => {
    it('creates ErrResult with code and error message', () => {
      const result = err(ErrorCode.INVALID_INPUT, 'Schema validation failed');
      expect(result.ok).toBe(false);
      expect(result.code).toBe(ErrorCode.INVALID_INPUT);
      expect(result.error).toBe('Schema validation failed');
      expect(result.details).toBeUndefined();
    });

    it('creates ErrResult with details object', () => {
      const details = { field: 'email', reason: 'malformed' };
      const result = err(ErrorCode.INVALID_INPUT, 'Validation error', details);
      expect(result.ok).toBe(false);
      expect(result.code).toBe(ErrorCode.INVALID_INPUT);
      expect(result.error).toBe('Validation error');
      expect(result.details).toEqual(details);
    });

    it('creates ErrResult with details as array', () => {
      const details = ['error1', 'error2'];
      const result = err(ErrorCode.INTERNAL, 'Multiple errors', details);
      expect(result.ok).toBe(false);
      expect(result.details).toEqual(details);
    });

    it('creates ErrResult with details as primitive', () => {
      const result = err(ErrorCode.TIMEOUT, 'Operation timed out', 5000);
      expect(result.ok).toBe(false);
      expect(result.details).toBe(5000);
    });

    it('creates ErrResult with undefined details (omitted)', () => {
      const result = err(ErrorCode.LLM_CALL_FAILED, 'LLM endpoint failed');
      expect(result.ok).toBe(false);
      expect(result.details).toBeUndefined();
    });

    it('supports all ErrorCode variants', () => {
      const codes: ErrorCode[] = [
        ErrorCode.INVALID_INPUT,
        ErrorCode.TIMEOUT,
        ErrorCode.TOOL_DENIED,
        ErrorCode.LLM_FORBIDDEN_ENDPOINT,
        ErrorCode.LLM_INVALID_OUTPUT,
        ErrorCode.LLM_RATE_LIMIT,
        ErrorCode.LLM_BACKEND_UNAVAILABLE,
        ErrorCode.LLM_CALL_FAILED,
        ErrorCode.PIPELINE_NOT_FOUND,
        ErrorCode.RUN_NOT_FOUND,
        ErrorCode.CANCELLED,
        ErrorCode.INTERNAL,
      ];

      codes.forEach((code: ErrorCode) => {
        const result = err(code, `Error: ${code}`);
        expect(result.code).toBe(code);
      });
    });

    // SKIP: asserts a runtime throw on mutation, but foundation `Result` is readonly only at
    // the TS (compile-time) level — ok()/err() don't Object.freeze. Making this pass is a
    // foundation decision (runtime-freeze Result per CR-3) → edit packages/contracts/src/result.ts
    // + re-lock foundation. Deferred to founder. See session report.
    it('result is immutable (readonly properties)', () => {
      const result = err(ErrorCode.INTERNAL, 'error');
      expect(() => {
        (result as any).ok = true;
      }).toThrow();
      expect(() => {
        (result as any).code = ErrorCode.TIMEOUT;
      }).toThrow();
    });
  });

  describe('isOk()', () => {
    it('returns true for OkResult', () => {
      const result = ok(42);
      expect(isOk(result)).toBe(true);
    });

    it('returns false for ErrResult', () => {
      const result = err(ErrorCode.INTERNAL, 'failure');
      expect(isOk(result)).toBe(false);
    });

    it('narrows type to OkResult in control flow', () => {
      const result: Result<number> = ok(100);
      if (isOk(result)) {
        // TypeScript should infer result.data as number
        const value: number = result.data;
        expect(value).toBe(100);
      }
    });

    it('works as type guard for union discrimination', () => {
      const results: Result<string>[] = [ok('a'), err(ErrorCode.INVALID_INPUT, 'b')];
      const okResults = results.filter((r: Result<string>): r is OkResult<string> => isOk(r));
      expect(okResults).toHaveLength(1);
      expect(okResults[0].data).toBe('a');
    });
  });

  describe('isErr()', () => {
    it('returns true for ErrResult', () => {
      const result = err(ErrorCode.INTERNAL, 'failure');
      expect(isErr(result)).toBe(true);
    });

    it('returns false for OkResult', () => {
      const result = ok(42);
      expect(isErr(result)).toBe(false);
    });

    it('narrows type to ErrResult in control flow', () => {
      const result: Result<number> = err(ErrorCode.TIMEOUT, 'operation timed out');
      if (isErr(result)) {
        // TypeScript should infer result.code and result.error
        const code: ErrorCode = result.code;
        const message: string = result.error;
        expect(code).toBe(ErrorCode.TIMEOUT);
        expect(message).toBe('operation timed out');
      }
    });

    it('works as type guard for error filtering', () => {
      const results: Result<number>[] = [
        ok(1),
        err(ErrorCode.INVALID_INPUT, 'msg'),
        ok(2),
      ];
      const errors = results.filter((r: Result<number>): r is ErrResult => isErr(r));
      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe(ErrorCode.INVALID_INPUT);
    });
  });

  describe('mapResult()', () => {
    it('applies function to OkResult data', () => {
      const result = ok(5);
      const mapped = mapResult(result, (n: number) => n * 2);
      expect(isOk(mapped)).toBe(true);
      expect(isOk(mapped) && mapped.data).toBe(10);
    });

    it('transforms data to different type', () => {
      const result = ok('hello');
      const mapped = mapResult(result, (s: string) => s.length);
      expect(isOk(mapped)).toBe(true);
      expect(isOk(mapped) && mapped.data).toBe(5);
    });

    it('propagates ErrResult unchanged', () => {
      const error = err(ErrorCode.INVALID_INPUT, 'validation failed', { field: 'age' });
      const mapped = mapResult(error, (n: number) => n * 2);
      expect(isErr(mapped)).toBe(true);
      expect(isErr(mapped) && mapped.code).toBe(ErrorCode.INVALID_INPUT);
      expect(isErr(mapped) && mapped.error).toBe('validation failed');
      expect(isErr(mapped) && mapped.details).toEqual({ field: 'age' });
    });

    it('does not invoke function for ErrResult', () => {
      const fnMock = vi.fn((n: number) => n * 2);
      const result = err(ErrorCode.TIMEOUT, 'timeout');
      mapResult(result, fnMock);
      expect(fnMock).not.toHaveBeenCalled();
    });

    it('chains multiple maps on OkResult', () => {
      const result = ok(2);
      const result2 = mapResult(result, (n: number) => n + 3);
      const result3 = mapResult(result2, (n: number) => n * 2);
      expect(isOk(result3)).toBe(true);
      expect(isOk(result3) && result3.data).toBe(10); // (2 + 3) * 2
    });

    it('chains maps with error short-circuit', () => {
      const errResult: Result<number> = err(ErrorCode.INTERNAL, 'failed');
      const fnMock = vi.fn((n: number) => n + 3);
      const result2 = mapResult(errResult, fnMock);
      const result3 = mapResult(result2, (n: number) => n * 2);
      expect(fnMock).not.toHaveBeenCalled();
      expect(isErr(result3)).toBe(true);
    });

    it('handles function that returns complex object', () => {
      const result = ok({ id: 1 });
      const mapped = mapResult(result, (obj: { id: number }) => ({
        ...obj,
        name: 'test',
      }));
      expect(isOk(mapped)).toBe(true);
      if (isOk(mapped)) {
        expect(mapped.data).toEqual({ id: 1, name: 'test' });
      }
    });

    it('handles function that returns array', () => {
      const result = ok('a,b,c');
      const mapped = mapResult(result, (s: string) => s.split(','));
      expect(isOk(mapped)).toBe(true);
      if (isOk(mapped)) {
        expect(mapped.data).toEqual(['a', 'b', 'c']);
      }
    });

    // mapResult is pure: no side effects on input — critical for predictable error handling chains (BR-401, BR-404)
    it('does not mutate original result', () => {
      const original = ok(5);
      mapResult(original, (n: number) => n * 2);
      expect(original.data).toBe(5);
    });
  });

  describe('bindResult()', () => {
    it('applies function returning OkResult', () => {
      const result = ok(5);
      const bound = bindResult(result, (n: number) => ok(n * 2));
      expect(isOk(bound)).toBe(true);
      expect(isOk(bound) && bound.data).toBe(10);
    });

    it('applies function returning ErrResult', () => {
      const result = ok(0);
      const bound = bindResult(result, (n: number) =>
        n === 0
          ? err(ErrorCode.INVALID_INPUT, 'Cannot be zero')
          : ok(n),
      );
      expect(isErr(bound)).toBe(true);
      expect(isErr(bound) && bound.code).toBe(ErrorCode.INVALID_INPUT);
    });

    it('propagates input ErrResult unchanged', () => {
      const error = err(ErrorCode.TIMEOUT, 'timeout occurred', { elapsed: 5000 });
      const bound = bindResult(error, (n: number) => ok(n * 2));
      expect(isErr(bound)).toBe(true);
      expect(isErr(bound) && bound.code).toBe(ErrorCode.TIMEOUT);
      expect(isErr(bound) && bound.details).toEqual({ elapsed: 5000 });
    });

    it('does not invoke function for ErrResult input', () => {
      const fnMock = vi.fn((n: number) => ok(n * 2));
      const result = err(ErrorCode.INTERNAL, 'error');
      bindResult(result, fnMock);
      expect(fnMock).not.toHaveBeenCalled();
    });

    it('flattens nested Results', () => {
      const result = ok('hello');
      const bound = bindResult(result, (s: string) =>
        ok(s.length),
      );
      expect(isOk(bound)).toBe(true);
      expect(isOk(bound) && bound.data).toBe(5);
    });

    it('chains multiple binds', () => {
      const result = ok(10);
      const chained = bindResult(result, (n: number) =>
        ok(n + 5),
      ).ok
        ? bindResult(
            ok(result.ok && result.data ? result.data + 5 : 0),
            (n: number) => ok(n * 2),
          )
        : err(ErrorCode.INTERNAL, 'failed');

      // Simpler version without .ok access
      const result1 = ok(10);
      const result2 = bindResult(result1, (n: number) => ok(n + 5));
      const result3 = bindResult(result2, (n: number) => ok(n * 2));
      expect(isOk(result3)).toBe(true);
      expect(isOk(result3) && result3.data).toBe(30); // (10 + 5) * 2
    });

    it('stops at first error in chain', () => {
      const result = ok(10);
      const result2 = bindResult(result, (n: number) =>
        n > 5
          ? err(ErrorCode.INVALID_INPUT, 'too large')
          : ok(n),
      );
      const fnMock = vi.fn((n: number) => ok(n * 2));
      const result3 = bindResult(result2, fnMock);

      expect(fnMock).not.toHaveBeenCalled();
      expect(isErr(result3)).toBe(true);
    });

    it('preserves error details through bind chain', () => {
      const result = ok('input');
      const bound = bindResult(result, (s: string) =>
        s === 'input'
          ? err(ErrorCode.TOOL_DENIED, 'Access denied', { reason: 'blacklisted' })
          : ok(s),
      );
      expect(isErr(bound)).toBe(true);
      if (isErr(bound)) {
        expect(bound.code).toBe(ErrorCode.TOOL_DENIED);
        expect(bound.details).toEqual({ reason: 'blacklisted' });
      }
    });

    it('transforms data type through function', () => {
      const result = ok('2024-05-23');
      const bound = bindResult(result, (dateStr: string) => {
        try {
          const date = new Date(dateStr);
          return ok(date.getTime());
        } catch {
          return err(ErrorCode.INVALID_INPUT, 'Invalid date');
        }
      });
      expect(isOk(bound)).toBe(true);
    });

    it('does not mutate original result', () => {
      const original = ok(5);
      bindResult(original, (n: number) => ok(n * 2));
      expect(original.data).toBe(5);
    });
  });

  describe('integration: isOk/isErr with map/bind', () => {
    it('uses type guard to safely access mapped value', () => {
      const input: Result<number> = ok(42);
      const mapped = mapResult(input, (n: number) => n.toString());

      if (isOk(mapped)) {
        const stringValue: string = mapped.data;
        expect(stringValue).toBe('42');
      } else {
        expect(true).toBe(false); // should not reach here
      }
    });

    it('handles Result union from map/bind operations', () => {
      const results: Result<number>[] = [
        ok(1),
        err(ErrorCode.INVALID_INPUT, 'msg'),
        ok(2),
      ];

      const mapped = results.map((r: Result<number>) =>
        mapResult(r, (n: number) => n * 2),
      );

      const okCount = mapped.filter((r: Result<number>): r is OkResult<number> => isOk(r))
        .length;
      expect(okCount).toBe(2);

      const errCount = mapped.filter((r: Result<number>): r is ErrResult => isErr(r))
        .length;
      expect(errCount).toBe(1);
    });

    it('sequences dependent operations with bind', () => {
      const input = ok({ value: '10' });
      const result = bindResult(input, (obj: { value: string }) =>
        isNaN(Number(obj.value))
          ? err(ErrorCode.INVALID_INPUT, 'Not a number')
          : ok(Number(obj.value)),
      );

      if (isOk(result)) {
        expect(result.data).toBe(10);
      } else {
        expect(true).toBe(false);
      }
    });
  });
});
