import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { scrubCredentials } from './credential-scrubber';
import { runMigrations } from '../persistence/sqlite/migrations';

export type TrajectoryOutcome = 'success' | 'partial' | 'failed' | 'escalated' | 'corrected';

export interface ExperienceOutcomeDistribution {
  success: number;
  partial: number;
  failed: number;
  escalated: number;
  corrected: number;
  total: number;
  successRate: number;
}

export interface ExperienceCaseRecord {
  id: string;
  uri: string;
  brandId: string;
  taskSignature: string;
  intent: string;
  title: string;
  abstractL0: string;
  overviewL1: string;
  strategyL2: string;
  tags: string[];
  outcomes: ExperienceOutcomeDistribution;
  createdAt: number;
  updatedAt: number;
}

export interface ExperienceTrajectoryRecord {
  id: string;
  brandId: string;
  chatId: string;
  experienceUri?: string;
  taskSignature: string;
  intent: string;
  toolsUsed: string[];
  explicitReadUris: string[];
  injectedUris: string[];
  outcome: TrajectoryOutcome;
  confidence: number;
  durationMs: number;
  notes?: string;
  createdAt: number;
}

export interface RecordExperienceCaseInput {
  brandId?: string;
  taskSignature: string;
  intent: string;
  title: string;
  strategy: string;
  tags?: string[];
  now?: number;
}

export interface RecordTrajectoryInput {
  brandId?: string;
  chatId: string;
  experienceUri?: string;
  taskSignature: string;
  intent: string;
  toolsUsed?: string[];
  explicitReadUris?: string[];
  injectedUris?: string[];
  outcome: TrajectoryOutcome;
  confidence?: number;
  durationMs?: number;
  notes?: string;
  now?: number;
}

export interface RecalledExperience {
  record: ExperienceCaseRecord;
  score: number;
  matchReason: string;
}

interface CaseRow {
  id: string;
  uri: string;
  brand_id: string;
  task_signature: string;
  intent: string;
  title: string;
  abstract_l0: string;
  overview_l1: string;
  strategy_l2: string;
  tags_json: string;
  success_count: number;
  partial_count: number;
  failed_count: number;
  escalated_count: number;
  corrected_count: number;
  created_at: number;
  updated_at: number;
}

interface TrajectoryRow {
  id: string;
  brand_id: string;
  chat_id: string;
  experience_uri: string | null;
  task_signature: string;
  intent: string;
  tools_used_json: string;
  explicit_read_uris_json: string;
  injected_uris_json: string;
  outcome: TrajectoryOutcome;
  confidence: number;
  duration_ms: number;
  notes: string | null;
  created_at: number;
}

function normalizeArabicText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

function tokenizeQuery(text: string): string[] {
  const runs = normalizeArabicText(text).match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const seen = new Set<string>();
  for (const token of runs) {
    const minLen = /[\u0600-\u06FF]/.test(token) ? 2 : 3;
    if (token.length >= minLen) {
      seen.add(token);
    }
  }
  return [...seen];
}

function safeJsonArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function buildAbstractL0(title: string, strategy: string): string {
  const cleanTitle = title.trim();
  const firstSentence = strategy.split(/[.!?\n]/)[0]?.trim() ?? '';
  const combined = firstSentence ? `${cleanTitle}: ${firstSentence}` : cleanTitle;
  return combined.length <= 140 ? combined : `${combined.slice(0, 137)}...`;
}

function buildOverviewL1(intent: string, taskSignature: string, strategy: string, tags: string[]): string {
  const snippet = strategy.length <= 420 ? strategy : `${strategy.slice(0, 417)}...`;
  const tagLine = tags.length > 0 ? `Tags: ${tags.join(', ')}\n` : '';
  return `Intent: ${intent} | Signature: ${taskSignature}\n${tagLine}Strategy: ${snippet}`;
}

