// § gpu context (Wave 2, DL-0021) — GpuSession
// Spec: docs/domain-model.md § "Entities — gpu context (Wave 2)"
// BR-301 BR-304 BR-305 BR-407 BR-408 / US-040 / Cap 1.4

import { z } from 'zod';

import { GpuSessionIdSchema } from '../ids.js';
import {
  GpuSessionStatusSchema,
  GpuTerminationReasonSchema,
  GpuTriggeredBySchema,
} from '../enums.js';
import { GpuSessionFingerprintSchema } from '../value-objects.js';

// § GpuSession — docs/domain-model.md#entity-gpusession
// One rented GPU rental cycle: provisioning → active → draining → ended (terminal, immutable).
// provider: vast.ai initially (DL-0021 Locked answer #5); 'self-hosted inference' for Wave 1 own-rig.
// activatedAt: set when the box answers + BR-301/BR-304 guards pass + fingerprint captured.
// wallclockBudgetMs: hard cap (GPU_SESSION_MAX_HOURS × 3600000); BR-408 drains at 90%, kills at 100%.
export const GpuSessionSchema = z.object({
  id: GpuSessionIdSchema,
  provider: z.string().min(1),
  instanceFingerprint: GpuSessionFingerprintSchema,
  endpointUrl: z.string().min(1),
  triggeredBy: GpuTriggeredBySchema,
  triggerActor: z.string().optional(),
  status: GpuSessionStatusSchema,
  startedAt: z.date(),
  activatedAt: z.date().optional(),
  drainingStartedAt: z.date().optional(),
  endedAt: z.date().optional(),
  wallclockBudgetMs: z.number().int().positive(),
  wallclockUsedMs: z.number().int().min(0).optional(),
  stageRunsExecutedCount: z.number().int().min(0).optional(),
  terminationReason: GpuTerminationReasonSchema.optional(),
});
export type GpuSession = z.infer<typeof GpuSessionSchema>;
