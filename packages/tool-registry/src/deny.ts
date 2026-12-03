export const CANONICAL_DENY_PATTERNS: readonly string[] = Object.freeze([
  // Destructive filesystem
  'rm\\s+-rf',
  '\\bmkfs\\b',
  'dd\\s+if=/dev/(zero|random|urandom|null)',
  // Fork bomb (matches `(){` sequence that defines the self-calling function)
  '\\(\\)\\{',
  // Database destruction
  'drop\\s+database',
  'drop\\s+table',
  'truncate\\s+table',
  // DELETE without WHERE clause (negative lookahead)
  'delete\\s+from\\b(?![\\s\\S]*\\bwhere\\b)',
  // System
  '\\bshutdown\\b',
  '\\breboot\\b',
  'systemctl\\s+stop\\b',
  // kill -9 PID=1 (init/systemd) but NOT kill -9 12345
  'kill\\s+-9\\s+1(?!\\d)',
  // Network firewall
  'iptables\\s+-F\\b',
  '\\bufw\\s+disable\\b',
  // Container / orchestration
  'docker\\s+rm\\s+.*-f',
  'docker\\s+system\\s+prune',
  'kubectl\\s+delete\\b',
  // Secret leaks — env files
  'cat\\s+.*\\.env\\b',
  'cat\\s+.*\\.bash_history',
  'cat\\s+.*\\.enc\\b',
  // Secret leaks — env var echo (API_KEY, TOKEN, SECRET, etc.)
  '\\$[A-Z_]*(API_KEY|AUTH_TOKEN|TOKEN|SECRET|PASSWORD|CREDENTIALS)\\b',
]);

export interface DenyMatchResult {
  denied: boolean;
  pattern?: string;
}

export function matchDenyPattern(cmd: string, patterns: readonly string[]): DenyMatchResult {
  for (const pattern of patterns) {
    let matched = false;
    try {
      matched = new RegExp(pattern, 'i').test(cmd);
    } catch {
      // pattern is not valid regex; fall through to substring check
    }
    if (!matched) {
      matched = cmd.toLowerCase().includes(pattern.toLowerCase());
    }
    if (matched) {
      return { denied: true, pattern };
    }
  }
  return { denied: false };
}
