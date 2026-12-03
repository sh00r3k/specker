import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';

/** A queued pipeline run (Cap 5.2.1). Kept minimal — the worker rebuilds deps from app config. */
export interface RunJob {
  runId: string;
  templateId: string;
  input: string;
  project: string;
}

export interface RunQueue {
  add(job: RunJob): Promise<void>;
  close(): Promise<void>;
}

const QUEUE_NAME = 'specker-runs';

/** Producer side — REST enqueues a run and returns 202 immediately (US-001 / api-openapi 202). */
export function createRunQueue(redisUrl: string): RunQueue {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue<RunJob>(QUEUE_NAME, { connection });
  return {
    async add(job) {
      await queue.add('run', job, { removeOnComplete: 1000, removeOnFail: 5000 });
    },
    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}

/** Consumer side — an in-process worker drains the queue (Cap 5.2.1: single-process by design). */
export function createRunWorker(
  redisUrl: string,
  processor: (job: RunJob) => Promise<void>,
  opts: { concurrency?: number; logger?: { warn(event: unknown): void } } = {},
): { close(): Promise<void> } {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const worker = new Worker<RunJob>(
    QUEUE_NAME,
    async (job: Job<RunJob>) => {
      await processor(job.data);
    },
    { connection, concurrency: opts.concurrency ?? 2 },
  );
  worker.on('failed', (job, err) => {
    opts.logger?.warn({ event: 'run.worker.failed', runId: job?.data.runId, reason: err.message });
  });
  return {
    async close() {
      await worker.close();
      await connection.quit();
    },
  };
}
