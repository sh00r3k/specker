CREATE TYPE "public"."embedding_collection" AS ENUM('conversations', 'decisions', 'code-context', 'agent-reports');--> statement-breakpoint
CREATE TYPE "public"."execution_mode" AS ENUM('off-gpu', 'on-gpu');--> statement-breakpoint
CREATE TYPE "public"."gpu_session_status" AS ENUM('provisioning', 'active', 'draining', 'ended');--> statement-breakpoint
CREATE TYPE "public"."gpu_termination_reason" AS ENUM('queue_drained', 'budget_exhausted', 'manual_stop', 'provider_failure', 'safety_kill');--> statement-breakpoint
CREATE TYPE "public"."gpu_triggered_by" AS ENUM('manual', 'cron', 'threshold');--> statement-breakpoint
CREATE TYPE "public"."llm_call_status" AS ENUM('succeeded', 'failed', 'timeout', 'refused');--> statement-breakpoint
CREATE TYPE "public"."note_author" AS ENUM('agent', 'human', 'pipeline');--> statement-breakpoint
CREATE TYPE "public"."note_category" AS ENUM('progress', 'decisions', 'bugs', 'general');--> statement-breakpoint
CREATE TYPE "public"."pipeline_run_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."stage_run_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."tool_invocation_status" AS ENUM('succeeded', 'failed', 'denied', 'denied_pending_override', 'timeout');--> statement-breakpoint
CREATE TYPE "public"."trigger_source" AS ENUM('cli', 'mcp', 'rest', 'cron');--> statement-breakpoint
CREATE TABLE "pipeline_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" varchar(128) NOT NULL,
	"template_version" varchar(32) NOT NULL,
	"triggered_by" "trigger_source" NOT NULL,
	"trigger_actor" varchar(256),
	"input" jsonb NOT NULL,
	"status" "pipeline_run_status" DEFAULT 'queued' NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"output" jsonb,
	"failure_reason" text,
	"correlation_id" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pipeline_runs_correlation_id_unique" UNIQUE("correlation_id"),
	CONSTRAINT "pipeline_runs_terminal_has_finished_at" CHECK ((status NOT IN ('succeeded','failed','cancelled')) OR (finished_at IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "stage_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_run_id" uuid NOT NULL,
	"stage_name" varchar(128) NOT NULL,
	"attempt_number" integer NOT NULL,
	"status" "stage_run_status" DEFAULT 'queued' NOT NULL,
	"execution_mode" "execution_mode" DEFAULT 'on-gpu' NOT NULL,
	"gpu_session_id" uuid,
	"input_digest" jsonb,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"input" jsonb NOT NULL,
	"output" jsonb,
	"failure_reason" text,
	CONSTRAINT "stage_runs_uniq_attempt" UNIQUE("pipeline_run_id","stage_name","attempt_number")
);
--> statement-breakpoint
CREATE TABLE "cron_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" varchar(128) NOT NULL,
	"cron_expression" varchar(64) NOT NULL,
	"timezone" varchar(64) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_tick_at" timestamp with time zone,
	"last_run_id" uuid,
	"default_input" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tool_invocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_run_id" uuid NOT NULL,
	"stage_run_id" uuid NOT NULL,
	"tool_id" varchar(128) NOT NULL,
	"input" jsonb NOT NULL,
	"output_hash" varchar(64) NOT NULL,
	"status" "tool_invocation_status" NOT NULL,
	"failure_reason" text,
	"deny_reason" text,
	"override_granted" boolean DEFAULT false NOT NULL,
	"duration_ms" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tool_invocations_deny_reason_check" CHECK ((status NOT IN ('denied','denied_pending_override')) OR (deny_reason IS NOT NULL)),
	CONSTRAINT "tool_invocations_output_hash_check" CHECK (output_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_run_id" uuid NOT NULL,
	"stage_run_id" uuid NOT NULL,
	"role" varchar(64) NOT NULL,
	"model_name" varchar(256) NOT NULL,
	"prompt_tokens" integer NOT NULL,
	"completion_tokens" integer NOT NULL,
	"latency_ms" integer NOT NULL,
	"status" "llm_call_status" NOT NULL,
	"failure_reason" text,
	"trace_span_id" varchar(32) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	CONSTRAINT "llm_calls_nonneg" CHECK (prompt_tokens >= 0 AND completion_tokens >= 0 AND latency_ms >= 0),
	CONSTRAINT "llm_calls_succeeded_has_completion" CHECK (status <> 'succeeded' OR completion_tokens > 0)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(128) NOT NULL,
	"local_path" varchar(1024) NOT NULL,
	"repository_url" varchar(1024),
	"allows_rented_gpu" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"category" "note_category" NOT NULL,
	"content" text NOT NULL,
	"author" "note_author" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embedding_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"collection" "embedding_collection" NOT NULL,
	"content" text NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"vector" vector(768) NOT NULL,
	"source_ref" varchar(512),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedding_chunks_hash_per_project_collection" UNIQUE NULLS NOT DISTINCT("project_id","collection","content_hash")
);
--> statement-breakpoint
CREATE TABLE "gpu_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" varchar(64) NOT NULL,
	"instance_fingerprint" jsonb NOT NULL,
	"endpoint_url" varchar(1024) NOT NULL,
	"triggered_by" "gpu_triggered_by" NOT NULL,
	"trigger_actor" varchar(256),
	"status" "gpu_session_status" DEFAULT 'provisioning' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"draining_started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"wallclock_budget_ms" integer NOT NULL,
	"wallclock_used_ms" integer,
	"stage_runs_executed_count" integer,
	"termination_reason" "gpu_termination_reason",
	CONSTRAINT "gpu_sessions_ended_has_reason" CHECK ((status <> 'ended') OR (ended_at IS NOT NULL AND termination_reason IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "vault_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" varchar(128) NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_entries_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "stage_runs" ADD CONSTRAINT "stage_runs_pipeline_run_id_pipeline_runs_id_fk" FOREIGN KEY ("pipeline_run_id") REFERENCES "public"."pipeline_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stage_runs" ADD CONSTRAINT "stage_runs_gpu_session_id_gpu_sessions_id_fk" FOREIGN KEY ("gpu_session_id") REFERENCES "public"."gpu_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocations" ADD CONSTRAINT "tool_invocations_pipeline_run_id_pipeline_runs_id_fk" FOREIGN KEY ("pipeline_run_id") REFERENCES "public"."pipeline_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocations" ADD CONSTRAINT "tool_invocations_stage_run_id_stage_runs_id_fk" FOREIGN KEY ("stage_run_id") REFERENCES "public"."stage_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_pipeline_run_id_pipeline_runs_id_fk" FOREIGN KEY ("pipeline_run_id") REFERENCES "public"."pipeline_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_stage_run_id_stage_runs_id_fk" FOREIGN KEY ("stage_run_id") REFERENCES "public"."stage_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_chunks" ADD CONSTRAINT "embedding_chunks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pipeline_runs_by_status" ON "pipeline_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pipeline_runs_by_template_id" ON "pipeline_runs" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "pipeline_runs_by_created_at_desc" ON "pipeline_runs" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tool_invocations_by_pipeline_run" ON "tool_invocations" USING btree ("pipeline_run_id");--> statement-breakpoint
CREATE INDEX "tool_invocations_by_tool_id" ON "tool_invocations" USING btree ("tool_id");--> statement-breakpoint
CREATE INDEX "tool_invocations_by_status" ON "tool_invocations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "llm_calls_by_pipeline_run" ON "llm_calls" USING btree ("pipeline_run_id");--> statement-breakpoint
CREATE INDEX "llm_calls_by_stage_run" ON "llm_calls" USING btree ("stage_run_id");--> statement-breakpoint
CREATE INDEX "llm_calls_by_status" ON "llm_calls" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notes_by_project_category" ON "notes" USING btree ("project_id","category");--> statement-breakpoint
CREATE INDEX "embedding_chunks_hnsw" ON "embedding_chunks" USING hnsw ("vector" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "gpu_sessions_by_status" ON "gpu_sessions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "gpu_sessions_by_provider" ON "gpu_sessions" USING btree ("provider");