function computeOutcomes(row: Pick<CaseRow, 'success_count' | 'partial_count' | 'failed_count' | 'escalated_count' | 'corrected_count'>): ExperienceOutcomeDistribution {
  const total = row.success_count + row.partial_count + row.failed_count + row.escalated_count + row.corrected_count;
  const weightedSuccess = row.success_count + row.partial_count * 0.5;
  return {
    success: row.success_count,
    partial: row.partial_count,
    failed: row.failed_count,
    escalated: row.escalated_count,
    corrected: row.corrected_count,
    total,
    successRate: total > 0 ? Math.round((weightedSuccess / total) * 1000) / 1000 : 0.5,
  };
}

function mapCaseRow(row: CaseRow): ExperienceCaseRecord {
  return {
    id: row.id,
    uri: row.uri,
    brandId: row.brand_id,
    taskSignature: row.task_signature,
    intent: row.intent,
    title: row.title,
    abstractL0: row.abstract_l0,
    overviewL1: row.overview_l1,
    strategyL2: row.strategy_l2,
    tags: safeJsonArray(row.tags_json),
    outcomes: computeOutcomes(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTrajectoryRow(row: TrajectoryRow): ExperienceTrajectoryRecord {
  return {
    id: row.id,
    brandId: row.brand_id,
    chatId: row.chat_id,
    experienceUri: row.experience_uri ?? undefined,
    taskSignature: row.task_signature,
    intent: row.intent,
    toolsUsed: safeJsonArray(row.tools_used_json),
    explicitReadUris: safeJsonArray(row.explicit_read_uris_json),
    injectedUris: safeJsonArray(row.injected_uris_json),
    outcome: row.outcome,
    confidence: row.confidence,
    durationMs: row.duration_ms,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
  };
}

const OUTCOME_COLUMN: Record<TrajectoryOutcome, string> = {
  success: 'success_count',
  partial: 'partial_count',
  failed: 'failed_count',
  escalated: 'escalated_count',
  corrected: 'corrected_count',
};

/**
 * Clean-room Agent Evolution ledger inspired by OpenViking's cases, trajectories,
 * and experience outcome attribution.
 */
export class ExperienceEvolutionLedger {
  constructor(private readonly db: Database) {
    runMigrations(this.db, 'memory.experience', [{ version: 1, name: 'baseline', up: () => this.init() }]);
  }

  private init(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS experience_cases (
        id TEXT PRIMARY KEY,
        uri TEXT NOT NULL UNIQUE,
        brand_id TEXT NOT NULL,
        task_signature TEXT NOT NULL,
        intent TEXT NOT NULL,
        title TEXT NOT NULL,
        abstract_l0 TEXT NOT NULL,
        overview_l1 TEXT NOT NULL,
        strategy_l2 TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        success_count INTEGER NOT NULL DEFAULT 0,
        partial_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        escalated_count INTEGER NOT NULL DEFAULT 0,
        corrected_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(brand_id, task_signature)
      );

      CREATE INDEX IF NOT EXISTS idx_experience_cases_brand_intent
        ON experience_cases(brand_id, intent, updated_at DESC);

      CREATE TABLE IF NOT EXISTS experience_trajectories (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        experience_uri TEXT,
        task_signature TEXT NOT NULL,
        intent TEXT NOT NULL,
        tools_used_json TEXT NOT NULL DEFAULT '[]',
        explicit_read_uris_json TEXT NOT NULL DEFAULT '[]',
        injected_uris_json TEXT NOT NULL DEFAULT '[]',
        outcome TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_experience_trajectories_exp
        ON experience_trajectories(brand_id, experience_uri, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_experience_trajectories_chat
        ON experience_trajectories(chat_id, created_at DESC);
    `);
  }

  recordExperienceCase(input: RecordExperienceCaseInput): ExperienceCaseRecord {
    const brandId = (input.brandId ?? 'default').trim() || 'default';
    const taskSignature = input.taskSignature.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '_');
    const intent = input.intent.trim() || 'general_faq';
    const title = scrubCredentials(input.title.trim());
    const strategyL2 = scrubCredentials(input.strategy.trim());
    if (!taskSignature || !title || !strategyL2) {
      throw new Error('taskSignature, title, and strategy are required');
    }

    const tags = (input.tags ?? []).map((t) => scrubCredentials(t.trim())).filter(Boolean);
    const abstractL0 = buildAbstractL0(title, strategyL2);
    const overviewL1 = buildOverviewL1(intent, taskSignature, strategyL2, tags);
    const now = input.now ?? Date.now();
    const uri = `ctx://brands/${brandId}/experiences/${taskSignature}`;

    const existing = this.db
      .query<CaseRow, [string, string]>(
        'SELECT * FROM experience_cases WHERE brand_id = ? AND task_signature = ? LIMIT 1'
      )
      .get(brandId, taskSignature);

    if (existing) {
      this.db
        .query(
          `UPDATE experience_cases
           SET intent = ?, title = ?, abstract_l0 = ?, overview_l1 = ?, strategy_l2 = ?, tags_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(intent, title, abstractL0, overviewL1, strategyL2, JSON.stringify(tags), now, existing.id);

      const updated = this.db
        .query<CaseRow, [string]>('SELECT * FROM experience_cases WHERE id = ?')
        .get(existing.id);
      if (!updated) throw new Error('Failed to reload updated experience case');
      return mapCaseRow(updated);
    }

    const id = `exp_${randomUUID()}`;
    this.db
      .query(
        `INSERT INTO experience_cases (
          id, uri, brand_id, task_signature, intent, title, abstract_l0, overview_l1, strategy_l2, tags_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, uri, brandId, taskSignature, intent, title, abstractL0, overviewL1, strategyL2, JSON.stringify(tags), now, now);

    const inserted = this.db
      .query<CaseRow, [string]>('SELECT * FROM experience_cases WHERE id = ?')
      .get(id);
    if (!inserted) throw new Error('Failed to reload inserted experience case');
    return mapCaseRow(inserted);
  }

  getExperienceByUri(uri: string): ExperienceCaseRecord | null {
    const row = this.db
      .query<CaseRow, [string]>('SELECT * FROM experience_cases WHERE uri = ? LIMIT 1')
      .get(uri);
    return row ? mapCaseRow(row) : null;
  }

  listExperiences(brandId = 'default', limit = 50): ExperienceCaseRecord[] {
    const capped = Math.max(1, Math.min(200, limit));
    const rows = this.db
      .query<CaseRow, [string, number]>(
        'SELECT * FROM experience_cases WHERE brand_id = ? ORDER BY updated_at DESC LIMIT ?'
      )
      .all(brandId, capped);
    return rows.map(mapCaseRow);
  }

  /**
   * Records a turn execution trajectory and updates outcome counters ONLY for
   * explicitly read experience URIs (never passive prompt injections).
   */
  recordTrajectory(input: RecordTrajectoryInput): ExperienceTrajectoryRecord {
    const brandId = (input.brandId ?? 'default').trim() || 'default';
    const now = input.now ?? Date.now();
    const id = `traj_${randomUUID()}`;
    const explicitReads = [...new Set((input.explicitReadUris ?? []).map((u) => u.trim()).filter(Boolean))];
    const injectedUris = [...new Set((input.injectedUris ?? []).map((u) => u.trim()).filter(Boolean))];
    const toolsUsed = (input.toolsUsed ?? []).map((t) => t.trim()).filter(Boolean);
    const notes = input.notes ? scrubCredentials(input.notes.trim()) : null;
    const primaryExpUri = input.experienceUri?.trim() || explicitReads.find((u) => u.includes('/experiences/')) || null;

    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO experience_trajectories (
            id, brand_id, chat_id, experience_uri, task_signature, intent,
            tools_used_json, explicit_read_uris_json, injected_uris_json,
            outcome, confidence, duration_ms, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          brandId,
          input.chatId,
          primaryExpUri,
          input.taskSignature,
          input.intent,
          JSON.stringify(toolsUsed),
          JSON.stringify(explicitReads),
          JSON.stringify(injectedUris),
          input.outcome,
          Math.max(0, Math.min(1, input.confidence ?? 0.85)),
          Math.max(0, Math.round(input.durationMs ?? 0)),
          notes,
          now
        );

      const attributedUris = new Set<string>(explicitReads.filter((u) => u.includes('/experiences/')));
      if (primaryExpUri) attributedUris.add(primaryExpUri);

      const col = OUTCOME_COLUMN[input.outcome];
      for (const expUri of attributedUris) {
        this.db
          .query(`UPDATE experience_cases SET ${col} = ${col} + 1, updated_at = ? WHERE uri = ?`)
          .run(now, expUri);
      }
    });

    tx();
    const row = this.db
      .query<TrajectoryRow, [string]>('SELECT * FROM experience_trajectories WHERE id = ?')
      .get(id);
    if (!row) throw new Error('Failed to reload recorded trajectory');
    return mapTrajectoryRow(row);
  }

  listTrajectoriesByExperience(
    experienceUri: string,
    options: { brandId?: string; limit?: number; offset?: number } = {}
  ): { items: ExperienceTrajectoryRecord[]; total: number; hasMore: boolean } {
    const brandId = options.brandId ?? 'default';
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const offset = Math.max(0, options.offset ?? 0);

    const countRow = this.db
      .query<{ cnt: number }, [string, string]>(
        'SELECT COUNT(*) AS cnt FROM experience_trajectories WHERE brand_id = ? AND experience_uri = ?'
      )
      .get(brandId, experienceUri);
    const total = countRow?.cnt ?? 0;

    const rows = this.db
      .query<TrajectoryRow, [string, string, number, number]>(
        `SELECT * FROM experience_trajectories
         WHERE brand_id = ? AND experience_uri = ?
         ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .all(brandId, experienceUri, limit, offset);

    return {
      items: rows.map(mapTrajectoryRow),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  getOutcomeDistribution(experienceUri: string): ExperienceOutcomeDistribution | null {
    const row = this.db
      .query<CaseRow, [string]>('SELECT * FROM experience_cases WHERE uri = ? LIMIT 1')
      .get(experienceUri);
    return row ? computeOutcomes(row) : null;
  }

  /**
   * Recalls proven experiences matching the query/intent, weighted by empirical success rate.
   */
  recallExperiences(params: {
    brandId?: string;
    query: string;
    intent?: string;
    limit?: number;
  }): RecalledExperience[] {
    const brandId = params.brandId ?? 'default';
    const limit = Math.max(1, Math.min(20, params.limit ?? 5));
    const terms = tokenizeQuery(params.query);
    const candidates = this.listExperiences(brandId, 100);
    if (candidates.length === 0) return [];

    const scored: RecalledExperience[] = [];
    for (const record of candidates) {
      const haystack = normalizeArabicText(
        `${record.title} ${record.intent} ${record.taskSignature} ${record.overviewL1} ${record.tags.join(' ')}`
      );
      let lexicalHits = 0;
      for (const term of terms) {
        if (haystack.includes(term)) lexicalHits++;
      }
      const intentMatch = params.intent && record.intent === params.intent ? 1 : 0;
      if (lexicalHits === 0 && intentMatch === 0) continue;

      const lexicalScore = terms.length > 0 ? lexicalHits / terms.length : 0;
      const empiricalWeight = 0.5 + 0.5 * record.outcomes.successRate;
      const score = Math.round(((lexicalScore * 0.7 + intentMatch * 0.3) * empiricalWeight) * 1000) / 1000;
      const matchReason =
        intentMatch && lexicalHits > 0
          ? `Intent (${record.intent}) + ${lexicalHits} term match(es), ${Math.round(record.outcomes.successRate * 100)}% success`
          : intentMatch
            ? `Intent (${record.intent}) match, ${Math.round(record.outcomes.successRate * 100)}% success`
            : `${lexicalHits} term match(es), ${Math.round(record.outcomes.successRate * 100)}% success`;

      scored.push({ record, score, matchReason });
    }

    scored.sort((a, b) => b.score - a.score || b.record.updatedAt - a.record.updatedAt);
    return scored.slice(0, limit);
  }
}
