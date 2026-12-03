/**
 * @spec US-040 (docs/user-stories.md) — Batch pending on-gpu stages in one rented GPU session
 * @verifies `specker gpu run|status|stop|extend` CLI core (Cap 1.4) — usage/config validation and
 *           exit codes (api.md §9), with an injected fake GpuRuntime. Fully offline.
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, type Result, type GpuSession, type GpuSessionId } from '@specker/contracts';
import type { GpuRuntime } from '@specker/runtime';
import type { GpuSessionManager, PendingOnGpuStage } from '@specker/gpu-session-manager';
import { runCli, type CliIO } from '../src/cli.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111' as GpuSessionId;

const fakeSession = (over: Partial<GpuSession> = {}): GpuSession => ({
  id: SESSION_ID,
  provider: 'vast.ai',
  instanceFingerprint: {
    sshHostKeyFingerprint: 'SHA256:x',
    tlsCertFingerprintSha256: null,
    providerInstanceId: 'inst-1',
    capturedAt: new Date('2026-05-27T10:00:00Z'),
  },
  endpointUrl: 'http://127.0.0.1:11440/v1',
  triggeredBy: 'manual',
  status: 'active',
  startedAt: new Date('2026-05-27T09:00:00Z'),
  wallclockBudgetMs: 7_200_000,
  wallclockUsedMs: 600_000,
  stageRunsExecutedCount: 3,
  ...over,
});

function fakeManager(over: Partial<GpuSessionManager> = {}): GpuSessionManager {
  return {
    provision: vi.fn(async () => ok(SESSION_ID) as Result<GpuSessionId>),
    extend: vi.fn(async () => ok(undefined) as Result<void>),
    stop: vi.fn(async () => ok(undefined) as Result<void>),
    listActive: vi.fn(async () => ok([] as GpuSession[]) as Result<GpuSession[]>),
    getPendingOnGpuStages: vi.fn(async () => ok([] as PendingOnGpuStage[]) as Result<PendingOnGpuStage[]>),
    enqueueStage: vi.fn(async () => ok(undefined) as Result<void>),
    ...over,
  };
}

function makeIO(manager: GpuSessionManager): CliIO & { stdout: string[]; stderr: string[]; gpuRuntime: GpuRuntime } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const gpuRuntime: GpuRuntime = {
    manager,
    store: {} as GpuRuntime['store'],
    executeSession: vi.fn(async () => ok(0) as Result<number>),
    makeGpuRouting: () => ({ ephemeralMode: true }),
  };
  return {
    stdout,
    stderr,
    gpuRuntime,
    readFile: async () => '',
    out: (l) => stdout.push(l),
    err: (l) => stderr.push(l),
    logger: { warn: () => {} },
  };
}

const ENV: Record<string, string | undefined> = {};

describe('cli :: gpu', () => {
  it('gpu run → provisions a session, exit 0', async () => {
    const provision = vi.fn(async () => ok(SESSION_ID) as Result<GpuSessionId>);
    const io = makeIO(fakeManager({ provision }));
    const code = await runCli(['gpu', 'run', '--hours', '3'], ENV, io);
    expect(code).toBe(0);
    expect(provision).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'vast.ai', triggeredBy: 'manual', wallclockBudgetMs: 3 * 3_600_000 }),
    );
    expect(io.stdout.join('\n')).toContain('provisioned');
  });

  it('gpu run default budget = 2h when --hours omitted', async () => {
    const provision = vi.fn(async () => ok(SESSION_ID) as Result<GpuSessionId>);
    const io = makeIO(fakeManager({ provision }));
    expect(await runCli(['gpu', 'run'], ENV, io)).toBe(0);
    expect(provision).toHaveBeenCalledWith(expect.objectContaining({ wallclockBudgetMs: 2 * 3_600_000 }));
  });

  it('gpu run error → exit 1', async () => {
    const io = makeIO(fakeManager({ provision: vi.fn(async () => err(ErrorCode.INTERNAL, 'provider down')) }));
    expect(await runCli(['gpu', 'run'], ENV, io)).toBe(1);
    expect(io.stderr.join('\n')).toContain('provider down');
  });

  it('gpu status → prints active sessions + pending pool, exit 0', async () => {
    const io = makeIO(
      fakeManager({
        listActive: vi.fn(async () => ok([fakeSession()])),
        getPendingOnGpuStages: vi.fn(async () =>
          ok([
            {
              stageRunId: 'sr-1' as PendingOnGpuStage['stageRunId'],
              stageName: 'draft_fix',
              pipelineRunId: 'pr-1',
              queuedAt: new Date('2026-05-27T08:00:00Z'),
            },
          ]),
        ),
      }),
    );
    const code = await runCli(['gpu', 'status'], ENV, io);
    expect(code).toBe(0);
    const out = io.stdout.join('\n');
    expect(out).toContain(SESSION_ID);
    expect(out).toContain('active');
    expect(out).toContain('draft_fix');
  });

  it('gpu status with nothing → "(none)" twice, exit 0', async () => {
    const io = makeIO(fakeManager());
    expect(await runCli(['gpu', 'status'], ENV, io)).toBe(0);
    const out = io.stdout.join('\n');
    expect(out).toContain('active sessions: (none)');
    expect(out).toContain('pending on-gpu stages: (none)');
  });

  it('gpu stop <id> → manual_stop, exit 0', async () => {
    const stop = vi.fn(async () => ok(undefined) as Result<void>);
    const io = makeIO(fakeManager({ stop }));
    const code = await runCli(['gpu', 'stop', SESSION_ID], ENV, io);
    expect(code).toBe(0);
    expect(stop).toHaveBeenCalledWith(SESSION_ID, 'manual_stop');
    expect(io.stdout.join('\n')).toContain('stopped');
  });

  it('gpu stop without id → usage exit 4', async () => {
    const io = makeIO(fakeManager());
    expect(await runCli(['gpu', 'stop'], ENV, io)).toBe(4);
  });

  it('gpu stop with malformed id → exit 4', async () => {
    const io = makeIO(fakeManager());
    expect(await runCli(['gpu', 'stop', 'not-a-uuid'], ENV, io)).toBe(4);
    expect(io.stderr.join('\n')).toContain('invalid session id');
  });

  it('gpu extend <id> --hours 1 → exit 0', async () => {
    const extend = vi.fn(async () => ok(undefined) as Result<void>);
    const io = makeIO(fakeManager({ extend }));
    const code = await runCli(['gpu', 'extend', SESSION_ID, '--hours', '1'], ENV, io);
    expect(code).toBe(0);
    expect(extend).toHaveBeenCalledWith(SESSION_ID, 3_600_000);
  });

  it('gpu extend without --hours → usage exit 4', async () => {
    const io = makeIO(fakeManager());
    expect(await runCli(['gpu', 'extend', SESSION_ID], ENV, io)).toBe(4);
  });

  it('gpu (no subcommand) → usage exit 4', async () => {
    const io = makeIO(fakeManager());
    expect(await runCli(['gpu'], ENV, io)).toBe(4);
  });

  it('gpu run with no DATABASE_URL and no injected runtime → config exit 5', async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliIO = {
      readFile: async () => '',
      out: (l) => stdout.push(l),
      err: (l) => stderr.push(l),
      logger: { warn: () => {} },
    };
    expect(await runCli(['gpu', 'run'], {}, io)).toBe(5);
    expect(stderr.join('\n')).toContain('DATABASE_URL');
  });
});
