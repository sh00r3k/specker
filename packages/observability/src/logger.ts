import pino, { type DestinationStream, type Level } from 'pino';
import type { LogEvent } from '@specker/contracts';

/**
 * Structured logger (CR-6: no console.* — DI'd pino). Every entry carries a closed-taxonomy
 * `event` field (verification.md §2). This is the always-on instrumentation sink (LR-5);
 * shipping spans to an OTLP collector is opt-in and separate (DL-0008).
 */
export interface Logger {
  info(event: LogEvent, msg?: string): void;
  warn(event: LogEvent, msg?: string): void;
  error(event: LogEvent, msg?: string, err?: Error): void;
}

export interface CreateLoggerOpts {
  level?: Level;
  /** Override the output stream (e.g. a JSONL file or a capture buffer in tests). */
  stream?: DestinationStream;
}

export function createLogger(opts: CreateLoggerOpts = {}): Logger {
  const base =
    opts.stream !== undefined
      ? pino({ level: opts.level ?? 'info' }, opts.stream)
      : pino({ level: opts.level ?? 'info' });
  return {
    info: (event, msg) => base.info({ ...event }, msg),
    warn: (event, msg) => base.warn({ ...event }, msg),
    error: (event, msg, err) => base.error({ ...event, err }, msg),
  };
}

/**
 * Adapt a Logger to the loose `{ warn(event: unknown) }` sink the harness/runner accept (they
 * emit already-shaped taxonomy objects like `{ event: 'tool.denied', ... }`).
 */
export function toWarnSink(logger: Logger): { warn(event: unknown): void } {
  return { warn: (event) => logger.warn(event as LogEvent) };
}
