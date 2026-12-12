import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { getAgentContext, type ActorKind } from '../agent/agent-context';
import type {
  AspectChangeType,
  AuditStamp,
  MetadataChangeLogBus,
  MetadataChangeLogEvent
} from '../agent/mcl-pipeline';
import { containsSensitiveCredentials, scrubCredentials } from './user-memory';
import { runMigrations } from '../persistence/sqlite/migrations';

export type AspectEntityType = 'contact' | 'chat' | 'brand' | 'agent';
export type CoreAspectName =
  | 'profile'
  | 'preferences'
  | 'stage'
  | 'commitments'
  | 'episodic_summary'
  | 'trust_boundary'
  | (string & {});

export interface EntityAspectRecord<T = Record<string, unknown>> {
  urn: string;
  brandId: string;
  entityType: AspectEntityType;
  entityId: string;
  aspectName: string;
  version: number;
  payload: T;
  contentHash: string;
  actorId: string;
  actorKind: ActorKind;
  runId: string;
  sourceMessageId?: string;
  lockedByHuman: boolean;
  isDeleted: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MetadataChangeProposal<T = Record<string, unknown>> {
  urn: string;
  aspectName: string;
  changeType: AspectChangeType;
  payload?: T;
  lockedByHuman?: boolean;
  forceOverride?: boolean;
  audit?: Partial<AuditStamp>;
}

export type ProposalStatus = 'APPLIED' | 'NOOP' | 'REJECTED_HUMAN_LOCKED' | 'REJECTED_CREDENTIAL' | 'NOT_FOUND';

export interface ProposalResult<T = Record<string, unknown>> {
  status: ProposalStatus;
  record?: EntityAspectRecord<T>;
  mclEvent?: MetadataChangeLogEvent<T>;
  reason?: string;
}

interface AspectRow {
  urn: string;
  brand_id: string;
  entity_type: string;
  entity_id: string;
  aspect_name: string;
  version: number;
  payload_json: string;
  content_hash: string;
  actor_id: string;
  actor_kind: string;
  run_id: string;
  source_message_id: string | null;
  locked_by_human: number;
  is_deleted: number;
  created_at: number;
  updated_at: number;
}

const VALID_SEGMENT = /^[A-Za-z0-9._@+-]{1,128}$/;

export function buildEntityUrn(entityType: AspectEntityType, brandId: string, entityId: string): string {
  if (!VALID_SEGMENT.test(brandId)) {
    throw new Error(`Invalid brandId for URN: ${brandId}`);
  }
  if (!VALID_SEGMENT.test(entityId)) {
    throw new Error(`Invalid entityId for URN: ${entityId}`);
  }
  return `urn:wa:${entityType}:${brandId}:${entityId}`;
}

export function parseEntityUrn(urn: string): {
  entityType: AspectEntityType;
  brandId: string;
  entityId: string;
} {
  const parts = urn.split(':');
  if (parts.length !== 5 || parts[0] !== 'urn' || parts[1] !== 'wa') {
    throw new Error(`Malformed entity URN: ${urn}`);
  }
  const [, , entityType, brandId, entityId] = parts;
  if (
    entityType !== 'contact' &&
    entityType !== 'chat' &&
    entityType !== 'brand' &&
    entityType !== 'agent'
  ) {
    throw new Error(`Unsupported entityType in URN: ${entityType}`);
  }
  if (!brandId || !entityId) {
    throw new Error(`Incomplete entity URN: ${urn}`);
  }
  return { entityType, brandId, entityId };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

function hashPayload(payload: unknown, isDeleted: boolean): string {
  return createHash('sha256').update(`${isDeleted ? '1' : '0'}:${stableStringify(payload)}`).digest('hex');
}

function containsSensitiveValue(value: unknown): boolean {
  if (typeof value === 'string') {
    return containsSensitiveCredentials(value) || scrubCredentials(value) !== value;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSensitiveValue(item));
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((v) => containsSensitiveValue(v));
  }
  return false;
}

function asAspectEntityType(value: string): AspectEntityType {
  if (value === 'contact' || value === 'chat' || value === 'brand' || value === 'agent') return value;
  throw new Error(`Invalid AspectEntityType: ${value}`);
}

function asActorKind(value: string): ActorKind {
  if (value === 'agent' || value === 'human' || value === 'system') return value;
  throw new Error(`Invalid ActorKind: ${value}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseAspectPayload(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid aspect payload JSON');
  }
  return parsed;
}

function rowToRecord(row: AspectRow): EntityAspectRecord {
  return {
    urn: row.urn,
    brandId: row.brand_id,
    entityType: asAspectEntityType(row.entity_type),
    entityId: row.entity_id,
    aspectName: row.aspect_name,
    version: row.version,
    payload: parseAspectPayload(row.payload_json),
    contentHash: row.content_hash,
    actorId: row.actor_id,
    actorKind: asActorKind(row.actor_kind),
    runId: row.run_id,
    sourceMessageId: row.source_message_id ?? undefined,
    lockedByHuman: row.locked_by_human === 1,
    isDeleted: row.is_deleted === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class AspectMemoryStore {
  private readonly db: Database;
  private readonly mclBus?: MetadataChangeLogBus;
  private readonly maxHistoryVersions: number;

  constructor(
    db: Database,
    options: { mclBus?: MetadataChangeLogBus; maxHistoryVersions?: number } = {}
  ) {
    this.db = db;
    this.mclBus = options.mclBus;
    this.maxHistoryVersions = Math.max(1, options.maxHistoryVersions ?? 20);
    runMigrations(this.db, 'memory.aspects', [{ version: 1, name: 'baseline', up: () => this.ensureSchema() }]);
  }

  private ensureSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS entity_aspects (
        urn TEXT NOT NULL,
        brand_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        aspect_name TEXT NOT NULL,
        version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        run_id TEXT NOT NULL,
        source_message_id TEXT,
        locked_by_human INTEGER NOT NULL DEFAULT 0,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (urn, aspect_name, version)
      )
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_entity_aspects_brand_latest
      ON entity_aspects (brand_id, aspect_name, version, is_deleted)
    `);
  }

