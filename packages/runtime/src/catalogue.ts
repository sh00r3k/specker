import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTemplate, type PipelineTemplate } from './template.js';

/**
 * Load all pipeline templates under `dir`, **recursively** (pipeline-authoring.md §1: the engine
 * loads `*.yaml` recursively, so workflows kept in subfolders — e.g. `spec-keeper/spec-init.yaml`
 * — are discoverable via CLI/MCP/REST, not just top-level ones).
 *
 * Skips non-YAML (the `.md` workflow cards) and any file that fails schema validation (BR-002:
 * a bad/empty template is rejected, the rest still load). Returns templates sorted by id for a
 * stable catalogue. Pure I/O; never throws (missing dir → empty list).
 */
export async function loadCatalogue(dir: string): Promise<PipelineTemplate[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch {
    return [];
  }
  const out: PipelineTemplate[] = [];
  for (const rel of entries.sort()) {
    if (!rel.endsWith('.yaml') && !rel.endsWith('.yml')) continue;
    let text: string;
    try {
      text = await readFile(join(dir, rel), 'utf8');
    } catch {
      continue;
    }
    const parsed = parseTemplate(text);
    if (parsed.ok) out.push(parsed.data);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
