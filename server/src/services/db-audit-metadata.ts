import type { DatabaseSync } from 'node:sqlite';

/** Existing audit-trigger probe, injected so offline operators never import/open the global DB. */
export function auditTriggerNames(conn: Pick<DatabaseSync, 'prepare'>): Set<string> {
  return new Set((conn.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]).map(row => row.name));
}
