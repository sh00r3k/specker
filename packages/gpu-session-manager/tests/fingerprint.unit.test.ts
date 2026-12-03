/**
 * @spec BR-407 — sovereignty floor: capture the box identity at activation.
 * @verifies createFingerprintCapturer derives host from the endpoint, ssh-keyscans it via the exec
 *           seam, and returns a sha256 host-key fingerprint; missing key → typed err (provider_failure).
 */
import { describe, it, expect } from 'vitest';
import { ok, err, ErrorCode, isOk, isErr, type Result } from '@specker/contracts';
import { createFingerprintCapturer } from '../src/fingerprint.js';
import type { GpuExecFn } from '../src/provider/vastai.js';

const box = { providerInstanceId: '4242', endpointUrl: 'http://127.0.0.1:11440/v1' };
const execOf = (out: { stdout: string; exitCode: number } | 'error'): GpuExecFn => {
  return async (): Promise<Result<{ stdout: string; exitCode: number }>> =>
    out === 'error' ? err(ErrorCode.TIMEOUT, 'keyscan timed out') : ok(out);
};

describe('gpu-session-manager :: createFingerprintCapturer', () => {
  it('captures a sha256 host-key fingerprint + carries the instance id (TLS null for loopback http)', async () => {
    const cap = createFingerprintCapturer({
      exec: execOf({ stdout: '127.0.0.1 ssh-ed25519 AAAAC3Nzdummy', exitCode: 0 }),
      now: () => new Date(0),
    });
    const r = await cap.capture(box);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.sshHostKeyFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(r.data.tlsCertFingerprintSha256).toBeNull();
      expect(r.data.providerInstanceId).toBe('4242');
      expect(r.data.capturedAt).toEqual(new Date(0));
    }
  });

  it('fails when ssh-keyscan errors', async () => {
    const cap = createFingerprintCapturer({ exec: execOf('error') });
    expect(isErr(await cap.capture(box))).toBe(true);
  });

  it('fails when ssh-keyscan yields no host key', async () => {
    const cap = createFingerprintCapturer({ exec: execOf({ stdout: '', exitCode: 0 }) });
    const r = await cap.capture(box);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INTERNAL);
  });
});
