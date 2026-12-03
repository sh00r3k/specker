/**
 * @spec BR-407 — GpuSession lifecycle provisioning→active→draining→ended; sovereignty floor.
 * @verifies provision (gpuUp→fingerprint→allowlist.add→insert→watch), fingerprint-failure rollback,
 *           drain (→draining), teardown (gpu-down + allowlist.remove + unwatch + →ended).
 */
import { describe, it, expect, vi } from 'vitest';
import { ok, err, ErrorCode, isOk, isErr, type Result } from '@specker/contracts';
import type { GpuSession, GpuSessionFingerprint } from '@specker/contracts';
import type { Logger } from '@specker/observability';
import { createLifecycle } from '../src/lifecycle.js';
import type { Provider, FingerprintCapturer, GpuSessionStore, EphemeralAllowlist, BudgetMonitor } from '../src/types.js';

const fp: GpuSessionFingerprint = {
  sshHostKeyFingerprint: 'f'.repeat(64),
  tlsCertFingerprintSha256: null,
  providerInstanceId: '4242',
  capturedAt: new Date(0),
};
const logger = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;

function deps(over: {
  gpuUp?: () => Result<{ providerInstanceId: string; endpointUrl: string }>;
  capture?: () => Result<GpuSessionFingerprint>;
} = {}): {
  d: Parameters<typeof createLifecycle>[0];
  gpuDown: ReturnType<typeof vi.fn>;
  add: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  watch: ReturnType<typeof vi.fn>;
  unwatch: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
} {
  const gpuDown = vi.fn(async () => ok(undefined));
  const provider = {
    gpuUp: async () => (over.gpuUp ?? (() => ok({ providerInstanceId: '4242', endpointUrl: 'http://127.0.0.1:11440/v1' })))(),
    gpuDown,
    gpuStatus: async () => ok({ providerInstanceId: '4242', ready: true }),
  } as unknown as Provider;
  const fingerprint = { capture: async () => (over.capture ?? (() => ok(fp)))() } as unknown as FingerprintCapturer;
  const add = vi.fn(async () => ok(undefined));
  const remove = vi.fn(async () => ok(undefined));
  const insert = vi.fn(async () => ok('gs-x'));
  const update = vi.fn(async () => ok(undefined));
  const session = { instanceFingerprint: fp, status: 'active' } as unknown as GpuSession;
  const store = {
    insertSession: insert,
    getSession: async () => ok(session),
    updateSession: update,
  } as unknown as GpuSessionStore;
  const allowlist = { add, remove } as unknown as EphemeralAllowlist;
  const watch = vi.fn(async () => ok(undefined));
  const unwatch = vi.fn(async () => ok(undefined));
  const budgetMonitor = { watch, unwatch } as unknown as BudgetMonitor;
  return {
    d: { provider, fingerprint, store, allowlist, budgetMonitor, logger, now: () => new Date(0) },
    gpuDown, add, remove, insert, watch, unwatch, update,
  };
}

describe('gpu-session-manager :: createLifecycle', () => {
  it('provision: gpuUp→fingerprint→allowlist.add→insert→watch, returns a session id', async () => {
    const { d, add, insert, watch } = deps();
    const r = await createLifecycle(d).provision({ provider: 'vast.ai', triggeredBy: 'manual' });
    expect(isOk(r)).toBe(true);
    expect(add).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledOnce();
    expect(watch).toHaveBeenCalledOnce();
  });

  it('provision: gpuUp failure surfaces, no fingerprint/insert', async () => {
    const { d, insert } = deps({ gpuUp: () => err(ErrorCode.LLM_BACKEND_UNAVAILABLE, 'no offers') });
    expect(isErr(await createLifecycle(d).provision({ provider: 'vast.ai', triggeredBy: 'manual' }))).toBe(true);
    expect(insert).not.toHaveBeenCalled();
  });

  it('provision: fingerprint failure tears the box down (provider_failure)', async () => {
    const { d, gpuDown, insert } = deps({ capture: () => err(ErrorCode.INTERNAL, 'no host key') });
    const r = await createLifecycle(d).provision({ provider: 'vast.ai', triggeredBy: 'manual' });
    expect(isErr(r)).toBe(true);
    expect(gpuDown).toHaveBeenCalledOnce();
    expect(insert).not.toHaveBeenCalled();
  });

  it('drain marks the session draining', async () => {
    const { d, update } = deps();
    const r = await createLifecycle(d).drain('gs-1' as never, 'manual_stop');
    expect(isOk(r)).toBe(true);
    expect(update).toHaveBeenCalledWith('gs-1', expect.objectContaining({ status: 'draining' }));
  });

  it('teardown: gpu-down + allowlist.remove + unwatch + ended', async () => {
    const { d, gpuDown, remove, unwatch, update } = deps();
    const r = await createLifecycle(d).teardown('gs-1' as never, 'manual_stop');
    expect(isOk(r)).toBe(true);
    expect(gpuDown).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(unwatch).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith('gs-1', expect.objectContaining({ status: 'ended', terminationReason: 'manual_stop' }));
  });
});
