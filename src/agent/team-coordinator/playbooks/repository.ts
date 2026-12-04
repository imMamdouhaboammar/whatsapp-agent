import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import type { PlaybookCapability, PlaybookLifecycle, PlaybookRevisionRecord, PlaybookStep } from './contracts';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS tc_playbooks (
    playbook_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    owner_principal_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    lifecycle TEXT NOT NULL,
    active_revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (workspace_id, project_id, slug)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS tc_playbook_revisions (
    playbook_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    steps_json TEXT NOT NULL,
    capabilities_json TEXT NOT NULL,
    source_episode_id TEXT NOT NULL,
    published_at INTEGER NOT NULL,
    PRIMARY KEY (playbook_id, revision)
  ) STRICT;
`;

function parseJsonArray<T>(raw: string, guard: (value: unknown) => value is T): T[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(guard);
}

function isPlaybookStep(value: unknown): value is PlaybookStep {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { role?: unknown }).role === 'string' &&
    typeof (value as { action?: unknown }).action === 'string'
  );
}

function isCapability(value: unknown): value is PlaybookCapability {
  return typeof value === 'string';
}

export class PlaybookRepository {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, options?: { now?: () => number }) {
    this.db = db;
    this.now = options?.now ?? (() => Date.now());
    this.db.run(SCHEMA_SQL);
  }

  publishRevision(input: {
    workspaceId: string;
    projectId: string;
    ownerPrincipalId: string;
    slug: string;
    steps: readonly PlaybookStep[];
    requiredCapabilities: readonly PlaybookCapability[];
    sourceEpisodeId: string;
  }): PlaybookRevisionRecord {
    const playbookId = randomUUID();
    const publishedAt = this.now();

    this.db
      .prepare(
        `INSERT INTO tc_playbooks (
           playbook_id, workspace_id, project_id, owner_principal_id, slug, lifecycle, active_revision, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'published', 1, ?)`,
      )
      .run(playbookId, input.workspaceId, input.projectId, input.ownerPrincipalId, input.slug, publishedAt);

    this.db
      .prepare(
        `INSERT INTO tc_playbook_revisions (
           playbook_id, revision, steps_json, capabilities_json, source_episode_id, published_at
         ) VALUES (?, 1, ?, ?, ?, ?)`,
      )
      .run(
        playbookId,
        JSON.stringify(input.steps),
        JSON.stringify(input.requiredCapabilities),
        input.sourceEpisodeId,
        publishedAt,
      );

    return {
      playbookId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      ownerPrincipalId: input.ownerPrincipalId,
      slug: input.slug,
      revision: 1,
      lifecycle: 'published',
      steps: input.steps,
      requiredCapabilities: input.requiredCapabilities,
      sourceEpisodeId: input.sourceEpisodeId,
      publishedAt,
    };
  }

  revokePlaybook(input: { workspaceId: string; playbookId: string; actorId: string }): void {
    this.db
      .prepare(
        `UPDATE tc_playbooks
         SET lifecycle = 'revoked', updated_at = ?
         WHERE workspace_id = ? AND playbook_id = ?`,
      )
      .run(this.now(), input.workspaceId, input.playbookId);
  }

  getRevision(workspaceId: string, playbookId: string, revision: number): PlaybookRevisionRecord | undefined {
    const row = this.db
      .query<
        {
          playbook_id: string;
          workspace_id: string;
          project_id: string;
          owner_principal_id: string;
          slug: string;
          lifecycle: PlaybookLifecycle;
          revision: number;
          steps_json: string;
          capabilities_json: string;
          source_episode_id: string;
          published_at: number;
        },
        [string, string, number]
      >(
        `SELECT p.playbook_id, p.workspace_id, p.project_id, p.owner_principal_id, p.slug, p.lifecycle,
                r.revision, r.steps_json, r.capabilities_json, r.source_episode_id, r.published_at
         FROM tc_playbooks p
         JOIN tc_playbook_revisions r ON r.playbook_id = p.playbook_id
         WHERE p.workspace_id = ? AND p.playbook_id = ? AND r.revision = ?`,
      )
      .get(workspaceId, playbookId, revision);
    if (!row) return undefined;
    return {
      playbookId: row.playbook_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      ownerPrincipalId: row.owner_principal_id,
      slug: row.slug,
      revision: row.revision,
      lifecycle: row.lifecycle,
      steps: parseJsonArray(row.steps_json, isPlaybookStep),
      requiredCapabilities: parseJsonArray(row.capabilities_json, isCapability),
      sourceEpisodeId: row.source_episode_id,
      publishedAt: row.published_at,
    };
  }
}
