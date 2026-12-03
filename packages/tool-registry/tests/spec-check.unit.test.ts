/**
 * @spec ADR-0016 (spec convergence) — spec_check deterministic cross-doc oracle
 * @verifies enum-drift (TS pgEnum + markdown), entity/table parity, structural sanity, workspace guard.
 *           No FS: docs are injected via readImpl.
 */
import { describe, it, expect } from 'vitest';
import { isOk, isErr, ErrorCode } from '@specker/contracts';
import { createSpecCheckTool } from '../src/tools/spec-check.js';

const reader = (files: Record<string, string>) => async (p: string) => files[p];

const CLEAN = {
  'docs/domain-model.md': `# Domain Model
## Entities
### User
- \`email\`: String
### AuctionLot
- \`status\`: Enum ['draft', 'active', 'sold']
## Relationships
`,
  'docs/drizzle-schema-skeleton.md': `# Drizzle Schema Skeleton
### 1. Users
| Column | Type |
### 2. Auction Lots
\`\`\`ts
export const lotStatus = pgEnum('status', ['draft', 'active', 'sold'])
\`\`\`
`,
  'docs/api-openapi.yaml': `openapi: 3.1.0
paths:
  /lots: {}
components:
  schemas:
    AuctionLot:
      type: object
      properties:
        status:
          type: string
          enum:
            - draft
            - active
            - sold
`,
};

describe('tools :: spec_check', () => {
  it('passes a consistent spec (equal enums, matched entity/table)', async () => {
    const t = createSpecCheckTool({ readImpl: reader(CLEAN) });
    const r = await t.exec({}, { workspaceDir: '/ws' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.ok).toBe(true);
      expect(r.data.errorCount).toBe(0);
      expect(r.data.checked).toHaveLength(3);
    }
  });

  it('flags enum drift (block-YAML OpenAPI vs domain) — the realty-auction status bug', async () => {
    const files = {
      ...CLEAN,
      'docs/domain-model.md': CLEAN['docs/domain-model.md'].replace(
        "Enum ['draft', 'active', 'sold']",
        "Enum ['draft', 'published', 'active', 'sold']",
      ),
      'docs/api-openapi.yaml': CLEAN['docs/api-openapi.yaml'].replace(
        '            - draft\n            - active\n            - sold\n',
        '            - active\n            - sold\n            - expired\n            - draft\n',
      ),
    };
    const t = createSpecCheckTool({ readImpl: reader(files) });
    const r = await t.exec({}, { workspaceDir: '/ws' });
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.data.ok).toBe(false);
      const drift = r.data.defects.find((d) => d.kind === 'enum-drift');
      expect(drift?.severity).toBe('error');
      expect(drift?.detail).toContain('status');
    }
  });

  it('flags enum drift from a markdown-table Drizzle (no pgEnum)', async () => {
    const files = {
      ...CLEAN,
      'docs/domain-model.md': CLEAN['docs/domain-model.md'].replace(
        "Enum ['draft', 'active', 'sold']",
        "Enum ['draft', 'published', 'active', 'sold']",
      ),
      'docs/drizzle-schema-skeleton.md': `# Drizzle Schema Skeleton
### 1. Users
| Column | Type |
### 2. Auction Lots
| Column | Type | Constraints | Description |
| status | VARCHAR(50) | NOT NULL | Auction status (active, sold, expired, draft) |
`,
    };
    const t = createSpecCheckTool({ readImpl: reader(files) });
    const r = await t.exec({}, { workspaceDir: '/ws' });
    if (isOk(r)) expect(r.data.defects.some((d) => d.kind === 'enum-drift')).toBe(true);
  });

  it('warns on an orphan table with no domain entity', async () => {
    const files = {
      ...CLEAN,
      'docs/drizzle-schema-skeleton.md': CLEAN['docs/drizzle-schema-skeleton.md'] + '### 3. Subscriptions\n| Column | Type |\n',
    };
    const t = createSpecCheckTool({ readImpl: reader(files) });
    const r = await t.exec({}, { workspaceDir: '/ws' });
    if (isOk(r)) {
      expect(r.data.ok).toBe(true); // warnings don't fail
      expect(r.data.defects.some((d) => d.kind === 'table-no-entity' && d.detail.includes('Subscriptions'))).toBe(true);
    }
  });

  it('reports a structural error when a contract doc is missing', async () => {
    const { 'docs/api-openapi.yaml': _omit, ...partial } = CLEAN;
    const t = createSpecCheckTool({ readImpl: reader(partial) });
    const r = await t.exec({}, { workspaceDir: '/ws' });
    if (isOk(r)) {
      expect(r.data.ok).toBe(false);
      expect(r.data.defects.some((d) => d.kind === 'missing-doc')).toBe(true);
      expect(r.data.checked).toHaveLength(2);
    }
  });

  it('requires a workspace when reading from disk', async () => {
    const t = createSpecCheckTool();
    const r = await t.exec({}, {});
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.code).toBe(ErrorCode.INVALID_INPUT);
  });
});
