import {
  err,
  ok,
  ErrorCode,
  type Project,
  type Result,
  type StageDefinition,
  type TemplateId,
} from '@specker/contracts';

/**
 * BR-305 sovereignty dispatch-guard (Wave 2, DL-0021).
 *
 * Decides — BEFORE any PipelineRun is created — whether a project may dispatch a
 * template that contains `on-gpu` stages, given its `allowsRentedGpu` policy and
 * whether a Wave 1 always-on self-hosted inference is configured.
 *
 *   - allowsRentedGpu=false AND template has an on-gpu stage AND no self-hosted inference → reject
 *     (RENTED_GPU_NOT_ALLOWED — no PipelineRun created).
 *   - allowsRentedGpu=false AND self-hosted inference available → ok (on-gpu routes to self-hosted inference).
 *   - allowsRentedGpu=true → ok (on-gpu may run on any active GpuSession).
 *   - template with only off-gpu stages → ok regardless of policy.
 *
 * The check is pure; rejection logging is delegated to an injected sink so the
 * guard never reaches for a global logger (AR-3) and never throws across its
 * exported boundary (CR-4).
 *
 * Spec: docs/business-rules.md BR-305, docs/user-stories.md US-040 (NDA scenarios),
 * docs/domain-model.md § Project.allowsRentedGpu.
 */

/** The reason string carried on a `pipeline.dispatch_rejected` log event for BR-305. */
export const RENTED_GPU_POLICY_REASON = 'rented_gpu_policy';

/** Minimal template shape the guard needs (a subset of PipelineTemplate). */
export interface DispatchGuardTemplate {
  readonly id: TemplateId;
  readonly stages: readonly Pick<StageDefinition, 'executionMode'>[];
}

/** Sink for the `pipeline.dispatch_rejected` structured event (BR-305). */
export interface DispatchRejectionSink {
  /** Emitted when a dispatch is rejected by the rented-GPU policy. */
  rejected(info: { templateId: TemplateId; reason: typeof RENTED_GPU_POLICY_REASON }): void;
}

export interface DispatchGuardDeps {
  /** Optional sink; when absent the guard is silent but still returns the typed error. */
  onRejection?: DispatchRejectionSink;
}

export interface DispatchGuard {
  /**
   * @param project           the project owning the run (carries allowsRentedGpu).
   * @param template          the template being dispatched.
   * @param hostAAvailable    true iff a Wave 1 always-on self-hosted inference is configured AND active.
   */
  check(
    project: Pick<Project, 'allowsRentedGpu'>,
    template: DispatchGuardTemplate,
    hostAAvailable: boolean,
  ): Result<void>;
}

/** Pure decision: does any stage of the template run on a GPU? */
function templateHasOnGpuStage(template: DispatchGuardTemplate): boolean {
  return template.stages.some((s) => s.executionMode === 'on-gpu');
}

/**
 * Pure BR-305 policy check — no side effects, no logging. Use this when you only
 * want the verdict; `createDispatchGuard` wraps it with rejection logging.
 */
export function checkRentedGpuPolicy(
  project: Pick<Project, 'allowsRentedGpu'>,
  template: DispatchGuardTemplate,
  hostAAvailable: boolean,
): Result<void> {
  // Cost-driven default (P-1): rented GPU permitted → on-gpu may run anywhere.
  if (project.allowsRentedGpu) return ok(undefined);

  // Sovereignty (P-3 NDA): rented GPU forbidden. Off-gpu-only templates are always fine.
  if (!templateHasOnGpuStage(template)) return ok(undefined);

  // on-gpu stage present + rented forbidden: only self-hosted inference (own GPU) can serve it.
  if (hostAAvailable) return ok(undefined);

  return err(
    ErrorCode.RENTED_GPU_NOT_ALLOWED,
    `project forbids rented GPU and no always-on self-hosted inference is configured, but template "${template.id}" has an on-gpu stage`,
    { templateId: template.id, reason: RENTED_GPU_POLICY_REASON },
  );
}

/**
 * Factory for the BR-305 guard. Wraps the pure {@link checkRentedGpuPolicy} and,
 * on rejection, emits `pipeline.dispatch_rejected{reason:'rented_gpu_policy'}` via
 * the injected sink before returning the typed error.
 */
export function createDispatchGuard(deps: DispatchGuardDeps = {}): DispatchGuard {
  return {
    check(project, template, hostAAvailable): Result<void> {
      const verdict = checkRentedGpuPolicy(project, template, hostAAvailable);
      if (!verdict.ok) {
        deps.onRejection?.rejected({ templateId: template.id, reason: RENTED_GPU_POLICY_REASON });
      }
      return verdict;
    },
  };
}
