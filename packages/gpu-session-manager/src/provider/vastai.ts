import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { Provider, ProvisionOpts, ProvisionedBox, ProviderStatus } from '../types.js';

export type GpuExecFn = (command: string) => Promise<Result<{ stdout: string; exitCode: number }>>;

export interface VastAiProviderDeps {
  readonly exec: GpuExecFn;
  readonly now?: () => Date;
}

/** Loopback API endpoint made available by the operator-provided GPU helper commands. */
const VASTAI_ENDPOINT_URL = 'http://127.0.0.1:11440/v1';

/** Best-effort parse of the vast.ai instance id from `gpu-up` / `gpu-status` output or its state file
 * line (`instance_id: <number>`). Falls back to a scan for a standalone numeric id, then `'unknown'`. */
function parseInstanceId(stdout: string): string {
  const labelled = /instance[_\s-]?id["':=\s]+([0-9]{4,})/i.exec(stdout);
  if (labelled?.[1] !== undefined) return labelled[1];
  const bareNumeric = /\b([0-9]{6,})\b/.exec(stdout);
  return bareNumeric?.[1] ?? 'unknown';
}

/**
 * Vast.ai provider adapter. Invokes the operator-provided
 * `gpu-up` / `gpu-down` / `gpu-status` shell tools through the injected exec seam. Result-typed,
 * never throws (CR-4).
 */
export function createVastAiProvider(deps: VastAiProviderDeps): Provider {
  const { exec } = deps;

  return {
    async gpuUp(opts: ProvisionOpts): Promise<Result<ProvisionedBox>> {
      void opts; // MVP: gpu-up takes its config from env/defaults; opts reserved.
      const res = await exec('gpu-up');
      if (!res.ok) return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `gpu-up failed to run: ${res.error}`);
      if (res.data.exitCode !== 0) {
        return err(
          ErrorCode.LLM_BACKEND_UNAVAILABLE,
          `gpu-up exited ${res.data.exitCode}: ${res.data.stdout.slice(-400)}`,
        );
      }
      return ok({ providerInstanceId: parseInstanceId(res.data.stdout), endpointUrl: VASTAI_ENDPOINT_URL });
    },

    async gpuDown(providerInstanceId: string): Promise<Result<void>> {
      const res = await exec('gpu-down');
      if (!res.ok) return err(ErrorCode.INTERNAL, `gpu-down failed to run for ${providerInstanceId}: ${res.error}`);
      if (res.data.exitCode !== 0) {
        return err(ErrorCode.INTERNAL, `gpu-down exited ${res.data.exitCode} for ${providerInstanceId}`);
      }
      return ok(undefined);
    },

    async gpuStatus(providerInstanceId: string): Promise<Result<ProviderStatus>> {
      const res = await exec('gpu-status');
      if (!res.ok) return err(ErrorCode.LLM_BACKEND_UNAVAILABLE, `gpu-status failed to run: ${res.error}`);
      if (res.data.exitCode !== 0) {
        return ok({ providerInstanceId, ready: false, detail: `gpu-status exited ${res.data.exitCode}` });
      }
      const out = res.data.stdout;
      // Ready iff the instance is running AND the reverse tunnel on :11440 is listening.
      const running = /\brunning\b/i.test(out);
      const tunnelUp = /127\.0\.0\.1:11440/.test(out);
      const ready = running && tunnelUp;
      return ok({
        providerInstanceId,
        ready,
        detail: ready ? 'running, tunnel up' : `running=${running} tunnel=${tunnelUp}`,
      });
    },
  };
}
