import { z } from 'zod';

import { AcceptanceGateClassSchema } from './enums.js';

export const RetryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1),   // BR-003: >= 1
  backoffMs: z.number().int().min(0),
  backoffMultiplier: z.number().min(1),
});
export type RetryPolicy = Readonly<z.infer<typeof RetryPolicySchema>>;

export const LlmUsageSchema = z.object({
  promptTokens: z.number().int().min(1),     // BR-302: > 0 always
  completionTokens: z.number().int().min(0),
  latencyMs: z.number().int().min(0),
});
export type LlmUsage = Readonly<z.infer<typeof LlmUsageSchema>>;

// Opaque reference to a vault entry — never holds the plaintext value (BR-203)
export const SecretRefSchema = z.object({
  vaultKey: z.string().min(1),
});
export type SecretRef = Readonly<z.infer<typeof SecretRefSchema>>;

export const JsonSchemaRefSchema = z.object({
  schemaId: z.string().min(1),
});
export type JsonSchemaRef = Readonly<z.infer<typeof JsonSchemaRefSchema>>;

// Wave 2 (DL-0021): immutable identity snapshot of a rented GPU box, captured on entry into
// `active`. Audit + compliance ground truth (BR-407 sovereignty floor) — kept forever.
export const GpuSessionFingerprintSchema = z.object({
  sshHostKeyFingerprint: z.string().min(1),
  tlsCertFingerprintSha256: z.string().nullable(),
  providerInstanceId: z.string().min(1),
  capturedAt: z.date(),
});
export type GpuSessionFingerprint = Readonly<z.infer<typeof GpuSessionFingerprintSchema>>;

// ADR-0017: one entry of a capsule's inputDigest — (sourceRef, sha256) over a frozen artifact.
// A zero-LLM staleness gate is a comparison of these at dispatch time.
export const InputDigestEntrySchema = z.object({
  sourceRef: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'must be a sha256 hex string (64 chars)'),
});
export type InputDigestEntry = Readonly<z.infer<typeof InputDigestEntrySchema>>;

// ADR-0017: one acceptance gate carried in a capsule's input. deterministic gates drive in-window
// auto-retry; deferred gates are evaluated off-GPU (DL-0017 decide-then-gate).
export const AcceptanceGateSchema = z.object({
  id: z.string().min(1),
  gateClass: AcceptanceGateClassSchema,
  tool: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
});
export type AcceptanceGate = Readonly<z.infer<typeof AcceptanceGateSchema>>;
