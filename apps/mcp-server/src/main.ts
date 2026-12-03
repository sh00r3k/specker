#!/usr/bin/env -S node --import tsx
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { loadCatalogue, assertLlmEndpoint } from '@specker/runtime';
import { buildPipelineTools } from './pipeline-tools.js';

async function main(): Promise<void> {
  const baseUrl = process.env.LLM_BASE_URL;
  const apiKey = process.env.LLM_API_KEY;
  if (baseUrl === undefined || apiKey === undefined) {
    process.stderr.write('config error: set LLM_BASE_URL and LLM_API_KEY\n');
    process.exit(5);
  }
  // SR-4 / BR-301 / BR-304: refuse a non-local, non-allowlisted (or plaintext-remote) LLM endpoint.
  const endpoint = assertLlmEndpoint(process.env);
  if (!endpoint.ok) {
    process.stderr.write(`config error: LLM endpoint rejected — ${endpoint.message}\n`);
    process.exit(5);
  }
  const templates = await loadCatalogue(process.env.PIPELINES_DIR ?? 'pipelines');

  const server = new McpServer({ name: 'specker', version: '0.1.0' });
  const tools = buildPipelineTools({
    templates,
    baseUrl,
    apiKey,
    ...(process.env.LLM_MODEL_REASON !== undefined ? { reasonModel: process.env.LLM_MODEL_REASON } : {}),
  });

  for (const t of tools) {
    server.registerTool(
      t.name,
      { description: t.description, inputSchema: { project_path: z.string(), input: z.string().optional() } },
      async (args): Promise<CallToolResult> => (await t.handler(args)) as CallToolResult,
    );
  }

  await server.connect(new StdioServerTransport());
  process.stderr.write(`specker MCP server on stdio — ${tools.length} pipeline tool(s)\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
