import { createHash } from 'node:crypto';
import { ok, type Result } from '@specker/contracts';
import type { StageRunId, InputDigestEntry, AcceptanceGate } from '@specker/contracts';
import type { CapsuleFreezer, FrozenCapsule, StalenessResult } from './types.js';

/** What the off-GPU context assembler yields for a stage at freeze time: the serialized input, the
 * source artifacts the digest is computed over, and the stage's acceptance gates (ADR-0017). */
export interface AssembledStageContext {
  readonly input: unknown;
  readonly sources: ReadonlyArray<{ readonly sourceRef: string; readonly content: string }>;
  readonly acceptance: ReadonlyArray<AcceptanceGate>;
}

export interface CapsuleFreezerDeps {
  /** Assemble a stage's context OFF-GPU (backed by ContextAssembler in the composition). */
  readonly assembleContext: (stageRunId: StageRunId) => Promise<Result<AssembledStageContext>>;
  /** Load the digest frozen onto `stage_runs.input_digest`, or null if the stage was never frozen. */
  readonly loadFrozenDigest: (stageRunId: StageRunId) => Promise<Result<readonly InputDigestEntry[] | null>>;
  readonly hash?: (s: string) => string;
}

const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Eager work-capsule freeze (ADR-0017). `freeze` assembles context off-GPU and digests every source
 * artifact; the caller persists the result onto the StageRun. `checkStaleness` re-assembles, recomputes
 * the digest, and compares it to the frozen one — a cheap, zero-LLM drift gate run at dispatch. Bounded
 * guarantee: it catches input *drift* (a source changed / appeared / disappeared), not semantic
 * correctness. Pure given the injected `assembleContext` / `loadFrozenDigest`; never throws (CR-4).
 */
export function createCapsuleFreezer(deps: CapsuleFreezerDeps): CapsuleFreezer {
  const hash = deps.hash ?? sha256Hex;

  return {
    async freeze(stageRunId: StageRunId): Promise<Result<FrozenCapsule>> {
      const assembled = await deps.assembleContext(stageRunId);
      if (!assembled.ok) return assembled;
      const inputDigest: InputDigestEntry[] = assembled.data.sources.map((s) => ({
        sourceRef: s.sourceRef,
        sha256: hash(s.content),
      }));
      return ok({
        stageRunId,
        input: assembled.data.input,
        inputDigest,
        acceptance: [...assembled.data.acceptance],
      });
    },

    async checkStaleness(stageRunId: StageRunId): Promise<Result<StalenessResult>> {
      const frozen = await deps.loadFrozenDigest(stageRunId);
      if (!frozen.ok) return frozen;
      if (frozen.data === null) {
        // Not frozen yet → not eligible to dispatch; surface as stale so the caller (re)freezes.
        return ok({ fresh: false, staleSources: ['<not-frozen>'] });
      }
      const current = await deps.assembleContext(stageRunId);
      if (!current.ok) {
        // Sources no longer resolvable → definitely stale (e.g. a file was deleted).
        return ok({ fresh: false, staleSources: ['<unresolvable-sources>'] });
      }
      const frozenByRef = new Map(frozen.data.map((e) => [e.sourceRef, e.sha256]));
      const currentByRef = new Map(current.data.sources.map((s) => [s.sourceRef, hash(s.content)]));
      const stale = new Set<string>();
      for (const [ref, sha] of frozenByRef) {
        if (currentByRef.get(ref) !== sha) stale.add(ref); // changed or removed
      }
      for (const ref of currentByRef.keys()) {
        if (!frozenByRef.has(ref)) stale.add(ref); // newly appeared
      }
      const staleSources = [...stale];
      return ok({ fresh: staleSources.length === 0, staleSources });
    },
  };
}
