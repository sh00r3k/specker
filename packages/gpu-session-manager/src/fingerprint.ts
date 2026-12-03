import { createHash } from 'node:crypto';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { GpuSessionFingerprint } from '@specker/contracts';
import type { FingerprintCapturer, ProvisionedBox } from './types.js';
import type { GpuExecFn } from './provider/vastai.js';

export interface FingerprintCapturerDeps {
  readonly exec: GpuExecFn;
  readonly now?: () => Date;
}

/** Extract `host[:port]` from an endpoint URL; loopback ports are tunnelled, so the keyscan target is
 * the local tunnel host. Returns null if unparseable. */
function endpointHost(endpointUrl: string): { host: string; port: string } | null {
  try {
    const u = new URL(endpointUrl);
    return { host: u.hostname, port: u.port === '' ? '22' : u.port };
  } catch {
    return null;
  }
}

/**
 * Capture the immutable identity of a rented box at activation (BR-407 sovereignty floor): the SSH
 * host-key fingerprint (sha256 of the keyscan output), the TLS cert sha256 (null for a loopback http
 * tunnel — no TLS to pin), and the provider instance-id. Audit + compliance ground truth, kept forever.
 * If the host key cannot be obtained the caller fails the session to `provider_failure`.
 */
export function createFingerprintCapturer(deps: FingerprintCapturerDeps): FingerprintCapturer {
  const now = deps.now ?? ((): Date => new Date());

  return {
    async capture(box: ProvisionedBox): Promise<Result<GpuSessionFingerprint>> {
      const parsed = endpointHost(box.endpointUrl);
      if (parsed === null) {
        return err(ErrorCode.INTERNAL, `fingerprint capture failed: unparseable endpoint '${box.endpointUrl}'`);
      }
      const scan = await deps.exec(`ssh-keyscan -p ${parsed.port} ${parsed.host}`);
      if (!scan.ok) {
        return err(ErrorCode.INTERNAL, `fingerprint capture failed: ssh-keyscan errored: ${scan.error}`);
      }
      const keyMaterial = scan.data.stdout.trim();
      if (scan.data.exitCode !== 0 || keyMaterial === '') {
        return err(
          ErrorCode.INTERNAL,
          `fingerprint capture failed: ssh-keyscan exit ${scan.data.exitCode}, no host key for ${parsed.host}`,
        );
      }
      const sshHostKeyFingerprint = createHash('sha256').update(keyMaterial).digest('hex');
      // MVP: the rented endpoint is a loopback http tunnel (manual §1: plain http over the
      // SSH-encrypted reverse tunnel) → there is no TLS cert to pin. Wave 2+ session-scoped TLS would
      // probe + sha256 the cert here.
      return ok({
        sshHostKeyFingerprint,
        tlsCertFingerprintSha256: null,
        providerInstanceId: box.providerInstanceId,
        capturedAt: now(),
      });
    },
  };
}
