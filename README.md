# Specker

[![CI](https://github.com/sh00r3k/specker/actions/workflows/ci.yml/badge.svg)](https://github.com/sh00r3k/specker/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/sh00r3k/specker/blob/main/LICENSE)

Specker is a TypeScript monorepo for running staged agent workflows against self-hosted, OpenAI-compatible inference servers such as vLLM. YAML templates declare stage order, tool access, budgets, retry policies, and required output files. Stages can pass their outputs to later stages and use different models for reasoning, classification, coding, or critique where the interface supplies those routes.

The runner applies stage order and failure policies deterministically. Model output and tool decisions depend on the inference server and the workspace.

## Architecture

```mermaid
flowchart LR
    CLI["CLI"] --> Runtime
    MCP["MCP over stdio"] --> Runtime
    REST["Hono REST API"] --> Runtime
    REST -->|"optional async dispatch"| Queue["BullMQ + Redis"]
    Queue -->|"in-process worker"| Runtime
    Runtime --> Pipeline["Pipeline manager"]
    Pipeline --> Harness["Budgeted stage harness"]
    Harness --> Tools["Tool registry and security policies"]
    Harness --> Context["Context assembly"]
    Harness --> LLM["LLM client"]
    LLM --> Inference["Self-hosted vLLM"]
    Runtime --> Logs["JSONL run records"]
    Runtime -->|"optional"| DB["PostgreSQL + pgvector"]
    Runtime -->|"optional REST events"| Rabbit["RabbitMQ"]
```

| Package | Responsibility |
| --- | --- |
| [`contracts`](packages/contracts) | Shared Zod schemas, domain types, and typed results. |
| [`db`](packages/db) | Drizzle ORM schemas for PostgreSQL, including runs, telemetry, GPU sessions, notes, and pgvector embeddings. |
| [`context-pipeline`](packages/context-pipeline) | Assembles prompts, windows conversation history, and estimates token use. |
| [`gpu-session-manager`](packages/gpu-session-manager) | Coordinates optional ephemeral GPU sessions, work capsules, capacity, and lifecycle state. |
| [`harness`](packages/harness) | Executes reasoning and classification stages and enforces iteration, tool-call, and token budgets. |
| [`llm-client`](packages/llm-client) | Sends OpenAI-compatible chat and embedding requests, routes model roles, and enforces endpoint policy. |
| [`observability`](packages/observability) | Emits structured logs. Runtime collectors capture operation details for run traces. |
| [`pipeline-manager`](packages/pipeline-manager) | Sequences stages and applies retries, failure policies, output checks, and dispatch rules. |
| [`runtime`](packages/runtime) | Loads templates and wires together models, tools, run storage, memory, queues, and GPU lifecycle. |
| [`security-manager`](packages/security-manager) | Evaluates command restrictions, injects tool secrets, and redacts configured values. |
| [`tool-registry`](packages/tool-registry) | Validates and invokes workspace, Git, web, memory, and spec-checking tools. |

## Local setup

Use Node.js 22 and pnpm 10.13.1. For development and unit tests, no GPU or data services are needed.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
PIPELINES_DIR="$PWD/pipelines" pnpm --filter @specker/cli start pipeline list
```

Run these commands from the checkout root. The TypeScript build emits workspace artifacts for build verification. The documented app entry points run through `tsx`.

## Connect to vLLM

Run vLLM separately on hardware you control. Use an instruction model with a supported tool-call parser for workflows that invoke tools. The vLLM model name exposed by the server must match `LLM_MODEL_REASON`. Consult the vLLM serving docs for model-specific tool-call flags. [vLLM OpenAI-compatible server](https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html)

```bash
cp .env.example .env
# Fill in LLM_MODEL_REASON and the LLM_API_KEY used by your inference server.
set -a
. ./.env
set +a
export PIPELINES_DIR="$PWD/pipelines"
```

The sample environment targets a loopback vLLM server on port 8000. Use the server base URL without a trailing `/v1`. Specker appends the OpenAI API path. For remote inference, set the HTTPS URL and add its hostname to `LLM_ALLOWED_REMOTE_HOSTS`. Enable `LLM_REMOTE_IS_PRIVATE` only on a private link you control. Specker can also use an optional embedding endpoint and optional operator-installed helpers for ephemeral GPU work. The normal self-hosted path works without ephemeral provisioning.

## Interfaces

| Interface | Entry point | Behavior |
| --- | --- | --- |
| [CLI](apps/cli) | `pnpm --filter @specker/cli start pipeline list` | Lists tools and workflows, runs a YAML file against a workspace, and reads run traces. |
| [REST API](apps/rest-api) | `pnpm --filter @specker/rest-api start` | Serves health, catalogue, and run endpoints. Set a strong `REST_API_AUTH_TOKEN` before startup. |
| [MCP server](apps/mcp-server) | `pnpm --filter @specker/mcp-server start` | Registers a tool per pipeline over stdio. Configure the client to invoke `pnpm exec tsx src/main.ts` from `apps/mcp-server` with an absolute `PIPELINES_DIR` and the inference environment. |

Run the documentation audit against an existing workspace with a `docs/` directory. The audit reads the spec and writes its findings to `docs/spec-audit-report.md` in that workspace.

```bash
pnpm --filter @specker/cli start run "$PWD/pipelines/spec-keeper/spec-audit.yaml" \
  --project /path/to/workspace
```

After starting the REST API, check the authenticated catalogue.

```bash
curl -fsS -H "Authorization: Bearer $REST_API_AUTH_TOKEN" \
  http://127.0.0.1:4100/v1/pipelines
```

The stage executor implements `reason` and `classify`. Other roles in the template schema, including `tool-only` and `human-wait`, are reserved. Some bundled templates illustrate those roles. The tool registry includes filesystem and command execution tools, so run Specker under a restricted account in an isolated workspace and expose interfaces only to trusted callers.

## Optional stateful services

CLI and REST can store run records in local JSONL. With `DATABASE_URL`, both can use PostgreSQL and expose note and memory tools with an embedding model that returns 768 dimensions. REST can dispatch through BullMQ with `REDIS_URL` and publish events with `RABBITMQ_URL`. The optional Compose stack and schema setup are documented in the [data services guide](docs/data-services.md).

## License

Released under the [MIT License](LICENSE).
