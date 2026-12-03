# Data services

The [Compose file](../deploy/docker-compose.yml) starts PostgreSQL with pgvector, Redis, and RabbitMQ. All three bind to loopback. Start the services you need and export their connection URLs before starting Specker.

For a fresh local database, run the following from the checkout root. This example uses the Compose defaults for the database and user names.

```bash
export POSTGRES_PASSWORD="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
export RABBITMQ_PASSWORD="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
docker compose -f deploy/docker-compose.yml up -d --wait postgres redis rabbitmq
docker compose -f deploy/docker-compose.yml exec -T postgres \
  psql -U specker -d specker -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS vector;'
export DATABASE_URL="postgres://specker:${POSTGRES_PASSWORD}@127.0.0.1:5432/specker"
pnpm --filter @specker/db db:push

# Optional REST integrations.
export REDIS_URL=redis://127.0.0.1:6379
export RABBITMQ_URL="amqp://specker:${RABBITMQ_PASSWORD}@127.0.0.1:5672"
```

Keep the generated passwords when reusing these volumes. Configure `LLM_EMBED_BASE_URL` and `LLM_MODEL_EMBED` for a 768-dimensional embedding model when using semantic memory. Redis enables async REST dispatch through a worker in the API process. RabbitMQ is optional for REST event publishing.

The ephemeral GPU adapter is optional and expects separately provided `gpu-up`, `gpu-status`, and `gpu-down` commands. It polls the helper status and expects a loopback inference endpoint on port 11440. Set `GPU_EPHEMERAL_MODE=true` for CLI stage suspension and resume only after configuring those helpers and PostgreSQL.
