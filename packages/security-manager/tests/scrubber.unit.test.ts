/**
 * @spec BR-203
 * @verifies Vault-values in tool input are replaced by [SECRET:<vaultKey>] before persistence and tracing
 * Tests for the secret scrubber — core security mechanism that redacts sensitive values from logs and traces.
 * Implementation must be idempotent and pure (no mutations of input or vault).
 */

// CONTRACT:
//   createScrubber(vault: Map<string,string>): (value: unknown) => unknown
//   - Recursively replaces vault values with [SECRET:<key>]
//   - Idempotent: multiple calls with same input → same output
//   - Pure: no side effects, original vault/input unchanged
//   - Handles JSON-serializable: objects, arrays, strings, numbers, booleans, null

import { describe, it, expect, beforeEach } from 'vitest';
import { createScrubber } from '../src/scrubber.js';

describe('secret-scrubber :: createScrubber', () => {
  // ─── Basic functionality ───────────────────────────────────────────────────

  describe('primitive strings', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([['db_password', 'super_secret_123']]);
      scrubber = createScrubber(vault);
    });

    it('replaces exact string match with [SECRET:<key>]', () => {
      const result = scrubber('super_secret_123');
      expect(result).toBe('[SECRET:db_password]');
    });

    it('replaces an embedded secret substring (BR-203)', () => {
      const result = scrubber('my_super_secret_123_here');
      expect(result).toBe('my_[SECRET:db_password]_here');
    });

    it('does not replace different string', () => {
      const result = scrubber('some_other_value');
      expect(result).toBe('some_other_value');
    });

    it('preserves non-string primitives (numbers)', () => {
      const result = scrubber(42);
      expect(result).toBe(42);
    });

    it('preserves non-string primitives (booleans)', () => {
      const result = scrubber(true);
      expect(result).toBe(true);
    });

    it('preserves null', () => {
      const result = scrubber(null);
      expect(result).toBeNull();
    });

    it('preserves undefined', () => {
      const result = scrubber(undefined);
      expect(result).toBeUndefined();
    });
  });

  // ─── Object properties ─────────────────────────────────────────────────────

  describe('nested object properties', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['api_key', 'secret_api_key_value'],
        ['db_pass', 'database_password_123'],
      ]);
      scrubber = createScrubber(vault);
    });

    it('replaces secret in object property values', () => {
      const input = { apiKey: 'secret_api_key_value', public: 'data' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.apiKey).toBe('[SECRET:api_key]');
      expect(result.public).toBe('data');
    });

    it('replaces secrets in deeply nested objects', () => {
      const input = {
        level1: {
          level2: {
            password: 'database_password_123',
          },
        },
      };
      const result = scrubber(input) as Record<string, Record<string, Record<string, unknown>>>;
      expect(result.level1.level2.password).toBe('[SECRET:db_pass]');
    });

    it('replaces multiple different secrets in same object', () => {
      const input = {
        apiKey: 'secret_api_key_value',
        dbPassword: 'database_password_123',
      };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.apiKey).toBe('[SECRET:api_key]');
      expect(result.dbPassword).toBe('[SECRET:db_pass]');
    });

    it('handles mixed secret and non-secret properties', () => {
      const input = {
        username: 'john',
        password: 'database_password_123',
        email: 'john@example.com',
        apiKey: 'secret_api_key_value',
      };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.username).toBe('john');
      expect(result.password).toBe('[SECRET:db_pass]');
      expect(result.email).toBe('john@example.com');
      expect(result.apiKey).toBe('[SECRET:api_key]');
    });
  });

  // ─── Array elements ───────────────────────────────────────────────────────

  describe('arrays', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['token', 'bearer_token_xyz'],
        ['secret', 'top_secret'],
      ]);
      scrubber = createScrubber(vault);
    });

    it('replaces secrets in array elements', () => {
      const input = ['bearer_token_xyz', 'public_value', 'top_secret'];
      const result = scrubber(input) as unknown[];
      expect(result[0]).toBe('[SECRET:token]');
      expect(result[1]).toBe('public_value');
      expect(result[2]).toBe('[SECRET:secret]');
    });

    it('handles nested arrays', () => {
      const input = [['bearer_token_xyz', 'top_secret'], ['another_public']];
      const result = scrubber(input) as unknown[][];
      expect(result[0][0]).toBe('[SECRET:token]');
      expect(result[0][1]).toBe('[SECRET:secret]');
      expect(result[1][0]).toBe('another_public');
    });

    it('handles empty arrays', () => {
      const input: unknown[] = [];
      const result = scrubber(input);
      expect(result).toEqual([]);
    });
  });

  // ─── Complex nested structures ────────────────────────────────────────────

  describe('complex nested structures', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([
        ['password', 'my_password_123'],
        ['key', 'my_secret_key'],
      ]);
      scrubber = createScrubber(vault);
    });

    it('handles objects with arrays containing secrets', () => {
      const input = {
        config: {
          secrets: ['my_password_123', 'my_secret_key'],
          public: ['value1', 'value2'],
        },
      };
      const result = scrubber(input) as Record<string, Record<string, unknown[]>>;
      const secrets = result.config.secrets as unknown[];
      expect(secrets[0]).toBe('[SECRET:password]');
      expect(secrets[1]).toBe('[SECRET:key]');
      expect(result.config.public).toEqual(['value1', 'value2']);
    });

    it('handles arrays of objects with secrets', () => {
      const input = [
        { password: 'my_password_123', username: 'alice' },
        { password: 'my_password_123', username: 'bob' },
      ];
      const result = scrubber(input) as Array<Record<string, unknown>>;
      expect(result[0].password).toBe('[SECRET:password]');
      expect(result[0].username).toBe('alice');
      expect(result[1].password).toBe('[SECRET:password]');
      expect(result[1].username).toBe('bob');
    });

    it('handles deeply nested mixed structures', () => {
      const input = {
        database: {
          primary: {
            credentials: {
              password: 'my_password_123',
              keys: ['my_secret_key', 'public_key'],
            },
          },
        },
      };
      const result = scrubber(input) as Record<string, Record<string, Record<string, Record<string, unknown>>>>;
      const creds = result.database.primary.credentials as Record<string, unknown>;
      expect(creds.password).toBe('[SECRET:password]');
      const keys = creds.keys as unknown[];
      expect(keys[0]).toBe('[SECRET:key]');
      expect(keys[1]).toBe('public_key');
    });
  });

  // ─── Idempotency ──────────────────────────────────────────────────────────

  describe('idempotency', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([['secret', 'secret_value']]);
      scrubber = createScrubber(vault);
    });

    it('applies idempotently: second application yields same result', () => {
      const input = { key: 'secret_value' };
      const firstPass = scrubber(input);
      const secondPass = scrubber(firstPass);
      expect(JSON.stringify(secondPass)).toBe(JSON.stringify(firstPass));
    });

    it('does not over-scrub already scrubbed values', () => {
      const alreadyScrubbed = { key: '[SECRET:secret]' };
      const result = scrubber(alreadyScrubbed) as Record<string, unknown>;
      expect(result.key).toBe('[SECRET:secret]');
    });
  });

  // ─── Purity / No side effects ────────────────────────────────────────────

  describe('purity (no side effects)', () => {
    it('does not mutate original input object', () => {
      const vault = new Map<string, string>([['pwd', 'secret_123']]);
      const scrubber = createScrubber(vault);
      const original = { password: 'secret_123', username: 'alice' };
      const originalStringified = JSON.stringify(original);

      scrubber(original);

      expect(JSON.stringify(original)).toBe(originalStringified);
    });

    it('does not mutate original input array', () => {
      const vault = new Map<string, string>([['token', 'secret_token']]);
      const scrubber = createScrubber(vault);
      const original = ['secret_token', 'public'];
      const originalStringified = JSON.stringify(original);

      scrubber(original);

      expect(JSON.stringify(original)).toBe(originalStringified);
    });

    it('does not mutate vault', () => {
      const vault = new Map<string, string>([['key', 'value']]);
      const scrubber = createScrubber(vault);
      const vaultSizeBefore = vault.size;

      scrubber({ secret: 'value' });

      expect(vault.size).toBe(vaultSizeBefore);
    });
  });

  // ─── Vault edge cases ──────────────────────────────────────────────────────

  describe('vault edge cases', () => {
    it('handles empty vault', () => {
      const emptyVault = new Map<string, string>();
      const scrubber = createScrubber(emptyVault);
      const input = { secret: 'any_value_123' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.secret).toBe('any_value_123');
    });

    it('handles single-entry vault', () => {
      const vault = new Map<string, string>([['only', 'only_secret']]);
      const scrubber = createScrubber(vault);
      const input = { secret: 'only_secret' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.secret).toBe('[SECRET:only]');
    });

    it('handles large vault with many entries', () => {
      const vault = new Map<string, string>();
      for (let i = 0; i < 100; i++) {
        vault.set(`key_${i}`, `secret_${i}`);
      }
      const scrubber = createScrubber(vault);
      const input = {
        s0: 'secret_0',
        s50: 'secret_50',
        s99: 'secret_99',
        public: 'public_value',
      };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.s0).toBe('[SECRET:key_0]');
      expect(result.s50).toBe('[SECRET:key_50]');
      expect(result.s99).toBe('[SECRET:key_99]');
      expect(result.public).toBe('public_value');
    });

    it('handles vault values that contain special characters', () => {
      const vault = new Map<string, string>([
        ['special', 'p@ssw0rd!#$%&*()[]{}|:;<>?,.`~'],
      ]);
      const scrubber = createScrubber(vault);
      const input = { password: 'p@ssw0rd!#$%&*()[]{}|:;<>?,.`~' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.password).toBe('[SECRET:special]');
    });

    it('does not scrub empty-string vault values (cannot mark an empty secret)', () => {
      const vault = new Map<string, string>([['empty', '']]);
      const scrubber = createScrubber(vault);
      const input = { field: '' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.field).toBe('');
    });

    it('handles vault keys with special characters in replacement', () => {
      const vault = new Map<string, string>([
        ['my-key.with/special@chars', 'secret_value'],
      ]);
      const scrubber = createScrubber(vault);
      const input = { secret: 'secret_value' };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.secret).toBe('[SECRET:my-key.with/special@chars]');
    });
  });

  // ─── JSON-serializable edge cases ──────────────────────────────────────────

  describe('JSON-serializable edge cases', () => {
    let scrubber: (value: unknown) => unknown;

    beforeEach(() => {
      const vault = new Map<string, string>([['num', '42']]);
      scrubber = createScrubber(vault);
    });

    it('distinguishes between string "42" and number 42', () => {
      const input = { stringNum: '42', actualNum: 42 };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.stringNum).toBe('[SECRET:num]');
      expect(result.actualNum).toBe(42);
    });

    it('handles boolean false (not replaced)', () => {
      const input = { flag: false };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.flag).toBe(false);
    });

    it('handles numeric zero', () => {
      const input = { count: 0 };
      const result = scrubber(input) as Record<string, unknown>;
      expect(result.count).toBe(0);
    });

    it('returns same reference for unmodified primitives', () => {
      const num = 42;
      const result = scrubber(num);
      expect(result).toBe(42);
    });
  });

  // ─── BR-203 compliance ────────────────────────────────────────────────────

  describe('BR-203: vault-values replaced before persistence', () => {
    it('replaces all vault values in tool input before trace', () => {
      const testToken = 'fake-api-token';
      const testPassword = 'fake-db-password';
      const vault = new Map<string, string>([
        ['api_token', testToken],
        ['db_password', testPassword],
      ]);
      const scrubber = createScrubber(vault);

      const toolInput = {
        command: 'connect',
        credentials: {
          token: testToken,
          password: testPassword,
        },
      };

      const scrubbed = scrubber(toolInput) as Record<string, Record<string, unknown>>;
      expect(scrubbed.credentials.token).toBe('[SECRET:api_token]');
      expect(scrubbed.credentials.password).toBe('[SECRET:db_password]');
    });
  });

  // ─── Type safety ──────────────────────────────────────────────────────────

  describe('type safety', () => {
    it('accepts unknown input type and returns unknown', () => {
      const vault = new Map<string, string>([['key', 'value']]);
      const scrubber = createScrubber(vault);

      const input: unknown = { secret: 'value' };
      const result: unknown = scrubber(input);

      expect(typeof result).toBe('object');
    });

    it('handles function reference as input (non-serializable)', () => {
      const vault = new Map<string, string>([['key', 'value']]);
      const scrubber = createScrubber(vault);
      const fn = (): void => {};

      const result = scrubber(fn);
      expect(typeof result).toBe('function');
    });
  });
});