  getAspect(
    urn: string,
    aspectName: CoreAspectName,
    version = 0,
    includeDeleted = false
  ): EntityAspectRecord | undefined {
    const row = this.db
      .query<AspectRow, [string, string, number]>(
        `SELECT * FROM entity_aspects WHERE urn = ? AND aspect_name = ? AND version = ? LIMIT 1`
      )
      .get(urn, aspectName, version);
    if (!row) return undefined;
    if (!includeDeleted && row.is_deleted === 1) return undefined;
    return rowToRecord(row);
  }

  getEntityAspects(urn: string, includeDeleted = false): Record<string, EntityAspectRecord> {
    const rows = this.db
      .query<AspectRow, [string]>(
        `SELECT * FROM entity_aspects WHERE urn = ? AND version = 0 ORDER BY aspect_name ASC`
      )
      .all(urn);
    const result: Record<string, EntityAspectRecord> = {};
    for (const row of rows) {
      if (!includeDeleted && row.is_deleted === 1) continue;
      result[row.aspect_name] = rowToRecord(row);
    }
    return result;
  }

  listAspectHistory(
    urn: string,
    aspectName: CoreAspectName,
    limit = 20
  ): EntityAspectRecord[] {
    const bounded = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .query<AspectRow, [string, string, number]>(
        `SELECT * FROM entity_aspects WHERE urn = ? AND aspect_name = ? ORDER BY version ASC LIMIT ?`
      )
      .all(urn, aspectName, bounded);
    return rows.map((row) => rowToRecord(row));
  }

  async proposeChange(
    mcp: MetadataChangeProposal
  ): Promise<ProposalResult> {
    if (!mcp.aspectName?.trim()) {
      throw new Error('aspectName is required');
    }
    const { entityType, brandId, entityId } = parseEntityUrn(mcp.urn);
    if (mcp.payload && containsSensitiveValue(mcp.payload)) {
      return { status: 'REJECTED_CREDENTIAL', reason: 'Sensitive credential detected in aspect payload' };
    }

    const activeCtx = getAgentContext();
    const now = mcp.audit?.timestamp ?? Date.now();
    const audit: AuditStamp = {
      actorId: mcp.audit?.actorId ?? activeCtx?.actorId ?? 'system',
      actorKind: mcp.audit?.actorKind ?? activeCtx?.actorKind ?? 'system',
      runId: mcp.audit?.runId ?? activeCtx?.runId ?? randomUUID(),
      sourceMessageId: mcp.audit?.sourceMessageId ?? activeCtx?.sourceMessageId,
      timestamp: now
    };

    const txResult = this.applyProposalTx({
      mcp,
      entityType,
      brandId,
      entityId,
      audit
    });

    if (txResult.status === 'APPLIED' && txResult.mclEvent && this.mclBus) {
      await this.mclBus.emit(txResult.mclEvent);
    }

    return txResult;
  }

