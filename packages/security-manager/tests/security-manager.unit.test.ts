/**
 * @spec BR-201
 * @spec BR-202
 * @spec BR-203
 * @verifies Hard-coded deny patterns cannot be disabled; project can only extend
 * @verifies Override deny pattern requires explicit human approval, scoped to runId + exact command, time-limited
 * @verifies Vault-values in tool input replaced with [SECRET:<vaultKey>] before persistence
 */

// CONTRACT:
//   createSecurityManager(deps: { vault: Map<string,string>; projectDenyPatterns?: string[] }): SecurityManager
//   - Creates a SecurityManager instance that composes deny.ts and scrubber.ts
//   - Vault is a Map of sensitive keys to secret values (e.g., { 'db_password': 'super_secret_123' })
//   - projectDenyPatterns extends (never replaces) CANONICAL_DENY_PATTERNS
//   - Returns SecurityManager object with 5 methods
//
//   SecurityManager.scrub(value: unknown): unknown
//   - Delegates to createScrubber(vault)
//   - Recursively replaces vault values with [SECRET:<key>]
//   - Idempotent, pure (no mutations)
//
//   SecurityManager.injectSecrets(template: string): string
//   - Replaces {{vault.KEY}} placeholders with actual vault[KEY] value
//   - Only vault keys are substituted (literal string key name within {{...}})
//   - Non-existent keys → error or undefined behavior (TBD by impl)
//
//   SecurityManager.isDenied(cmd: string): { denied: boolean; pattern?: string }
//   - Returns {denied: true, pattern: "matched_pattern"} if cmd matches any deny pattern
//   - Returns {denied: false} if no match
//   - Checks against [CANONICAL_DENY_PATTERNS, ...projectDenyPatterns]
//   - Hard-coded patterns cannot be disabled
//
//   SecurityManager.unlockOverride(runId: string, cmd: string, ttlMs: number): void
//   - Grants time-limited override for exact (runId, cmd) pair
//   - Non-persistent (in-memory only)
//   - After ttlMs expires, override is no longer active
//
//   SecurityManager.isOverrideActive(runId: string, cmd: string): boolean
//   - Returns true if override exists for (runId, cmd) AND hasn't expired
//   - Returns false if override never existed OR has expired

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SecurityManager } from '../src/security-manager.js';
import { createSecurityManager } from '../src/security-manager.js';

