// § tools context — ToolDefinition, ToolInvocation
// Spec: docs/domain-model.md, contracts-extracted.yaml § tools
// BR-201 BR-202 BR-203 BR-402 BR-405 BR-406 / US-008

import { z } from 'zod';

import {
  RunIdSchema,
  StageRunIdSchema,
  ToolInvocationIdSchema,
} from '../ids.js';
import { SandboxLevelSchema, ToolInvocationStatusSchema } from '../enums.js';
import { JsonSchemaSchema } from './pipeline.js';

// private
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be a sha256 hex string (64 chars)');

// § ToolDefinition — docs/domain-model.md#entity-tooldefinition-registry-level-not-persisted
// BR-201: denyPatterns extends but NEVER overrides the hard-coded deny list
// BR-405 BR-406: sideEffecting=true → harness requires dedup-key before retry; subject to circuit breaker
// persistence: not_persisted — lives in code/config only
export const ToolDefinitionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  inputSchema: JsonSchemaSchema,
  outputSchema: JsonSchemaSchema,
  denyPatterns: z.array(z.string()),
  timeoutMs: z.number().int().positive(),
  requiresWorkspace: z.boolean(),
  sandboxLevel: SandboxLevelSchema,
  // ADR-0011 (accepted 2026-05-23): true = mutating tool (git push, ssh_exec, deploy, webhook).
  // Harness never blind-retries a sideEffecting tool without a dedup-key (BR-405).
  sideEffecting: z.boolean(),
});
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

// § ToolInvocation — docs/domain-model.md#entity-toolinvocation
// BR-203: input is scrubbed — vault values replaced with [SECRET:<vaultKey>] before persist
// BR-202: denied_pending_override = blocked by deny pattern, awaiting human approval (non-persistent, scoped to run)
// BR-402: tool killed on pipeline cancel → status=failed, failureReason=cancelled (no separate cancelled status)
// Invariant: denyReason must be present when status ∈ {denied, denied_pending_override}
export const ToolInvocationSchema = z
  .object({
    id: ToolInvocationIdSchema,
    pipelineRunId: RunIdSchema,
    stageRunId: StageRunIdSchema,
    toolId: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
    outputHash: Sha256HexSchema,
    status: ToolInvocationStatusSchema,
    failureReason: z.string().optional(),
    denyReason: z.string().optional(),
    overrideGranted: z.boolean(),
    durationMs: z.number().int().min(0),
    startedAt: z.date(),
  })
  .superRefine((inv, ctx) => {
    if (
      (inv.status === 'denied' || inv.status === 'denied_pending_override') &&
      !inv.denyReason
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'denyReason is required when status is denied or denied_pending_override',
        path: ['denyReason'],
      });
    }
  });
export type ToolInvocation = z.infer<typeof ToolInvocationSchema>;
