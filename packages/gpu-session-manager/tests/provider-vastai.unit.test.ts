/**
 * @spec US-040 — provision a rented box (gpu-up) / status / teardown (gpu-down)
 * @spec BR-304 / DL-0021 #6 — reverse-tunnelled loopback endpoint
 * @verifies createVastAiProvider drives gpu-up/down/status via the injected exec seam (SR-3) and
 *           parses the instance-id + fixed loopback endpoint; Result-typed, never throws.
 */
import { describe, it, expect } from 'vitest';
import { ok, err, ErrorCode, isOk, isErr, type Result } from '@specker/contracts';
import { createVastAiProvider, type GpuExecFn } from '../src/provider/vastai.js';

const execOf = (map: Record<string, { stdout: string; exitCode: number }>): GpuExecFn => {
  return async (command: string): Promise<Result<{ stdout: string; exitCode: number }>> => {
    const key = command.split(/\s+/)[0] ?? command;
    const r = map[key];
    return r === undefined ? err(ErrorCode.INTERNAL, `no mock for ${command}`) : ok(r);
  };
};

describe('gpu-session-manager :: createVastAiProvider', () => {
  it('gpuUp parses the instance-id + returns the fixed loopback endpoint', async () => {
    const provider = createVastAiProvider({ exec: execOf({ 'gpu-up': { stdout: 'created instance_id: 4242 ok', exitCode: 0 } }) });
    const r = await provider.gpuUp({ provider: 'vast.ai', triggeredBy: 'manual' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.providerInstanceId).toBe('4242');
      expect(r.data.endpointUrl).toBe('http://127.0.0.1:11440/v1');
    }
  });

  it('gpuUp surfaces a non-zero exit as LLM_BACKEND_UNAVAILABLE', async () => {
    const provider = createVastAiProvider({ exec: execOf({ 'gpu-up': { stdout: 'no offers', exitCode: 1 } }) });
    const r = await provider.gpuUp({ provider: 'vast.ai', triggeredBy: 'manual' });
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.LLM_BACKEND_UNAVAILABLE);
  });

  it('gpuStatus is ready only when running AND the :11440 tunnel is up', async () => {
    const up = createVastAiProvider({ exec: execOf({ 'gpu-status': { stdout: 'state: running\ntunnel 127.0.0.1:11440 LISTEN', exitCode: 0 } }) });
    const down = createVastAiProvider({ exec: execOf({ 'gpu-status': { stdout: 'state: running\n(no tunnel)', exitCode: 0 } }) });
    const rUp = await up.gpuStatus('4242');
    const rDown = await down.gpuStatus('4242');
    expect(isOk(rUp) && rUp.data.ready).toBe(true);
    expect(isOk(rDown) && rDown.data.ready).toBe(false);
  });

  it('gpuDown returns ok on exit 0, err on non-zero', async () => {
    const okP = createVastAiProvider({ exec: execOf({ 'gpu-down': { stdout: 'destroyed', exitCode: 0 } }) });
    const badP = createVastAiProvider({ exec: execOf({ 'gpu-down': { stdout: 'fail', exitCode: 2 } }) });
    expect(isOk(await okP.gpuDown('4242'))).toBe(true);
    expect(isErr(await badP.gpuDown('4242'))).toBe(true);
  });
});
