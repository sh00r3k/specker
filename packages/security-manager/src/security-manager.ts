import { createScrubber } from './scrubber.js';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '@specker/tool-registry';

export interface SecurityManager {
  scrub(value: unknown): unknown;
  injectSecrets(template: string): string;
  isDenied(cmd: string): { denied: boolean; pattern?: string };
  unlockOverride(runId: string, cmd: string, ttlMs: number): void;
  isOverrideActive(runId: string, cmd: string): boolean;
}

export interface CreateSecurityManagerDeps {
  vault: Map<string, string>;
  projectDenyPatterns?: string[];
  now?: () => number;
}

export function createSecurityManager(deps: CreateSecurityManagerDeps): SecurityManager {
  const { vault, projectDenyPatterns = [], now = () => Date.now() } = deps;

  const scrubFn = createScrubber(vault);
  const allPatterns = [...CANONICAL_DENY_PATTERNS, ...projectDenyPatterns];
  const overrideStore = new Map<string, number>();

  return {
    scrub(value: unknown): unknown {
      return scrubFn(value);
    },

    injectSecrets(template: string): string {
      return template.replace(/\{\{vault\.([^}]+)\}\}/g, (match, key: string) => {
        const val = vault.get(key);
        return val !== undefined ? val : match;
      });
    },

    isDenied(cmd: string): { denied: boolean; pattern?: string } {
      return matchDenyPattern(cmd, allPatterns);
    },

    unlockOverride(runId: string, cmd: string, ttlMs: number): void {
      overrideStore.set(`${runId}\0${cmd}`, now() + ttlMs);
    },

    isOverrideActive(runId: string, cmd: string): boolean {
      const expiry = overrideStore.get(`${runId}\0${cmd}`);
      return expiry !== undefined && now() < expiry;
    },
  };
}
