// ErrorCode values match the wire representation used in problem+json responses (RFC 7807)
// and in Result<T>.error.code. String values are intentionally lowercase_snake to survive
// JSON serialisation boundaries without a mapping step.
export enum ErrorCode {
  INVALID_INPUT             = 'invalid_input',            // BR-001: input fails Zod parse
  TIMEOUT                   = 'timeout',
  TOOL_DENIED               = 'tool_denied',              // BR-201/202: deny-pattern matched
  LLM_FORBIDDEN_ENDPOINT    = 'llm_forbidden_endpoint',   // BR-301: non-allowlisted LLM host
  LLM_INVALID_OUTPUT        = 'llm_invalid_output',
  LLM_RATE_LIMIT            = 'llm_rate_limit',
  LLM_BACKEND_UNAVAILABLE   = 'llm_backend_unavailable',
  LLM_CALL_FAILED           = 'llm_call_failed',          // generic HTTP 5xx / malformed body
  RENTED_GPU_NOT_ALLOWED    = 'rented_gpu_not_allowed',   // BR-305: project allowsRentedGpu=false blocks on-gpu dispatch
  PIPELINE_NOT_FOUND        = 'pipeline_not_found',
  RUN_NOT_FOUND             = 'run_not_found',
  CANCELLED                 = 'cancelled',
  INTERNAL                  = 'internal',
}

export interface AppError {
  readonly code: ErrorCode;
  readonly error: string;
  readonly details?: unknown;
}
