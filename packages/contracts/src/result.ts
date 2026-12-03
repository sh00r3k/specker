import { type AppError, type ErrorCode } from './errors.js';

export type OkResult<T> = { readonly ok: true; readonly data: T };
export type ErrResult = { readonly ok: false } & AppError;

export type Result<T> = OkResult<T> | ErrResult;

export function ok<T>(data: T): OkResult<T> {
  return Object.freeze({ ok: true as const, data });
}

export function err(code: ErrorCode, error: string, details?: unknown): ErrResult {
  return details !== undefined
    ? Object.freeze({ ok: false as const, code, error, details })
    : Object.freeze({ ok: false as const, code, error });
}

export function isOk<T>(r: Result<T>): r is OkResult<T> {
  return r.ok;
}

export function isErr<T>(r: Result<T>): r is ErrResult {
  return !r.ok;
}

export function mapResult<T, U>(r: Result<T>, fn: (v: T) => U): Result<U> {
  if (r.ok) {
    return ok(fn(r.data));
  }
  return r;
}

export function bindResult<T, U>(r: Result<T>, fn: (v: T) => Result<U>): Result<U> {
  if (r.ok) {
    return fn(r.data);
  }
  return r;
}
