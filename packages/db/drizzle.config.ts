import { defineConfig } from 'drizzle-kit';

// Applies the canonical schema to a Postgres DB (pgvector extension must exist first).
//   DATABASE_URL=postgres://specker:...@127.0.0.1:5432/specker pnpm -F @specker/db db:push
export default defineConfig({
  schema: './src/schema/index.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
});
