import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  createToolRegistry,
  readFileTool,
  writeFileTool,
  createExecTool,
  globTool,
  grepTool,
  editFileTool,
  gitStatusTool,
  gitDiffTool,
  gitLogTool,
  gitCommitTool,
  createNoteWriteTool,
  createNoteReadTool,
  createMemoryStoreTool,
  createMemorySearchTool,
  createWebFetchTool,
  createWebSearchTool,
  createCiteCheckTool,
  createSpecCheckTool,
  type ToolRegistry,
  type ToolDefinition,
  type MemoryService,
} from '@specker/tool-registry';
import type { OpenAIToolSpec } from './chat.js';

export interface DefaultToolOpts {
  execTimeoutMs?: number;
  extraDenyPatterns?: string[];
  /** When set, the memory tools (note_*, memory_*) are registered + advertised. */
  memory?: MemoryService;
  /** When set, web_search (SearXNG) is registered. web_fetch is always available. */
  searxngUrl?: string;
  /** Allow web_fetch to reach private/loopback hosts (default false — SSRF guard on). */
  webFetchAllowPrivate?: boolean;
}

/**
 * The native M1 tool set (fs read/write/edit, glob, grep, git*, exec) — single source of truth
 * so the registry (what executes tools) and the OpenAI tool-specs (what the model is told exists)
 * can never drift apart.
 */
export function defaultToolDefinitions(opts: DefaultToolOpts = {}): ToolDefinition[] {
  return [
    readFileTool,
    writeFileTool,
    editFileTool,
    globTool,
    grepTool,
    gitStatusTool,
    gitDiffTool,
    gitLogTool,
    gitCommitTool,
    createExecTool({ timeoutMs: opts.execTimeoutMs, extraDenyPatterns: opts.extraDenyPatterns }),
    createWebFetchTool(opts.webFetchAllowPrivate === true ? { allowPrivate: true } : {}),
    // Deterministic citation/attribution check (ADR-0014): fetch + term-presence, no LLM.
    createCiteCheckTool(opts.webFetchAllowPrivate === true ? { allowPrivate: true } : {}),
    // Deterministic cross-doc spec consistency oracle (ADR-0016): enum drift + entity/table parity, no LLM.
    createSpecCheckTool(),
    // NoteKeeper / semantic-memory tools only when a memory backend is wired (DATABASE_URL set) —
    // otherwise the model is neither told about them nor able to call them (registry ↔ tool-specs).
    ...(opts.memory !== undefined
      ? [
          createNoteWriteTool(opts.memory),
          createNoteReadTool(opts.memory),
          createMemoryStoreTool(opts.memory),
          createMemorySearchTool(opts.memory),
        ]
      : []),
    // web_search only when a SearXNG endpoint is configured.
    ...(opts.searxngUrl !== undefined && opts.searxngUrl !== '' ? [createWebSearchTool({ searxngUrl: opts.searxngUrl })] : []),
  ];
}

/** A registry pre-loaded with the native M1 tools. */
export function buildDefaultRegistry(opts: DefaultToolOpts = {}): ToolRegistry {
  const registry = createToolRegistry();
  for (const tool of defaultToolDefinitions(opts)) registry.register(tool);
  return registry;
}

/**
 * OpenAI function names must match ^[a-zA-Z0-9_-]{1,64}$, but tool ids carry dots (`fs.read_file`).
 * Map dots (and any other illegal char) to underscores for the wire name. createChat maps the
 * model's tool-call name back to the registry id before invoking.
 */
export function toWireToolName(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

/**
 * Tool id → OpenAI tool spec (name + description + JSON-Schema parameters derived from the tool's
 * Zod inputSchema). Without this the model is never told the tools exist and can never call them —
 * see CreateChatDeps.toolSpecs in chat.ts. Keyed by the real tool id (what a stage lists in `tools`).
 */
export function buildDefaultToolSpecs(opts: DefaultToolOpts = {}): Record<string, OpenAIToolSpec> {
  const map: Record<string, OpenAIToolSpec> = {};
  for (const tool of defaultToolDefinitions(opts)) {
    const parameters = zodToJsonSchema(tool.inputSchema, { $refStrategy: 'none' }) as Record<string, unknown>;
    delete parameters.$schema;
    map[tool.id] = { name: toWireToolName(tool.id), description: tool.description, parameters };
  }
  return map;
}
