import type { Database } from 'bun:sqlite';
import { sqliteTransaction } from '../../domain/sqlite-values';
import { requireCoordinatorForeignKeys } from './schema';

export function migrateApprovalSchema(db: Database): void {
  requireCoordinatorForeignKeys(db);
  sqliteTransaction(db, 'immediate', () => {
    db.exec('CREATE TABLE IF NOT EXISTS tc_approval_schema (version INTEGER PRIMARY KEY CHECK (version = 1)) STRICT');
    const applied = db.query<{ version: number }, []>('SELECT version FROM tc_approval_schema').get();
    if (applied?.version === 1) return;
    if (applied !== null) throw new Error('Unsupported coordinator approval schema');
    db.exec(`
      CREATE TABLE tc_approvals (
        workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, objective_id TEXT NOT NULL, task_id TEXT NOT NULL,
        approval_id TEXT NOT NULL, source_id TEXT NOT NULL, source_revision INTEGER NOT NULL CHECK (source_revision >= 0),
        digest TEXT NOT NULL CHECK (length(digest) = 64),
        purpose TEXT NOT NULL, instructions TEXT NOT NULL,
        proposed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK (expires_at > proposed_at),
        resolution TEXT CHECK (resolution IN ('approved', 'rejected')), mutation_id TEXT,
        resolved_by TEXT, resolved_at INTEGER, revoked_at INTEGER,
        CHECK ((resolution IS NULL AND mutation_id IS NULL AND resolved_by IS NULL AND resolved_at IS NULL)
          OR (resolution IS NOT NULL AND mutation_id IS NOT NULL AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolved_at >= proposed_at)),
        CHECK (revoked_at IS NULL OR (resolution IS NOT NULL AND resolution = 'approved' AND resolved_at IS NOT NULL AND revoked_at >= resolved_at)),
        PRIMARY KEY (workspace_id, approval_id),
        UNIQUE (workspace_id, source_id, source_revision),
        UNIQUE (workspace_id, mutation_id),
        FOREIGN KEY (workspace_id, project_id, objective_id, task_id)
          REFERENCES tc_tasks(workspace_id, project_id, objective_id, task_id)
      ) STRICT;
      INSERT INTO tc_approval_schema (version) VALUES (1);
    `);
  });
}
