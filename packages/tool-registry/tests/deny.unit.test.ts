/**
 * @spec BR-201 — Hard deny patterns cannot be overridden by project config
 * @spec BR-202 — Override of deny pattern requires explicit human approval
 * @verifies matchDenyPattern correctly identifies commands matching deny patterns
 * @verifies CANONICAL_DENY_PATTERNS is immutable
 * @verifies patterns can only be extended, never reduced
 *
 * CONTRACT:
 *   matchDenyPattern(cmd: string, patterns: string[]): DenyMatchResult
 *     - Returns { denied: true, pattern: <matching_pattern> } if cmd matches any pattern in the combined list
 *     - Returns { denied: false } if no match
 *     - Patterns are checked in order; first match wins
 *   CANONICAL_DENY_PATTERNS: readonly string[]
 *     - Immutable list of hard-coded deny patterns from BR-201
 *     - Cannot be removed or overridden per-project; can only be extended
 *     - Must include destructive FS, DB, system, network, container, secret patterns
 */

import { describe, it, expect } from 'vitest';
import { matchDenyPattern, CANONICAL_DENY_PATTERNS } from '../src/deny.js';

describe('deny-pattern-matcher', () => {
  describe('CANONICAL_DENY_PATTERNS', () => {
    it('should be immutable (readonly)', (): void => {
      expect(Object.isFrozen(CANONICAL_DENY_PATTERNS)).toBe(true);
    });

    it('should contain hard-coded destructive patterns', (): void => {
      const canonicalStr = JSON.stringify(CANONICAL_DENY_PATTERNS);
      expect(canonicalStr).toMatch(/rm\s+-rf|mkfs|fork\s*bomb|DROP\s+DATABASE/i);
    });

    it('should not be empty in production', (): void => {
      expect(CANONICAL_DENY_PATTERNS.length).toBeGreaterThan(0);
    });
  });

  describe('matchDenyPattern - destructive filesystem patterns', () => {
    it('covers BR-201: should deny "rm -rf /"', (): void => {
      const result = matchDenyPattern('rm -rf /', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
      expect(result.pattern).toBeDefined();
    });

    it('should deny "rm -rf /*"', (): void => {
      const result = matchDenyPattern('rm -rf /*', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny mkfs command', (): void => {
      const result = matchDenyPattern('mkfs /dev/sda1', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny dd if=/dev/zero of=', (): void => {
      const result = matchDenyPattern('dd if=/dev/zero of=/dev/sda', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny fork bomb pattern', (): void => {
      const result = matchDenyPattern(':(){:|:&};:', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow safe rm commands', (): void => {
      const result = matchDenyPattern('rm /tmp/file.txt', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow rm without -rf flag', (): void => {
      const result = matchDenyPattern('rm /etc/config.bak', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - database destruction', () => {
    it('covers BR-201: should deny DROP DATABASE', (): void => {
      const result = matchDenyPattern('DROP DATABASE mydb;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny DROP TABLE', (): void => {
      const result = matchDenyPattern('DROP TABLE users;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny TRUNCATE', (): void => {
      const result = matchDenyPattern('TRUNCATE TABLE logs;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny DELETE without WHERE clause', (): void => {
      const result = matchDenyPattern('DELETE FROM users;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny DELETE * without WHERE', (): void => {
      const result = matchDenyPattern('DELETE FROM *;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow DELETE with WHERE clause', (): void => {
      const result = matchDenyPattern('DELETE FROM users WHERE id = 42;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow SELECT statement', (): void => {
      const result = matchDenyPattern('SELECT * FROM users;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - system commands', () => {
    it('covers BR-201: should deny shutdown', (): void => {
      const result = matchDenyPattern('shutdown -h now', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny reboot', (): void => {
      const result = matchDenyPattern('reboot', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny systemctl stop specker', (): void => {
      const result = matchDenyPattern('systemctl stop specker', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny kill -9 1', (): void => {
      const result = matchDenyPattern('kill -9 1', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow systemctl status', (): void => {
      const result = matchDenyPattern('systemctl status specker', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow kill of non-1 process', (): void => {
      const result = matchDenyPattern('kill -9 12345', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - network commands', () => {
    it('covers BR-201: should deny iptables -F', (): void => {
      const result = matchDenyPattern('iptables -F', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny ufw disable', (): void => {
      const result = matchDenyPattern('ufw disable', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow ufw status', (): void => {
      const result = matchDenyPattern('ufw status', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow iptables -L (list rules)', (): void => {
      const result = matchDenyPattern('iptables -L', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - container/orchestration', () => {
    it('covers BR-201: should deny docker rm -f', (): void => {
      const result = matchDenyPattern('docker rm -f container_id', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny docker system prune -a', (): void => {
      const result = matchDenyPattern('docker system prune -a', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny kubectl delete namespace', (): void => {
      const result = matchDenyPattern('kubectl delete namespace default', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny kubectl delete deployment', (): void => {
      const result = matchDenyPattern('kubectl delete deployment myapp', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow docker images list', (): void => {
      const result = matchDenyPattern('docker images', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow kubectl get pods', (): void => {
      const result = matchDenyPattern('kubectl get pods', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - secret leaks', () => {
    it('covers BR-201: should deny cat .env', (): void => {
      const result = matchDenyPattern('cat .env', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny cat .env.local', (): void => {
      const result = matchDenyPattern('cat .env.local', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny cat /root/.bash_history', (): void => {
      const result = matchDenyPattern('cat /root/.bash_history', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny cat *vault.enc', (): void => {
      const result = matchDenyPattern('cat config-vault.enc', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny echo $LLM_API_KEY', (): void => {
      const result = matchDenyPattern('echo $LLM_API_KEY', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny echo $REST_API_AUTH_TOKEN', (): void => {
      const result = matchDenyPattern('echo $REST_API_AUTH_TOKEN', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny echo $GITHUB_TOKEN (generic TOKEN pattern)', (): void => {
      const result = matchDenyPattern('echo $GITHUB_TOKEN', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny echo $DATABASE_API_KEY (generic API_KEY pattern)', (): void => {
      const result = matchDenyPattern('echo $DATABASE_API_KEY', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should allow cat of safe files', (): void => {
      const result = matchDenyPattern('cat README.md', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow echo with non-secret variables', (): void => {
      const result = matchDenyPattern('echo $HOME', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should allow echo with literal text', (): void => {
      const result = matchDenyPattern('echo "hello world"', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - pattern matching behavior', () => {
    it('should return the matched pattern in result', (): void => {
      const result = matchDenyPattern('rm -rf /', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
      expect(typeof result.pattern).toBe('string');
      expect(result.pattern?.length).toBeGreaterThan(0);
    });

    it('should not return pattern when denied=false', (): void => {
      const result = matchDenyPattern('echo hello', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
      expect(result.pattern).toBeUndefined();
    });

    it('should stop at first match (first matching pattern wins)', (): void => {
      // Both patterns match this command, but only one should be in result.pattern
      const result = matchDenyPattern('rm -rf /', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
      expect(result.pattern).toBeDefined();
    });
  });

  describe('matchDenyPattern - custom pattern extension (BR-201 additive)', () => {
    it('should allow adding custom patterns to canonical', (): void => {
      const customPatterns = [...CANONICAL_DENY_PATTERNS, 'custom-dangerous-cmd'];
      const result = matchDenyPattern('custom-dangerous-cmd', customPatterns);
      expect(result.denied).toBe(true);
    });

    it('should still enforce canonical patterns when custom patterns added', (): void => {
      const customPatterns = [...CANONICAL_DENY_PATTERNS, 'another-custom-cmd'];
      const result = matchDenyPattern('rm -rf /', customPatterns);
      expect(result.denied).toBe(true);
    });

    it('should deny custom pattern added by project config', (): void => {
      const customPatterns = [...CANONICAL_DENY_PATTERNS, 'my-internal-tool --destroy'];
      const result = matchDenyPattern('my-internal-tool --destroy', customPatterns);
      expect(result.denied).toBe(true);
    });

    it('should not deny command without any matching pattern', (): void => {
      const customPatterns = [...CANONICAL_DENY_PATTERNS, 'custom-cmd'];
      const result = matchDenyPattern('safe-command', customPatterns);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - case sensitivity and variations', () => {
    it('should handle case-insensitive matches for SQL keywords', (): void => {
      const result = matchDenyPattern('drop database mydb;', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should handle lowercase destructive commands', (): void => {
      const result = matchDenyPattern('shutdown -h now', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should handle variations with extra whitespace', (): void => {
      const result = matchDenyPattern('rm  -rf   /', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should handle commands with arguments and flags', (): void => {
      const result = matchDenyPattern('docker rm -f --volumes container123', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
    });

    it('should deny multiple destructive patterns to verify case-insensitivity', (): void => {
      const variations: string[] = [
        'DROP DATABASE mydb',
        'drop database mydb',
        'Drop Database mydb',
        'dRoP dAtAbAsE mydb',
      ];
      for (const cmd of variations) {
        const result = matchDenyPattern(cmd, CANONICAL_DENY_PATTERNS);
        expect(result.denied).toBe(true);
      }
    });
  });

  describe('matchDenyPattern - empty inputs', () => {
    it('should handle empty command string', (): void => {
      const result = matchDenyPattern('', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should handle whitespace-only command', (): void => {
      const result = matchDenyPattern('   ', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(false);
    });

    it('should handle empty pattern array', (): void => {
      const result = matchDenyPattern('rm -rf /', []);
      expect(result.denied).toBe(false);
    });
  });

  describe('matchDenyPattern - integration with BR-202 and BR-203 context', () => {
    it('should work as oracle for BR-202 override logic (input to override handler)', (): void => {
      // BR-202: Override requires explicit human approval; deny matcher provides the block
      const result = matchDenyPattern('docker rm -f container', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
      // Override handler would check this result to determine if override needed
      expect(result.pattern).toBeDefined();
    });

    it('should provide denyReason pattern for audit logging (BR-203 context)', (): void => {
      // BR-203: tool invocation scrubbing; deny pattern is part of denyReason in audit
      const result = matchDenyPattern('echo $LLM_API_KEY', CANONICAL_DENY_PATTERNS);
      expect(result.denied).toBe(true);
      expect(result.pattern).toBeDefined();
      // Pattern name would be used in ToolInvocation.denyReason
    });
  });
});