  private applyProposalTx(params: {
    mcp: MetadataChangeProposal;
    entityType: AspectEntityType;
    brandId: string;
    entityId: string;
    audit: AuditStamp;
  }): ProposalResult {
    const { mcp, entityType, brandId, entityId, audit } = params;

    return this.db.transaction((): ProposalResult => {
      const existingRow = this.db
        .query<AspectRow, [string, string]>(
          `SELECT * FROM entity_aspects WHERE urn = ? AND aspect_name = ? AND version = 0 LIMIT 1`
        )
        .get(mcp.urn, mcp.aspectName);

      const existing = existingRow ? rowToRecord(existingRow) : undefined;

      if (
        existing &&
        existing.lockedByHuman &&
        audit.actorKind === 'agent' &&
        !mcp.forceOverride
      ) {
        return {
          status: 'REJECTED_HUMAN_LOCKED',
          record: existing,
          reason: `Aspect ${mcp.aspectName} is human-locked`
        };
      }

      if ((mcp.changeType === 'SOFT_DELETE' || mcp.changeType === 'RESTORE') && !existing) {
        return { status: 'NOT_FOUND', reason: `Aspect ${mcp.aspectName} does not exist on ${mcp.urn}` };
      }

      let nextPayload: Record<string, unknown>;
      let nextDeleted = false;
      if (mcp.changeType === 'SOFT_DELETE' && existing) {
        nextPayload = existing.payload;
        nextDeleted = true;
      } else if (mcp.changeType === 'RESTORE' && existing) {
        nextPayload = mcp.payload ?? existing.payload;
        nextDeleted = false;
      } else if (mcp.changeType === 'PATCH' && existing && !existing.isDeleted) {
        nextPayload = Object.assign({}, existing.payload, mcp.payload);
      } else {
        nextPayload = mcp.payload ?? {};
      }

      const nextHash = hashPayload(nextPayload, nextDeleted);
      if (existing && existing.contentHash === nextHash && existing.isDeleted === nextDeleted) {
        return { status: 'NOOP', record: existing, reason: 'Content hash unchanged' };
      }

      if (existing) {
        const maxRow = this.db
          .query<{ max_ver: number | null }, [string, string]>(
            `SELECT MAX(version) AS max_ver FROM entity_aspects WHERE urn = ? AND aspect_name = ?`
          )
          .get(mcp.urn, mcp.aspectName);
        const archiveVersion = (maxRow?.max_ver ?? 0) + 1;

        this.db
          .query(
            `UPDATE entity_aspects SET version = ? WHERE urn = ? AND aspect_name = ? AND version = 0`
          )
          .run(archiveVersion, mcp.urn, mcp.aspectName);

        const pruneBelow = archiveVersion - this.maxHistoryVersions;
        if (pruneBelow > 0) {
          this.db
            .query(
              `DELETE FROM entity_aspects WHERE urn = ? AND aspect_name = ? AND version > 0 AND version <= ?`
            )
            .run(mcp.urn, mcp.aspectName, pruneBelow);
        }
      }

      const lockedByHuman =
        mcp.lockedByHuman ??
        (audit.actorKind === 'human' ? true : existing?.lockedByHuman ?? false);
      const createdAt = existing?.createdAt ?? audit.timestamp;

      this.db
        .query(
          `INSERT INTO entity_aspects (
            urn, brand_id, entity_type, entity_id, aspect_name, version,
            payload_json, content_hash, actor_id, actor_kind, run_id, source_message_id,
            locked_by_human, is_deleted, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          mcp.urn,
          brandId,
          entityType,
          entityId,
          mcp.aspectName,
          JSON.stringify(nextPayload),
          nextHash,
          audit.actorId,
          audit.actorKind,
          audit.runId,
          audit.sourceMessageId ?? null,
          lockedByHuman ? 1 : 0,
          nextDeleted ? 1 : 0,
          createdAt,
          audit.timestamp
        );

      const savedRow = this.db
        .query<AspectRow, [string, string]>(
          `SELECT * FROM entity_aspects WHERE urn = ? AND aspect_name = ? AND version = 0 LIMIT 1`
        )
        .get(mcp.urn, mcp.aspectName);
      if (!savedRow) {
        throw new Error(`Failed to reload saved aspect ${mcp.aspectName} on ${mcp.urn}`);
      }
      const saved = rowToRecord(savedRow);

      const mclEvent: MetadataChangeLogEvent = {
        eventId: randomUUID(),
        urn: mcp.urn,
        brandId,
        aspectName: mcp.aspectName,
        changeType: mcp.changeType,
        previousHash: existing?.contentHash,
        nextHash,
        previousPayload: existing?.payload,
        nextPayload,
        version: 0,
        audit,
        timestamp: audit.timestamp
      };

      return { status: 'APPLIED', record: saved, mclEvent };
    })();
  }

  async rollbackAspect(
    urn: string,
    aspectName: CoreAspectName,
    targetVersion: number,
    audit?: Partial<AuditStamp>
  ): Promise<ProposalResult> {
    if (targetVersion <= 0) {
      throw new Error('targetVersion must be a historical version (> 0)');
    }
    const historical = this.getAspect(urn, aspectName, targetVersion, true);
    if (!historical) {
      return { status: 'NOT_FOUND', reason: `Version ${targetVersion} not found for ${aspectName}` };
    }
    return this.proposeChange({
      urn,
      aspectName,
      changeType: 'RESTORE',
      payload: historical.payload,
      forceOverride: true,
      audit
    });
  }
}
