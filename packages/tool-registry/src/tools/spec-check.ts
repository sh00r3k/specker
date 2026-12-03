import { resolve, relative, isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { ok, err, ErrorCode, type Result } from '@specker/contracts';
import type { ToolDefinition } from '../registry.js';

/**
 * spec_check — DETERMINISTIC cross-document consistency oracle for a generated spec workspace
 * (the spec-keeper analogue of `cite_check`: deterministic where we can be, model where we must).
 *
 * It reads the three contract-bearing docs (domain-model.md, drizzle-schema-skeleton.md,
 * api-openapi.yaml) and reports drift that bit real runs — WITHOUT an LLM. The `audit_spec`
 * stage trusts this list instead of eyeballing consistency, then fixes the docs. Fuzzy concerns
 * (field-level modelling, logic inversions, brief-mechanic coverage) are intentionally NOT here —
 * those are the reasoning model's job in the stage. See ADR-0016.
 *
 * Checks:
 *   A. enum-drift (ERROR)  — same enum (by field label) with different value-sets across docs,
 *      e.g. domain status [draft,published,active,sold] vs OpenAPI [active,sold,expired,draft].
 *   A'. likely-same enum (WARN) — two enums in different docs sharing ≥2 values but unequal.
 *   B. entity/table parity (WARN) — a domain entity with no Drizzle table, or a table with no
 *      domain entity (the orphan class: Subscriptions / LotMedia present only in the schema).
 *   C. structural sanity (ERROR) — a contract doc missing/empty/unparsable (≥1 entity/table;
 *      OpenAPI has paths + components).
 */

const DEFAULT_DOCS = {
  domain: 'domain-model.md',
  drizzle: 'drizzle-schema-skeleton.md',
  openapi: 'api-openapi.yaml',
} as const;

type DocKey = keyof typeof DEFAULT_DOCS;

interface EnumRec {
  doc: DocKey;
  label: string;
  values: Set<string>;
}

const stripQ = (s: string): string => s.trim().replace(/^['"`]+|['"`]+$/g, '').trim();
const valuesFrom = (inner: string, sep = ','): Set<string> =>
  new Set(inner.split(sep).map(stripQ).filter(Boolean));
const normLabel = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
const setEq = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
const inter = (a: Set<string>, b: Set<string>): number => [...a].filter((x) => b.has(x)).length;
const fmt = (s: Set<string>): string => `[${[...s].sort().join(', ')}]`;

// Reserved YAML keys that are never a schema property name owning an enum.
const RESERVED = new Set([
  'type', 'enum', 'properties', 'items', 'required', 'format', 'description', 'allOf', 'oneOf',
  'anyOf', '$ref', 'additionalProperties', 'nullable', 'minimum', 'maximum', 'example', 'default',
  'schemas', 'components', 'paths', 'responses', 'parameters', 'content', 'schema',
]);

// ── domain-model.md: `- `status`: Enum ['draft', 'published', ...]` ────────────────────────────
function parseDomainEnums(text: string): EnumRec[] {
  const out: EnumRec[] = [];
  for (const m of text.matchAll(/[`"]?(\w+)[`"]?\s*:\s*Enum\s*\[([^\]]*)\]/gi)) {
    out.push({ doc: 'domain', label: m[1] ?? '', values: valuesFrom(m[2] ?? '') });
  }
  return out;
}
// `### User` / `### AuctionLot` (single CamelCase token under ###).
function parseDomainEntities(text: string): string[] {
  return [...text.matchAll(/^###\s+([A-Z][A-Za-z0-9]+)\s*$/gm)].map((m) => m[1] ?? '');
}

// ── drizzle: real TS `pgEnum('x', [...])` (preferred) OR markdown-table description fallback ────
function parseDrizzleEnums(text: string): EnumRec[] {
  const out: EnumRec[] = [];
  for (const m of text.matchAll(/pgEnum\(\s*'([^']+)'\s*,\s*\[([\s\S]*?)\]/g)) {
    out.push({ doc: 'drizzle', label: m[1] ?? '', values: new Set([...(m[2] ?? '').matchAll(/'([^']+)'/g)].map((x) => x[1] ?? '')) });
  }
  // Markdown fallback: `| status | VARCHAR(50) | ... | Auction status (active, sold, expired) |`.
  // Only kept as cross-check fodder (a parenthesised ≥2-item lowercase list keyed by the column).
  if (out.length === 0) {
    for (const row of text.split('\n')) {
      const cells = row.split('|').map((c) => c.trim());
      if (cells.length < 4) continue;
      const col = cells[1] ?? '';
      if (!/^[a-z][a-z0-9_]*$/.test(col)) continue;
      const paren = /\(([^)]*,[^)]*)\)/.exec(row);
      if (!paren) continue;
      const vals = valuesFrom(paren[1] ?? '');
      if (vals.size >= 2 && [...vals].every((v) => /^[a-z][a-z0-9_-]*$/.test(v))) {
        out.push({ doc: 'drizzle', label: col, values: vals });
      }
    }
  }
  return out;
}
// `### 1. Users` / `### 2. Auction Lots`, or TS `pgTable('users', ...)`.
function parseDrizzleTables(text: string): string[] {
  const md = [...text.matchAll(/^###\s+\d+\.\s*(.+?)\s*$/gm)].map((m) => m[1] ?? '');
  const ts = [...text.matchAll(/pgTable\(\s*'([^']+)'/g)].map((m) => m[1] ?? '');
  return [...md, ...ts];
}

// ── api-openapi.yaml: inline `enum: [a, b]` AND block `enum:\n  - a\n  - b` ─────────────────────
function parseOpenapiEnums(text: string): EnumRec[] {
  const out: EnumRec[] = [];
  for (const m of text.matchAll(/^\s*([A-Za-z0-9_]+):\s*\{[^}]*\benum:\s*\[([^\]]*)\]/gm)) {
    out.push({ doc: 'openapi', label: m[1] ?? '', values: valuesFrom(m[2] ?? '') });
  }
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const e = /^(\s*)enum:\s*$/.exec(lines[i] ?? '');
    if (!e) continue;
    const enumIndent = (e[1] ?? '').length;
    // Owner = nearest preceding bare `key:` with smaller indent that isn't a reserved word.
    let label = '';
    for (let j = i - 1; j >= 0; j--) {
      const k = /^(\s*)([A-Za-z0-9_]+):\s*$/.exec(lines[j] ?? '');
      if (k && (k[1] ?? '').length < enumIndent && !RESERVED.has(k[2] ?? '')) { label = k[2] ?? ''; break; }
    }
    const values = new Set<string>();
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^(\s*)-\s*(.+?)\s*$/.exec(lines[j] ?? '');
      if (item && (item[1] ?? '').length > enumIndent) { values.add(stripQ(item[2] ?? '')); continue; }
      if ((lines[j] ?? '').trim() === '') continue;
      break;
    }
    if (label && values.size > 0) out.push({ doc: 'openapi', label, values });
  }
  return out;
}
type Defect = { severity: 'error' | 'warn'; kind: string; detail: string };

function analyze(docs: Partial<Record<DocKey, string>>): Defect[] {
  const defects: Defect[] = [];
  const enums: EnumRec[] = [];
  let entities: string[] = [];
  let tables: string[] = [];

  // ── C. structural sanity ──
  if (docs.domain === undefined) defects.push({ severity: 'error', kind: 'missing-doc', detail: 'domain-model.md not found' });
  else { entities = parseDomainEntities(docs.domain); enums.push(...parseDomainEnums(docs.domain));
    if (entities.length === 0) defects.push({ severity: 'error', kind: 'empty-doc', detail: 'domain-model.md: no entities (### Name) parsed' }); }

  if (docs.drizzle === undefined) defects.push({ severity: 'error', kind: 'missing-doc', detail: 'drizzle-schema-skeleton.md not found' });
  else { tables = parseDrizzleTables(docs.drizzle); enums.push(...parseDrizzleEnums(docs.drizzle));
    if (tables.length === 0) defects.push({ severity: 'error', kind: 'empty-doc', detail: 'drizzle-schema-skeleton.md: no tables parsed' }); }

  if (docs.openapi === undefined) defects.push({ severity: 'error', kind: 'missing-doc', detail: 'api-openapi.yaml not found' });
  else {
    enums.push(...parseOpenapiEnums(docs.openapi));
    if (!/^\s*paths:/m.test(docs.openapi)) defects.push({ severity: 'error', kind: 'openapi-structure', detail: 'api-openapi.yaml: no `paths:` block' });
    if (!/^\s*components:/m.test(docs.openapi)) defects.push({ severity: 'error', kind: 'openapi-structure', detail: 'api-openapi.yaml: no `components:` block' });
  }

  // ── A. enum drift by shared label across docs ──
  const byLabel = new Map<string, EnumRec[]>();
  for (const e of enums) {
    const key = normLabel(e.label);
    (byLabel.get(key) ?? byLabel.set(key, []).get(key)!).push(e);
  }
  const reportedPairs = new Set<string>();
  for (const [, group] of byLabel) {
    const docsInGroup = new Set(group.map((g) => g.doc));
    if (docsInGroup.size < 2) continue;
    const distinct: Set<string>[] = [];
    for (const g of group) if (!distinct.some((d) => setEq(d, g.values))) distinct.push(g.values);
    if (distinct.length > 1) {
      const per = group.map((g) => `${g.doc}.${g.label}=${fmt(g.values)}`).join(' · ');
      defects.push({ severity: 'error', kind: 'enum-drift', detail: `enum '${group[0]?.label}' differs across docs: ${per}` });
      for (const g of group) reportedPairs.add(`${g.doc}:${normLabel(g.label)}`);
    }
  }
  // ── A'. likely-same enum across docs (different label, ≥2 shared values, unequal) → WARN ──
  for (let i = 0; i < enums.length; i++) {
    for (let j = i + 1; j < enums.length; j++) {
      const a = enums[i]!, b = enums[j]!;
      if (a.doc === b.doc) continue;
      if (normLabel(a.label) === normLabel(b.label)) continue; // covered by A
      if (reportedPairs.has(`${a.doc}:${normLabel(a.label)}`) || reportedPairs.has(`${b.doc}:${normLabel(b.label)}`)) continue;
      if (inter(a.values, b.values) >= 2 && !setEq(a.values, b.values)) {
        defects.push({ severity: 'warn', kind: 'enum-overlap', detail: `possibly-same enum differs: ${a.doc}.${a.label}=${fmt(a.values)} vs ${b.doc}.${b.label}=${fmt(b.values)}` });
      }
    }
  }

  // ── B. entity ↔ table parity ──
  if (docs.domain !== undefined && docs.drizzle !== undefined) {
    const ents = new Map(entities.map((e) => [normName(e), e]));
    const tbls = new Map(tables.map((t) => [normName(t), t]));
    for (const [k, name] of ents) if (!tbls.has(k)) defects.push({ severity: 'warn', kind: 'entity-no-table', detail: `domain entity '${name}' has no Drizzle table` });
    for (const [k, name] of tbls) if (!ents.has(k)) defects.push({ severity: 'warn', kind: 'table-no-entity', detail: `Drizzle table '${name}' has no domain entity` });
  }

  return defects;
}

// Resolve `p` under workspaceDir, refusing escapes (SR-5) — mirrors fs.ts.
function safeResolve(workspaceDir: string, p: string): string | undefined {
  const abs = resolve(workspaceDir, p);
  const rel = relative(workspaceDir, abs);
  if (rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith('..\\') || isAbsolute(rel)) return undefined;
  return abs;
}

export interface SpecCheckOpts {
  /** Inject a reader for tests; defaults to reading from the workspace. */
  readImpl?: (path: string) => Promise<string | undefined>;
}

export function createSpecCheckTool(opts: SpecCheckOpts = {}): ToolDefinition<
  { docsDir?: string },
  { ok: boolean; checked: string[]; errorCount: number; warnCount: number; defects: Defect[]; summary: string }
> {
  return {
    id: 'spec_check',
    description:
      'Deterministically cross-check the generated spec docs (domain-model.md, drizzle-schema-skeleton.md, ' +
      'api-openapi.yaml) for contract drift — enum value-set mismatches, entity/table parity, structural ' +
      'gaps. Use its defect list as ground truth (not your own reading) before fixing. Returns ' +
      '{ ok, defects[], errorCount, warnCount }. Does NOT check field-level modelling, logic, or brief coverage — those are yours.',
    inputSchema: z.object({ docsDir: z.string().optional() }),
    outputSchema: z.object({
      ok: z.boolean(),
      checked: z.array(z.string()),
      errorCount: z.number(),
      warnCount: z.number(),
      defects: z.array(z.object({ severity: z.enum(['error', 'warn']), kind: z.string(), detail: z.string() })),
      summary: z.string(),
    }),
    requiresWorkspace: true,
    sandboxLevel: 'workspace-bound',
    sideEffecting: false,
    timeoutMs: 10000,
    async exec(input, ctx): Promise<Result<{ ok: boolean; checked: string[]; errorCount: number; warnCount: number; defects: Defect[]; summary: string }>> {
      const dir = input.docsDir ?? 'docs';
      const read =
        opts.readImpl ??
        (async (p: string): Promise<string | undefined> => {
          if (ctx.workspaceDir === undefined) return undefined;
          const abs = safeResolve(ctx.workspaceDir, p);
          if (abs === undefined) return undefined;
          try {
            return await readFile(abs, 'utf8');
          } catch {
            return undefined;
          }
        });

      if (opts.readImpl === undefined && ctx.workspaceDir === undefined) {
        return err(ErrorCode.INVALID_INPUT, 'spec_check requires a workspace');
      }

      const docs: Partial<Record<DocKey, string>> = {};
      const checked: string[] = [];
      for (const [key, name] of Object.entries(DEFAULT_DOCS) as [DocKey, string][]) {
        const content = await read(join(dir, name));
        if (content !== undefined) { docs[key] = content; checked.push(join(dir, name)); }
      }

      const defects = analyze(docs);
      const errorCount = defects.filter((d) => d.severity === 'error').length;
      const warnCount = defects.length - errorCount;
      const summary = errorCount === 0
        ? `spec_check: consistent (${warnCount} advisory warning(s)) across ${checked.length} doc(s)`
        : `spec_check: ${errorCount} drift error(s) + ${warnCount} warning(s) across ${checked.length} doc(s)`;
      return ok({ ok: errorCount === 0, checked, errorCount, warnCount, defects, summary });
    },
  };
}
