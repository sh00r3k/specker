import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalogue } from '../src/catalogue.js';

const tpl = (id: string): string => `id: ${id}\nstages:\n  - name: s1\n    role: reason\n`;

/**
 * Guards the recursive catalogue loader: workflows in subfolders (e.g. spec-keeper/spec-init.yaml)
 * must be discovered, not just top-level ones (pipeline-authoring.md §1). The pre-existing flat
 * readdir loaders in apps/* missed subfolders — that's why spec-init wasn't in the REST catalogue.
 */
describe('loadCatalogue', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'specker-cat-'));
    await writeFile(join(dir, 'top.yaml'), tpl('top'));
    await mkdir(join(dir, 'spec-keeper'), { recursive: true });
    await writeFile(join(dir, 'spec-keeper', 'nested.yaml'), tpl('nested')); // subfolder
    await writeFile(join(dir, 'spec-keeper', 'card.md'), '# not a template'); // skipped
    await writeFile(join(dir, 'broken.yaml'), 'id: broken\nstages: []\n'); // BR-002 → skipped
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('discovers templates in subfolders (recursive), sorted by id', async () => {
    const ids = (await loadCatalogue(dir)).map((t) => t.id);
    expect(ids).toEqual(['nested', 'top']);
  });

  test('skips .md cards and schema-invalid templates (BR-002)', async () => {
    const ids = (await loadCatalogue(dir)).map((t) => t.id);
    expect(ids).not.toContain('broken');
    expect(ids).not.toContain('card');
  });

  test('missing directory returns empty list, never throws', async () => {
    await expect(loadCatalogue(join(dir, 'does-not-exist'))).resolves.toEqual([]);
  });
});

/**
 * Regression guard for the SHIPPED pipelines (pipelines/** at repo root). These YAMLs are
 * hand-authored, and loadCatalogue silently skips any that fail to parse (BR-002) — so a typo
 * would quietly drop a workflow from the catalogue. This test fails loudly instead.
 */
describe('shipped pipelines catalogue', () => {
  test('all repo pipelines/** load + each has ≥1 stage', async () => {
    const cat = await loadCatalogue(fileURLToPath(new URL('../../../pipelines', import.meta.url)));
    const ids = cat.map((t) => t.id);
    // core shipped workflows must be discoverable (incl. spec-keeper/ subfolder ones)
    for (const id of ['review-and-fix', 'specker-watchdog', 'spec-init', 'spec-audit', 'spec-guard']) {
      expect(ids).toContain(id);
    }
    for (const t of cat) {
      expect(t.stages.length).toBeGreaterThanOrEqual(1);
      expect(t.id).not.toBe('');
    }
  });
});