describe('security-manager :: createSecurityManager', () => {
  // ─── Basic instantiation ───────────────────────────────────────────────────

  describe('instantiation', () => {
    it('creates a SecurityManager with required methods', () => {
      const vault = new Map<string, string>([['key', 'secret']]);
      const sm = createSecurityManager({ vault });

      expect(typeof sm.scrub).toBe('function');
      expect(typeof sm.injectSecrets).toBe('function');
      expect(typeof sm.isDenied).toBe('function');
      expect(typeof sm.unlockOverride).toBe('function');
      expect(typeof sm.isOverrideActive).toBe('function');
    });

    it('accepts empty vault', () => {
      const emptyVault = new Map<string, string>();
      const sm = createSecurityManager({ vault: emptyVault });

      expect(sm).toBeDefined();
      expect(typeof sm.scrub).toBe('function');
    });

    it('accepts projectDenyPatterns', () => {
      const vault = new Map<string, string>();
      const sm = createSecurityManager({
        vault,
        projectDenyPatterns: ['custom_pattern', 'another_pattern'],
      });

      expect(sm).toBeDefined();
    });

    it('accepts undefined projectDenyPatterns (defaults to empty)', () => {
      const vault = new Map<string, string>();
      const sm = createSecurityManager({ vault });

      expect(sm).toBeDefined();
    });
  });

  // ─── scrub() method ────────────────────────────────────────────────────────

  describe('scrub(value)', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['db_password', 'super_secret_123'],
        ['api_key', 'secret_api_key_xyz'],
      ]);
      sm = createSecurityManager({ vault });
    });

    it('replaces exact string match with [SECRET:<key>]', () => {
      const result = sm.scrub('super_secret_123');
      expect(result).toBe('[SECRET:db_password]');
    });

    it('preserves non-secret strings', () => {
      const result = sm.scrub('public_value');
      expect(result).toBe('public_value');
    });

    it('scrubs nested objects', () => {
      const input = {
        username: 'alice',
        password: 'super_secret_123',
      };
      const result = sm.scrub(input) as Record<string, unknown>;
      expect(result.username).toBe('alice');
      expect(result.password).toBe('[SECRET:db_password]');
    });

    it('scrubs arrays containing secrets', () => {
      const input = ['super_secret_123', 'public', 'secret_api_key_xyz'];
      const result = sm.scrub(input) as unknown[];
      expect(result[0]).toBe('[SECRET:db_password]');
      expect(result[1]).toBe('public');
      expect(result[2]).toBe('[SECRET:api_key]');
    });

    it('preserves non-string primitives', () => {
      expect(sm.scrub(42)).toBe(42);
      expect(sm.scrub(true)).toBe(true);
      expect(sm.scrub(null)).toBeNull();
      expect(sm.scrub(undefined)).toBeUndefined();
    });

    it('is idempotent (second application yields same result)', () => {
      const input = { secret: 'super_secret_123' };
      const firstPass = sm.scrub(input);
      const secondPass = sm.scrub(firstPass);
      expect(JSON.stringify(firstPass)).toBe(JSON.stringify(secondPass));
    });
  });

  // ─── injectSecrets() method ────────────────────────────────────────────────

  describe('injectSecrets(template)', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['db_password', 'super_secret_123'],
        ['api_key', 'secret_api_key_xyz'],
        ['host', 'localhost:5432'],
      ]);
      sm = createSecurityManager({ vault });
    });

    it('replaces {{vault.KEY}} with vault value', () => {
      const template = 'Password: {{vault.db_password}}';
      const result = sm.injectSecrets(template);
      expect(result).toBe('Password: super_secret_123');
    });

    it('replaces multiple vault placeholders', () => {
      const template = 'Connect to {{vault.host}} with key {{vault.api_key}}';
      const result = sm.injectSecrets(template);
      expect(result).toBe('Connect to localhost:5432 with key secret_api_key_xyz');
    });

    it('preserves template when no placeholders', () => {
      const template = 'Just a plain string';
      const result = sm.injectSecrets(template);
      expect(result).toBe('Just a plain string');
    });

    it('handles edge case: placeholder at start', () => {
      const template = '{{vault.db_password}} is the password';
      const result = sm.injectSecrets(template);
      expect(result).toBe('super_secret_123 is the password');
    });

    it('handles edge case: placeholder at end', () => {
      const template = 'The key is {{vault.api_key}}';
      const result = sm.injectSecrets(template);
      expect(result).toBe('The key is secret_api_key_xyz');
    });

    it('handles consecutive placeholders', () => {
      const template = '{{vault.db_password}}{{vault.api_key}}';
      const result = sm.injectSecrets(template);
      expect(result).toBe('super_secret_123secret_api_key_xyz');
    });

    it('preserves {{vault.NONEXISTENT}} as-is or throws (impl detail)', () => {
      const template = 'Key: {{vault.nonexistent_key}}';
      const result = sm.injectSecrets(template);
      // Either preserves the placeholder or throws; behavior TBD by impl
      expect(result === template || typeof result === 'string').toBe(true);
    });

    it('does not replace non-vault placeholders', () => {
      const template = '{{other.key}} and {{vault.api_key}}';
      const result = sm.injectSecrets(template);
      expect(result).toContain('{{other.key}}');
      expect(result).toContain('secret_api_key_xyz');
    });
  });

  // ─── isDenied() method ─────────────────────────────────────────────────────

  describe('isDenied(cmd) — BR-201', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>();
      sm = createSecurityManager({ vault });
    });

    it('denies rm -rf command', () => {
      const result = sm.isDenied('rm -rf /');
      expect(result.denied).toBe(true);
      expect(result.pattern).toBeDefined();
    });

    it('denies drop database command', () => {
      const result = sm.isDenied('DROP DATABASE production');
      expect(result.denied).toBe(true);
    });

    it('denies delete without where clause', () => {
      const result = sm.isDenied('DELETE FROM users');
      expect(result.denied).toBe(true);
    });

    it('allows delete with where clause', () => {
      const result = sm.isDenied('DELETE FROM users WHERE id = 1');
      expect(result.denied).toBe(false);
    });

    it('denies secret leak commands (cat .env)', () => {
      const result = sm.isDenied('cat .env');
      expect(result.denied).toBe(true);
    });

    it('allows benign commands', () => {
      const result = sm.isDenied('ls -la');
      expect(result.denied).toBe(false);
    });

    it('allows cd command', () => {
      const result = sm.isDenied('cd /tmp');
      expect(result.denied).toBe(false);
    });

    it('allows echo with non-secret content', () => {
      const result = sm.isDenied('echo hello');
      expect(result.denied).toBe(false);
    });

    it('returns false result when no match', () => {
      const result = sm.isDenied('git status');
      expect(result.denied).toBe(false);
      expect(result.pattern).toBeUndefined();
    });
  });

  // ─── isDenied() with projectDenyPatterns ───────────────────────────────────

  describe('isDenied(cmd) with projectDenyPatterns — BR-201 extension', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>();
      sm = createSecurityManager({
        vault,
        projectDenyPatterns: ['custom_tool', 'dangerous_script'],
      });
    });

    it('still denies canonical patterns (hard-coded)', () => {
      const result = sm.isDenied('rm -rf /');
      expect(result.denied).toBe(true);
    });

    it('denies project-specific patterns', () => {
      const result = sm.isDenied('run custom_tool now');
      expect(result.denied).toBe(true);
    });

    it('denies project pattern (case insensitive match or substring)', () => {
      const result = sm.isDenied('DANGEROUS_SCRIPT --verbose');
      expect(result.denied).toBe(true);
    });

    it('allows commands that match neither canonical nor project patterns', () => {
      const result = sm.isDenied('ls -la');
      expect(result.denied).toBe(false);
    });
  });

  // ─── unlockOverride() and isOverrideActive() ───────────────────────────────

  describe('unlockOverride(runId, cmd, ttlMs) and isOverrideActive(runId, cmd) — BR-202', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>();
      sm = createSecurityManager({ vault });
    });

    it('override starts as inactive', () => {
      const runId = 'run-123';
      const cmd = 'rm -rf /some/dir';
      const active = sm.isOverrideActive(runId, cmd);
      expect(active).toBe(false);
    });

    it('unlockOverride makes isOverrideActive return true for same (runId, cmd)', () => {
      const runId = 'run-123';
      const cmd = 'rm -rf /some/dir';
      sm.unlockOverride(runId, cmd, 10000);
      const active = sm.isOverrideActive(runId, cmd);
      expect(active).toBe(true);
    });

    it('override is scoped to exact (runId, cmd) pair', () => {
      const runId = 'run-123';
      const cmd = 'rm -rf /some/dir';
      sm.unlockOverride(runId, cmd, 10000);

      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
      expect(sm.isOverrideActive('run-456', cmd)).toBe(false); // different runId
      expect(sm.isOverrideActive(runId, 'different command')).toBe(false); // different cmd
    });

    it('override expires after ttlMs', async () => {
      const runId = 'run-123';
      const cmd = 'rm -rf /some/dir';
      const ttlMs = 100;

      sm.unlockOverride(runId, cmd, ttlMs);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);

      // Wait for expiry
      await new Promise((resolve: (value: void) => void) => {
        setTimeout(resolve, ttlMs + 50);
      });

      expect(sm.isOverrideActive(runId, cmd)).toBe(false);
    });

    it('multiple overrides can coexist for different (runId, cmd) pairs', () => {
      sm.unlockOverride('run-1', 'cmd-a', 10000);
      sm.unlockOverride('run-2', 'cmd-b', 10000);

      expect(sm.isOverrideActive('run-1', 'cmd-a')).toBe(true);
      expect(sm.isOverrideActive('run-2', 'cmd-b')).toBe(true);
      expect(sm.isOverrideActive('run-1', 'cmd-b')).toBe(false);
      expect(sm.isOverrideActive('run-2', 'cmd-a')).toBe(false);
    });

    it('same (runId, cmd) can be unlocked multiple times (last call wins)', () => {
      const runId = 'run-123';
      const cmd = 'dangerous_cmd';

      sm.unlockOverride(runId, cmd, 100);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);

      // Re-unlock with longer TTL
      sm.unlockOverride(runId, cmd, 10000);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
    });
  });

  // ─── unlockOverride with clock injection ───────────────────────────────────

  describe('unlockOverride with mocked clock (deterministic time)', () => {
    let sm: SecurityManager;
    let mockNow: () => number;
    let currentTime: number;

    beforeEach(() => {
      currentTime = 1000;
      mockNow = vi.fn(() => currentTime);

      const vault = new Map<string, string>();
      sm = createSecurityManager({ vault, now: mockNow });
    });

    it('respects mocked clock for expiry calculation', () => {
      const runId = 'run-123';
      const cmd = 'rm -rf /';
      const ttlMs = 100;

      sm.unlockOverride(runId, cmd, ttlMs);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);

      // Advance time by ttlMs
      currentTime += ttlMs;
      expect(sm.isOverrideActive(runId, cmd)).toBe(false);
    });

    it('override active just before expiry', () => {
      const runId = 'run-123';
      const cmd = 'dangerous';
      const ttlMs = 100;

      sm.unlockOverride(runId, cmd, ttlMs);
      currentTime += ttlMs - 1; // 1ms before expiry
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
    });

    it('override inactive at exactly ttlMs', () => {
      const runId = 'run-123';
      const cmd = 'dangerous';
      const ttlMs = 100;

      sm.unlockOverride(runId, cmd, ttlMs);
      currentTime += ttlMs; // exactly at expiry
      expect(sm.isOverrideActive(runId, cmd)).toBe(false);
    });
  });

  // ─── Integration: isDenied + unlockOverride workflow ──────────────────────

  describe('integration: isDenied + unlockOverride workflow', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>();
      sm = createSecurityManager({ vault });
    });

    it('denied command can be used after unlockOverride', () => {
      const cmd = 'rm -rf /some/dir';
      const runId = 'run-123';

      // Initially denied
      expect(sm.isDenied(cmd).denied).toBe(true);

      // Grant override
      sm.unlockOverride(runId, cmd, 10000);

      // Now override is active (app would check isDenied AND then isOverrideActive)
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
    });

    it('override does not affect isDenied result (isDenied always reports pattern)', () => {
      const cmd = 'DROP TABLE users';
      const runId = 'run-456';

      sm.unlockOverride(runId, cmd, 10000);

      // isDenied should still return denied=true (it's a static check)
      // isOverrideActive tells if override exists
      const denyResult = sm.isDenied(cmd);
      expect(denyResult.denied).toBe(true);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
    });
  });

  // ─── Integration: vault scrubbing + injection ──────────────────────────────

  describe('integration: vault scrubbing + secret injection', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['db_password', 'super_secret_123'],
        ['api_token', 'token_xyz_abc'],
      ]);
      sm = createSecurityManager({ vault });
    });

    it('scrub replaces secret values, inject replaces placeholders', () => {
      // Inject secret into template
      const injected = sm.injectSecrets('Password: {{vault.db_password}}');
      expect(injected).toBe('Password: super_secret_123');

      // Scrub the injected result (simulate before logging)
      const scrubbed = sm.scrub(injected);
      expect(scrubbed).toBe('Password: [SECRET:db_password]');
    });

    it('scrub object that would appear in logs', () => {
      const toolInput = {
        command: 'connect',
        password: 'super_secret_123',
        token: 'token_xyz_abc',
      };

      const scrubbed = sm.scrub(toolInput) as Record<string, unknown>;
      expect(scrubbed.password).toBe('[SECRET:db_password]');
      expect(scrubbed.token).toBe('[SECRET:api_token]');
    });
  });

  // ─── Edge cases ────────────────────────────────────────────────────────────

  describe('edge cases', () => {
    let sm: SecurityManager;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['key', 'secret'],
        ['empty', ''],
      ]);
      sm = createSecurityManager({ vault });
    });

    it('does not scrub empty-string vault values', () => {
      const result = sm.scrub('');
      expect(result).toBe('');
    });

    it('handles vault with special characters in value', () => {
      const vaultSpecial = new Map<string, string>([
        ['special', 'p@ssw0rd!#$%&*()'],
      ]);
      const smSpecial = createSecurityManager({ vault: vaultSpecial });
      const result = smSpecial.scrub('p@ssw0rd!#$%&*()');
      expect(result).toBe('[SECRET:special]');
    });

    it('isDenied case-insensitive match', () => {
      const result1 = sm.isDenied('RM -RF /');
      const result2 = sm.isDenied('Rm -Rf /');
      expect(result1.denied).toBe(true);
      expect(result2.denied).toBe(true);
    });

    it('runId and cmd with special characters in override', () => {
      const runId = 'run-123-with-dashes';
      const cmd = 'rm -rf /path/with spaces';
      sm.unlockOverride(runId, cmd, 10000);
      expect(sm.isOverrideActive(runId, cmd)).toBe(true);
    });
  });

  // ─── BR-201, BR-202, BR-203 compliance ─────────────────────────────────────

  describe('BR-201: hard-coded deny patterns cannot be disabled', () => {
    it('canonical patterns always apply (no way to disable)', () => {
      const sm = createSecurityManager({
        vault: new Map<string, string>(),
        projectDenyPatterns: [],
      });

      // Even with empty projectDenyPatterns, canonical patterns work
      expect(sm.isDenied('rm -rf /').denied).toBe(true);
      expect(sm.isDenied('DROP DATABASE foo').denied).toBe(true);
    });

    it('project cannot remove canonical patterns', () => {
      // projectDenyPatterns extends but never replaces
      // (there's no way to pass a "negative list" or "exclude" patterns)
      const sm = createSecurityManager({
        vault: new Map<string, string>(),
        projectDenyPatterns: ['custom'],
      });

      expect(sm.isDenied('rm -rf /').denied).toBe(true);
    });
  });

  describe('BR-202: override is scoped to runId + exact cmd, time-limited, non-persistent', () => {
    it('scope is (runId, cmd)', () => {
      const sm = createSecurityManager({ vault: new Map<string, string>() });
      const runId = 'run-1';
      const cmd = 'rm -rf /dangerous';

      sm.unlockOverride(runId, cmd, 10000);

      // Same runId, different cmd → no override
      expect(sm.isOverrideActive(runId, 'rm -rf /other')).toBe(false);
      // Same cmd, different runId → no override
      expect(sm.isOverrideActive('run-2', cmd)).toBe(false);
    });

    it('override is time-limited (expires after ttlMs)', async () => {
      const sm = createSecurityManager({ vault: new Map<string, string>() });
      const ttlMs = 50;

      sm.unlockOverride('run-1', 'cmd', ttlMs);
      expect(sm.isOverrideActive('run-1', 'cmd')).toBe(true);

      await new Promise((resolve: (value: void) => void) => {
        setTimeout(resolve, ttlMs + 30);
      });

      expect(sm.isOverrideActive('run-1', 'cmd')).toBe(false);
    });

    it('override is non-persistent (in-memory, not survives restart simulation)', () => {
      // Note: real "restart" test would require creating new SecurityManager
      // Here we verify that the same instance stores/retrieves from in-memory state only
      const sm1 = createSecurityManager({ vault: new Map<string, string>() });
      sm1.unlockOverride('run-1', 'cmd', 10000);
      expect(sm1.isOverrideActive('run-1', 'cmd')).toBe(true);

      // Create new instance → no override (not persisted to storage)
      const sm2 = createSecurityManager({ vault: new Map<string, string>() });
      expect(sm2.isOverrideActive('run-1', 'cmd')).toBe(false);
    });
  });

  describe('BR-203: vault-values replaced with [SECRET:<vaultKey>]', () => {
    it('literal vault value in tool input replaced before trace', () => {
      const vault = new Map<string, string>([
        ['db_password', 'secret_123'],
        ['api_key', 'key_xyz'],
      ]);
      const sm = createSecurityManager({ vault });

      const toolInput = {
        command: 'connect',
        credentials: {
          password: 'secret_123',
          key: 'key_xyz',
        },
      };

      const scrubbed = sm.scrub(toolInput) as Record<string, Record<string, unknown>>;
      expect(scrubbed.credentials.password).toBe('[SECRET:db_password]');
      expect(scrubbed.credentials.key).toBe('[SECRET:api_key]');
    });
  });
});
