/**
 * @spec BR-002 (docs/business-rules.md)
 * @verifies Template loader — YAML → PipelineStage[] with budget/retry defaults; rejects
 *           empty-stages (BR-002), malformed YAML, and schema-invalid templates.
 *           Plus buildDefaultRegistry wiring of the native tools.
 */
import { describe, it, expect } from 'vitest';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { parseTemplate, buildDefaultRegistry } from '../src/index.js';

const VALID = `
id: review-and-fix
name: Review and fix
description: demo
defaultTimeoutMs: 30000
stages:
  - name: analyze
    role: reason
    prompt: find issues
    tools: [fs.read_file]
    retryPolicy: { maxAttempts: 2, backoffMs: 100, backoffMultiplier: 2 }
    onFailure: fail-pipeline
  - name: classify
    role: classify
    onFailure: continue
`;

describe('runtime :: parseTemplate', () => {
  it('retains inputSchema from the YAML (api-openapi.yaml PipelineTemplate)', () => {
    const r = parseTemplate(
      'id: x\ninputSchema:\n  type: object\n  required: [brief]\n  properties:\n    brief: { type: string }\nstages:\n  - name: s\n    role: reason\n',
    );
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect((r.data.inputSchema as { type?: string } | undefined)?.type).toBe('object');
    }
  });

  it('parses a valid template into PipelineStages with defaults', () => {
    const r = parseTemplate(VALID);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.id).toBe('review-and-fix');
      expect(r.data.stages.map((s) => s.name)).toEqual(['analyze', 'classify']);
      const analyze = r.data.stages[0];
      expect(analyze?.stageRole).toBe('reason');
      expect(analyze?.tools).toEqual(['fs.read_file']);
      expect(analyze?.retry.maxAttempts).toBe(2);
      expect(analyze?.budget.timeoutMs).toBe(30000);
      expect(analyze?.budget.maxIterations).toBe(12);
      const cls = r.data.stages[1];
      expect(cls?.stageRole).toBe('classify');
      expect(cls?.llmRole).toBe('classify');
      expect(cls?.retry.maxAttempts).toBe(1);
      expect(cls?.onFailure).toBe('continue');
    }
  });

  it('honors an explicit stage llmRole override, else maps from stage role (DL-0018)', () => {
    const yaml = [
      'id: hetero',
      'stages:',
      '  - name: decide',
      '    role: reason',
      '  - name: audit',
      '    role: reason',
      '    llmRole: critique',
    ].join('\n');
    const r = parseTemplate(yaml);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      // no override → default mapping (reason stage → reason llm role)
      expect(r.data.stages[0]?.stageRole).toBe('reason');
      expect(r.data.stages[0]?.llmRole).toBe('reason');
      // explicit override → routes to a different model (heterogeneous critic)
      expect(r.data.stages[1]?.stageRole).toBe('reason');
      expect(r.data.stages[1]?.llmRole).toBe('critique');
    }
  });

  it('rejects an empty-stages template (BR-002)', () => {
    const r = parseTemplate('id: x\nstages: []\n');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });

  it('rejects malformed YAML', () => {
    const r = parseTemplate('id: x\nstages: [\n  unterminated');
    expect(isErr(r)).toBe(true);
  });

  it('rejects a template missing required fields (no id)', () => {
    const r = parseTemplate('stages:\n  - name: a\n    role: reason\n');
    expect(isErr(r)).toBe(true);
  });
});

describe('runtime :: buildDefaultRegistry', () => {
  it('registers the native fs + exec + web tools (memory tools need a backend)', () => {
    const reg = buildDefaultRegistry();
    expect(reg.list().map((t) => t.id).sort()).toEqual([
      'cite_check',
      'exec',
      'fs.edit_file',
      'fs.read_file',
      'fs.write_file',
      'git.commit',
      'git.diff',
      'git.log',
      'git.status',
      'glob',
      'grep',
      'spec_check',
      'web_fetch',
    ]);
  });

  it('adds note + memory tools when a memory backend is provided', () => {
    const noopMemory = {
      writeNote: async () => ({ ok: true as const, data: { id: 'x' } }),
      readNotes: async () => ({ ok: true as const, data: [] }),
      storeEmbedding: async () => ({ ok: true as const, data: { id: 'x' } }),
      searchEmbeddings: async () => ({ ok: true as const, data: [] }),
    };
    const ids = buildDefaultRegistry({ memory: noopMemory }).list().map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['note_write', 'note_read', 'memory_store', 'memory_search']));
  });
});
