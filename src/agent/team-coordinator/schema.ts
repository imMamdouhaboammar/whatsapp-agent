import type { Database } from 'bun:sqlite';
import { sqliteTransaction } from '../../domain/sqlite-values';

const SCHEMA_VERSION = 1;

const migration = `
  CREATE TABLE tc_projects (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id)
  ) STRICT;
  CREATE TABLE tc_objectives (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, objective_id),
    FOREIGN KEY (workspace_id, project_id)
      REFERENCES tc_projects(workspace_id, project_id)
  ) STRICT;
  CREATE TABLE tc_tasks (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    state TEXT NOT NULL,
    task_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, objective_id, task_id),
    UNIQUE (workspace_id, task_id),
    FOREIGN KEY (workspace_id, project_id, objective_id)
      REFERENCES tc_objectives(workspace_id, project_id, objective_id)
  ) STRICT;
  CREATE INDEX tc_tasks_project_state ON tc_tasks(workspace_id, project_id, state, task_id);
  CREATE TABLE tc_criteria (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    criterion_id TEXT NOT NULL,
    criterion_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, objective_id, task_id, criterion_id),
    UNIQUE (workspace_id, criterion_id),
    FOREIGN KEY (workspace_id, project_id, objective_id, task_id)
      REFERENCES tc_tasks(workspace_id, project_id, objective_id, task_id)
  ) STRICT;
  CREATE TABLE tc_evidence (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    supersedes_id TEXT,
    evidence_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, objective_id, task_id, evidence_id),
    UNIQUE (workspace_id, evidence_id),
    FOREIGN KEY (workspace_id, project_id, objective_id, task_id)
      REFERENCES tc_tasks(workspace_id, project_id, objective_id, task_id),
    FOREIGN KEY (workspace_id, project_id, objective_id, task_id, supersedes_id)
      REFERENCES tc_evidence(workspace_id, project_id, objective_id, task_id, evidence_id)
  ) STRICT;
  CREATE INDEX tc_evidence_task_time ON tc_evidence(workspace_id, task_id, observed_at, evidence_id);
  CREATE TABLE tc_events (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1),
    kind TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
    input_digest TEXT NOT NULL CHECK (length(input_digest) = 64),
    event_json TEXT NOT NULL CHECK (length(CAST(event_json AS BLOB)) <= 16384),
    PRIMARY KEY (workspace_id, event_id),
    UNIQUE (workspace_id, task_id, revision),
    UNIQUE (workspace_id, project_id, objective_id, task_id, event_id),
    FOREIGN KEY (workspace_id, project_id, objective_id, task_id)
      REFERENCES tc_tasks(workspace_id, project_id, objective_id, task_id)
  ) STRICT;
  CREATE TABLE tc_outbox (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    outbox_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state = 'pending'),
    due_at INTEGER NOT NULL CHECK (due_at >= 0),
    PRIMARY KEY (workspace_id, outbox_id),
    UNIQUE (workspace_id, event_id),
    FOREIGN KEY (workspace_id, project_id, objective_id, task_id, event_id)
      REFERENCES tc_events(workspace_id, project_id, objective_id, task_id, event_id)
  ) STRICT;
  CREATE INDEX tc_outbox_due ON tc_outbox(workspace_id, state, due_at, outbox_id);
`;

export function requireCoordinatorForeignKeys(db: Database): void {
  const flags = db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys').get();
  if (flags?.foreign_keys !== 1) throw new Error('Team Coordinator requires SQLite foreign keys');
}

export function migrateCoordinatorSchema(db: Database): void {
  requireCoordinatorForeignKeys(db);
  sqliteTransaction(db, 'immediate', () => {
    db.exec(`CREATE TABLE IF NOT EXISTS tc_schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL CHECK (version >= 1)
    ) STRICT;`);
    const current = db.query<{ version: number }, []>(
      'SELECT version FROM tc_schema_migrations ORDER BY version DESC LIMIT 1',
    ).get()?.version;
    if (current === SCHEMA_VERSION) return;
    if (current !== undefined) throw new Error('Unsupported Team Coordinator schema version');
    db.exec(migration);
    db.query('INSERT INTO tc_schema_migrations (version) VALUES (?)').run(SCHEMA_VERSION);
  });
}
