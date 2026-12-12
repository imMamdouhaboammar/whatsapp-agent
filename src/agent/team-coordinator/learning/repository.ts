import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import type { MemoryKind, MemoryRecord, MemoryStatus } from './contracts';
import { runMigrations } from '../../../persistence/sqlite/migrations';

function parseStringArray(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS tc_memory_items (
    memory_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    normalized_key TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    author_principal_id TEXT NOT NULL,
    source_events_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS tc_memory_versions (
    memory_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    author_principal_id TEXT NOT NULL,
    source_events_json TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (memory_id, revision)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS tc_memory_tombstones (
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    revoked_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, project_id, source_event_id)
  ) STRICT;
`;

export class ExecutiveMemoryRepository {
  readonly db: Database;
  readonly now: () => number;

  constructor(db: Database, options?: { now?: () => number }) {
    this.db = db;
    this.now = options?.now ?? (() => Date.now());
    runMigrations(db, 'team_coordinator.memory', [{ version: 1, name: 'baseline', up: () => { this.db.run(SCHEMA_SQL); } }]);
  }

  createMemory(input: {
    workspaceId: string;
    projectId: string;
    kind: MemoryKind;
    normalizedKey: string;
    content: string;
    authorPrincipalId: string;
    sourceEventIds: readonly string[];
  }): MemoryRecord {
    if (input.sourceEventIds.length === 0) throw new Error('missing_source_attribution');
    for (const evt of input.sourceEventIds) {
      if (this.isTombstoned(input.workspaceId, input.projectId, evt)) {
        throw new Error('source_event_tombstoned');
      }
    }
    const memoryId = randomUUID();
    const updatedAt = this.now();
    const eventsJson = JSON.stringify(input.sourceEventIds);

    this.db
      .prepare(
        `INSERT INTO tc_memory_items (
           memory_id, workspace_id, project_id, kind, normalized_key, content,
           status, revision, author_principal_id, source_events_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)`,
      )
      .run(
        memoryId,
        input.workspaceId,
        input.projectId,
        input.kind,
        input.normalizedKey,
        input.content,
        input.authorPrincipalId,
        eventsJson,
        updatedAt,
      );

    this.db
      .prepare(
        `INSERT INTO tc_memory_versions (
           memory_id, revision, content, status, author_principal_id, source_events_json, recorded_at
         ) VALUES (?, 1, ?, 'active', ?, ?, ?)`,
      )
      .run(memoryId, input.content, input.authorPrincipalId, eventsJson, updatedAt);

    return {
      memoryId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      kind: input.kind,
      normalizedKey: input.normalizedKey,
      content: input.content,
      status: 'active',
      revision: 1,
      authorPrincipalId: input.authorPrincipalId,
      sourceEventIds: input.sourceEventIds,
      updatedAt,
    };
  }

  updateMemory(input: {
    workspaceId: string;
    memoryId: string;
    expectedRevision: number;
    content: string;
    authorPrincipalId: string;
    sourceEventIds: readonly string[];
  }): MemoryRecord {
    const updatedAt = this.now();
    const nextRevision = input.expectedRevision + 1;
    const eventsJson = JSON.stringify(input.sourceEventIds);

    const result = this.db
      .prepare(
        `UPDATE tc_memory_items
         SET content = ?, revision = ?, author_principal_id = ?, source_events_json = ?, updated_at = ?
         WHERE workspace_id = ? AND memory_id = ? AND revision = ? AND status = 'active'`,
      )
      .run(
        input.content,
        nextRevision,
        input.authorPrincipalId,
        eventsJson,
        updatedAt,
        input.workspaceId,
        input.memoryId,
        input.expectedRevision,
      );
    if (result.changes !== 1) throw new Error('memory_revision_conflict');

    this.db
      .prepare(
        `INSERT INTO tc_memory_versions (
           memory_id, revision, content, status, author_principal_id, source_events_json, recorded_at
         ) VALUES (?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(input.memoryId, nextRevision, input.content, input.authorPrincipalId, eventsJson, updatedAt);

    const row = this.getMemory(input.workspaceId, input.memoryId);
    if (!row) throw new Error('memory_not_found');
    return row;
  }

  revokeMemory(input: {
    workspaceId: string;
    memoryId: string;
    expectedRevision: number;
    actorId: string;
  }): void {
    const existing = this.getMemory(input.workspaceId, input.memoryId);
    if (!existing || existing.revision !== input.expectedRevision) {
      throw new Error('memory_revision_conflict');
    }
    const updatedAt = this.now();
    this.db
      .prepare(
        `UPDATE tc_memory_items
         SET status = 'revoked', revision = ?, updated_at = ?
         WHERE workspace_id = ? AND memory_id = ? AND revision = ?`,
      )
      .run(existing.revision + 1, updatedAt, input.workspaceId, input.memoryId, input.expectedRevision);

    for (const evt of existing.sourceEventIds) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO tc_memory_tombstones (workspace_id, project_id, source_event_id, revoked_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(input.workspaceId, existing.projectId, evt, updatedAt);
    }
  }

  isTombstoned(workspaceId: string, projectId: string, sourceEventId: string): boolean {
    const row = this.db
      .query<{ found: number }, [string, string, string]>(
        `SELECT 1 AS found FROM tc_memory_tombstones WHERE workspace_id = ? AND project_id = ? AND source_event_id = ?`,
      )
      .get(workspaceId, projectId, sourceEventId);
    return row !== null;
  }

  getMemory(workspaceId: string, memoryId: string): MemoryRecord | undefined {
    const row = this.db
      .query<
        {
          memory_id: string;
          workspace_id: string;
          project_id: string;
          kind: MemoryKind;
          normalized_key: string;
          content: string;
          status: MemoryStatus;
          revision: number;
          author_principal_id: string;
          source_events_json: string;
          updated_at: number;
        },
        [string, string]
      >(
        `SELECT memory_id, workspace_id, project_id, kind, normalized_key, content,
                status, revision, author_principal_id, source_events_json, updated_at
         FROM tc_memory_items
         WHERE workspace_id = ? AND memory_id = ?`,
      )
      .get(workspaceId, memoryId);
    if (!row) return undefined;
    return {
      memoryId: row.memory_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      kind: row.kind,
      normalizedKey: row.normalized_key,
      content: row.content,
      status: row.status,
      revision: row.revision,
      authorPrincipalId: row.author_principal_id,
      sourceEventIds: parseStringArray(row.source_events_json),
      updatedAt: row.updated_at,
    };
  }

  listActive(input: { workspaceId: string; projectId: string; limit?: number }): MemoryRecord[] {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const rows = this.db
      .query<
        {
          memory_id: string;
          workspace_id: string;
          project_id: string;
          kind: MemoryKind;
          normalized_key: string;
          content: string;
          status: MemoryStatus;
          revision: number;
          author_principal_id: string;
          source_events_json: string;
          updated_at: number;
        },
        [string, string, number]
      >(
        `SELECT memory_id, workspace_id, project_id, kind, normalized_key, content,
                status, revision, author_principal_id, source_events_json, updated_at
         FROM tc_memory_items
         WHERE workspace_id = ? AND project_id = ? AND status = 'active'
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .all(input.workspaceId, input.projectId, limit);

    return rows.map(row => ({
      memoryId: row.memory_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      kind: row.kind,
      normalizedKey: row.normalized_key,
      content: row.content,
      status: row.status,
      revision: row.revision,
      authorPrincipalId: row.author_principal_id,
      sourceEventIds: parseStringArray(row.source_events_json),
      updatedAt: row.updated_at,
    }));
  }
}
