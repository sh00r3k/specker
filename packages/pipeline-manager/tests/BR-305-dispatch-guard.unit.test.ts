/**
 * @spec BR-305 (docs/business-rules.md)
 * @spec US-040 (docs/user-stories.md) — NDA project rejects / routes on-gpu dispatch
 * @verifies Sovereignty dispatch-guard: allowsRentedGpu=false + on-gpu stage + no self-hosted inference
 *           → RENTED_GPU_NOT_ALLOWED (no run created); self-hosted inference available → ok;
 *           allowsRentedGpu=true → ok; off-gpu-only template → ok regardless of policy;
 *           a pipeline.dispatch_rejected{reason:'rented_gpu_policy'} is emitted on rejection.
 * @logs pipeline.dispatch_rejected
 */
import { describe, it, expect, vi } from 'vitest';
import { ErrorCode, isErr, isOk, type StageDefinition, type TemplateId } from '@specker/contracts';

import {
  createDispatchGuard,
  checkRentedGpuPolicy,
  RENTED_GPU_POLICY_REASON,
  type DispatchGuardTemplate,
} from '../src/dispatch-guard.js';

const tid = (s: string): TemplateId => s as unknown as TemplateId;

const stage = (executionMode: StageDefinition['executionMode']): Pick<StageDefinition, 'executionMode'> => ({
  executionMode,
});

const template = (
  id: string,
  modes: StageDefinition['executionMode'][],
): DispatchGuardTemplate => ({ id: tid(id), stages: modes.map(stage) });

const onGpuTemplate = template('review-fix-deploy', ['off-gpu', 'on-gpu', 'off-gpu']);
const offGpuOnly = template('gather-only', ['off-gpu', 'off-gpu']);

describe('pipeline-manager :: checkRentedGpuPolicy (pure)', () => {
  it('rejects: rented forbidden + on-gpu stage + no self-hosted inference', () => {
    const r = checkRentedGpuPolicy({ allowsRentedGpu: false }, onGpuTemplate, false);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.code).toBe(ErrorCode.RENTED_GPU_NOT_ALLOWED);
      expect(r.details).toEqual({
        templateId: onGpuTemplate.id,
        reason: RENTED_GPU_POLICY_REASON,
      });
    }
  });

  it('allows: rented forbidden + on-gpu stage BUT self-hosted inference available (routes to self-hosted inference)', () => {
    const r = checkRentedGpuPolicy({ allowsRentedGpu: false }, onGpuTemplate, true);
    expect(isOk(r)).toBe(true);
  });

  it('allows: rented forbidden but template is off-gpu only', () => {
    expect(isOk(checkRentedGpuPolicy({ allowsRentedGpu: false }, offGpuOnly, false))).toBe(true);
  });

  it('allows: rented permitted (default), on-gpu stage, no self-hosted inference', () => {
    expect(isOk(checkRentedGpuPolicy({ allowsRentedGpu: true }, onGpuTemplate, false))).toBe(true);
  });

  it('allows: rented permitted, off-gpu only', () => {
    expect(isOk(checkRentedGpuPolicy({ allowsRentedGpu: true }, offGpuOnly, true))).toBe(true);
  });
});

describe('pipeline-manager :: createDispatchGuard (with rejection sink)', () => {
  it('emits pipeline.dispatch_rejected with rented_gpu_policy reason on rejection', () => {
    const rejected = vi.fn();
    const guard = createDispatchGuard({ onRejection: { rejected } });

    const r = guard.check({ allowsRentedGpu: false }, onGpuTemplate, false);

    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.RENTED_GPU_NOT_ALLOWED);
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(rejected).toHaveBeenCalledWith({
      templateId: onGpuTemplate.id,
      reason: 'rented_gpu_policy',
    });
  });

  it('does NOT emit on an allowed dispatch (self-hosted inference available)', () => {
    const rejected = vi.fn();
    const guard = createDispatchGuard({ onRejection: { rejected } });
    const r = guard.check({ allowsRentedGpu: false }, onGpuTemplate, true);
    expect(isOk(r)).toBe(true);
    expect(rejected).not.toHaveBeenCalled();
  });

  it('does NOT emit on an allowed dispatch (rented permitted)', () => {
    const rejected = vi.fn();
    const guard = createDispatchGuard({ onRejection: { rejected } });
    expect(isOk(guard.check({ allowsRentedGpu: true }, onGpuTemplate, false))).toBe(true);
    expect(rejected).not.toHaveBeenCalled();
  });

  it('works without a sink (silent) and still returns the typed error', () => {
    const guard = createDispatchGuard();
    const r = guard.check({ allowsRentedGpu: false }, onGpuTemplate, false);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.RENTED_GPU_NOT_ALLOWED);
  });
});
