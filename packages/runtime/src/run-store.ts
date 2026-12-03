import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { CapturedLlmCall, CapturedToolInvocation } from './telemetry.js';

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/**
 * Map a runner outcome to the persisted {@link RunStatus}. BR-407: a `suspended` pipeline is still
 * `running` — it is durably waiting for a GpuSession, and that wait is excluded from the BR-401
 * cumulative budget. `suspended` is a runner-level outcome, never a persisted status.
 */
export function pipelineStatusToRunStatus(status: 'succeeded' | 'failed' | 'suspended'): RunStatus {
  return status === 'suspended' ? 'running' : status;
}

/** A persisted pipeline run (US-001). JSONL flavor per DL-0008 (no mandatory Postgres). */
export interface RunRecord {
  runId: string;
  templateId: string;
  status: RunStatus;
  startedAt: string;
  /** Empty until the run reaches a terminal state. */
  finishedAt: string;
  stages: Array<{ name: string; status: string; attempts: number }>;
  /** Per-call telemetry (BR-302) — optional so older records / minimal callers still parse. */
  llmCalls?: CapturedLlmCall[];
  toolInvocations?: CapturedToolInvocation[];
}

/** Lifecycle transition for async dispatch (queued → running → terminal) — no stages/telemetry. */
export interface RunStatusPatch {
  runId: string;
  templateId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
}

export interface RunStore {
  save(record: RunRecord): Promise<Result<void>>;
  /** Insert-or-update just the run's lifecycle status (Cap 5.2.1 async dispatch). */
  upsertStatus(patch: RunStatusPatch): Promise<Result<void>>;
  get(runId: string): Promise<Result<RunRecord | undefined>>;
  list(): Promise<Result<RunRecord[]>>;
}

/** In-process store (tests / a long-running agent). */
export function createMemoryRunStore(): RunStore {
  const runs = new Map<string, RunRecord>();
  return {
    async save(r) {
      runs.set(r.runId, r);
      return ok(undefined);
    },
    async upsertStatus(p) {
      const prev = runs.get(p.runId);
      runs.set(p.runId, {
        runId: p.runId,
        templateId: p.templateId,
        status: p.status,
        startedAt: p.startedAt,
        finishedAt: p.finishedAt ?? prev?.finishedAt ?? '',
        stages: prev?.stages ?? [],
        ...(prev?.llmCalls !== undefined ? { llmCalls: prev.llmCalls } : {}),
        ...(prev?.toolInvocations !== undefined ? { toolInvocations: prev.toolInvocations } : {}),
      });
      return ok(undefined);
    },
    async get(id) {
      return ok(runs.get(id));
    },
    async list() {
      return ok([...runs.values()]);
    },
  };
}

/** Append-only JSONL store on disk — survives across one-shot CLI invocations (`specker trace`). */
export function createJsonlRunStore(filePath: string): RunStore {
  async function readAll(): Promise<Result<RunRecord[]>> {
    try {
      const text = await readFile(filePath, 'utf8').catch(() => '');
      const records = text
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as RunRecord);
      return ok(records);
    } catch (e) {
      return err(ErrorCode.INTERNAL, `run-store read failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function append(r: RunRecord): Promise<Result<void>> {
    try {
      await mkdir(dirname(filePath), { recursive: true });
      await appendFile(filePath, `${JSON.stringify(r)}\n`, 'utf8');
      return ok(undefined);
    } catch (e) {
      return err(ErrorCode.INTERNAL, `run-store save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return {
    save: append,
    async upsertStatus(p) {
      // Append a lifecycle-only record; get/list resolve last-write-wins per runId.
      return append({
        runId: p.runId,
        templateId: p.templateId,
        status: p.status,
        startedAt: p.startedAt,
        finishedAt: p.finishedAt ?? '',
        stages: [],
      });
    },
    async get(id) {
      const all = await readAll();
      if (!all.ok) return all;
      // last write wins (records are append-only)
      const found = [...all.data].reverse().find((r) => r.runId === id);
      return ok(found);
    },
    async list() {
      const all = await readAll();
      if (!all.ok) return all;
      // Dedup by runId, keeping the last write (append-only ⇒ later entry is newer).
      const byId = new Map<string, RunRecord>();
      for (const r of all.data) byId.set(r.runId, r);
      return ok([...byId.values()]);
    },
  };
}
