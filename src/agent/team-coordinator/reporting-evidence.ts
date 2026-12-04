import type { Database } from 'bun:sqlite';
import { isRecord } from '../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId, parseCriterion, parseEvidenceRef, type Criterion, type EvidenceRef, type Task } from './contracts';

export type Substantiation = 'reviewed_complete' | 'self_attested_complete' | 'participant_claim' | 'not_submitted' | 'unknown';
export interface DigestEvidence {
  evidenceId: string;
  kind: EvidenceRef['kind'];
  observedAt: number;
}
export interface EvidenceSnapshot {
  substantiation: Substantiation;
  evidence: DigestEvidence[];
  source: { taskEventAt: number | null; observedAt: number | null; ageMs: number | null };
}
type Key = [string, string, string, string];
interface EventRow { kind: string; actor_id: string; occurred_at: number; event_json: string }

export function digestTaskKey(task: Task): Key {
  return [task.workspaceId, task.projectId, task.objectiveId, task.id];
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) as unknown; }
  catch { return undefined; }
}

function currentEvidence(db: Database, task: Task, ids: readonly string[], now: number): Map<string, EvidenceRef> {
  const records = new Map<string, EvidenceRef>();
  for (const row of db.query<{ evidence_id: string; evidence_json: string }, [...Key, string, number, number]>(`
    SELECT evidence_id, evidence_json FROM tc_evidence e
    WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ?
      AND evidence_id IN (SELECT value FROM json_each(?)) AND observed_at <= ?
      AND NOT EXISTS (
        SELECT 1 FROM tc_evidence n WHERE n.workspace_id = e.workspace_id AND n.project_id = e.project_id
          AND n.objective_id = e.objective_id AND n.task_id = e.task_id AND n.supersedes_id = e.evidence_id
          AND CASE WHEN json_valid(n.evidence_json) THEN json_extract(n.evidence_json, '$.recordedAt') <= ? ELSE 0 END
      )
  `).all(...digestTaskKey(task), JSON.stringify(ids), now, now)) {
    try {
      const item = parseEvidenceRef(parseJson(row.evidence_json));
      if (item.id === row.evidence_id && item.workspaceId === task.workspaceId && item.projectId === task.projectId
        && item.taskId === task.id && item.observedAt <= now && item.recordedAt <= now) records.set(item.id, item);
    } catch { /* A malformed or unavailable source is not proof. */ }
  }
  return records;
}

function criteria(db: Database, task: Task): Map<string, Criterion> {
  const result = new Map<string, Criterion>();
  for (const row of db.query<{ criterion_id: string; criterion_json: string }, [...Key, string]>(`
    SELECT criterion_id, criterion_json FROM tc_criteria
    WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ?
      AND criterion_id IN (SELECT value FROM json_each(?))
  `).all(...digestTaskKey(task), JSON.stringify(task.criteriaIds))) {
    try {
      const item = parseCriterion(parseJson(row.criterion_json));
      if (item.id === row.criterion_id && item.workspaceId === task.workspaceId && item.projectId === task.projectId
        && item.objectiveId === task.objectiveId && item.taskId === task.id) result.set(item.id, item);
    } catch { /* A malformed criterion cannot substantiate completion. */ }
  }
  return result;
}

type ReviewCheck = { criterionId: string; evidenceId: string; verification: 'self_attestation' | 'reviewed_evidence' };

function reviewCheck(value: unknown): value is ReviewCheck {
  return isRecord(value) && isTeamCoordinatorId(value.criterionId) && isTeamCoordinatorId(value.evidenceId)
    && (value.verification === 'self_attestation' || value.verification === 'reviewed_evidence');
}

function reviewedEvidence(db: Database, task: Task, event: EventRow, payload: Record<string, unknown>, now: number) {
  const { reviewerId, checks } = payload;
  if (event.kind !== 'task.completed' || payload.kind !== event.kind || reviewerId !== event.actor_id
    || !isTeamCoordinatorId(reviewerId) || task.criteriaIds.length === 0 || !Array.isArray(checks)
    || checks.length !== task.criteriaIds.length || !checks.every(reviewCheck)) return undefined;
  const config = criteria(db, task);
  const proofs = currentEvidence(db, task, checks.map(check => check.evidenceId), now);
  const distinctCriteria = new Set<string>();
  let usesSelfAttestation = false;
  for (const check of checks) {
    const criterion = config.get(check.criterionId);
    const evidence = proofs.get(check.evidenceId);
    if (!criterion || criterion.reviewerId !== reviewerId || distinctCriteria.has(check.criterionId) || !evidence
      || evidence.recordedAt > event.occurred_at) return undefined;
    if (check.verification === 'self_attestation') {
      if (criterion.verification !== 'self_attestation' || evidence.kind !== 'participant_claim'
        || evidence.authorId !== task.assigneeId) return undefined;
      usesSelfAttestation = true;
    } else if (evidence.kind === 'participant_claim') return undefined;
    distinctCriteria.add(check.criterionId);
  }
  return { substantiation: usesSelfAttestation ? 'self_attested_complete' as const : 'reviewed_complete' as const,
    evidence: [...proofs.values()] };
}

function snapshot(substantiation: Substantiation, taskEventAt: number | null, refs: readonly EvidenceRef[], now: number): EvidenceSnapshot {
  const observedAt = refs.length ? Math.max(...refs.map(item => item.observedAt)) : null;
  return { substantiation, evidence: refs.map(item => ({ evidenceId: item.id, kind: item.kind, observedAt: item.observedAt })),
    source: { taskEventAt, observedAt, ageMs: observedAt === null ? null : now - observedAt } };
}

export function substantiateTask(db: Database, task: Task, now: number): EvidenceSnapshot {
  const event = db.query<EventRow, [...Key, number]>(`
    SELECT kind, actor_id, occurred_at, event_json FROM tc_events
    WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ? AND revision = ?
  `).get(...digestTaskKey(task), task.revision);
  if (!event || !isEpochMillis(event.occurred_at) || event.occurred_at > now) return snapshot('unknown', null, [], now);
  const payload = parseJson(event.event_json);
  if (!isRecord(payload) || payload.kind !== event.kind) return snapshot('unknown', event.occurred_at, [], now);
  if (task.state === 'completed') {
    const verified = reviewedEvidence(db, task, event, payload, now);
    return verified ? snapshot(verified.substantiation, event.occurred_at, verified.evidence, now)
      : snapshot('unknown', event.occurred_at, [], now);
  }
  if (task.state === 'submitted') {
    const ref = payload.claimEvidenceId;
    if (event.kind !== 'task.submitted' || event.actor_id !== task.assigneeId || !isTeamCoordinatorId(ref)) {
      return snapshot('unknown', event.occurred_at, [], now);
    }
    const evidence = currentEvidence(db, task, [ref], now).get(ref);
    return evidence?.kind === 'participant_claim' && evidence.authorId === task.assigneeId && evidence.recordedAt <= event.occurred_at
      ? snapshot('participant_claim', event.occurred_at, [evidence], now) : snapshot('unknown', event.occurred_at, [], now);
  }
  return snapshot('not_submitted', event.occurred_at, [], now);
}
