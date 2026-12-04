import { randomUUID } from 'node:crypto';
import type { LearningCandidateRecord, MemoryKind, MemoryRecord } from './contracts';
import type { ExecutiveMemoryRepository } from './repository';

export class MemoryCurator {
  private readonly repo: ExecutiveMemoryRepository;
  private readonly candidates = new Map<string, LearningCandidateRecord>();

  constructor(repo: ExecutiveMemoryRepository) {
    this.repo = repo;
  }

  proposeCandidate(input: {
    workspaceId: string;
    projectId: string;
    kind: MemoryKind;
    normalizedKey: string;
    content: string;
    sourceEventIds: readonly string[];
  }): LearningCandidateRecord {
    for (const evt of input.sourceEventIds) {
      if (this.repo.isTombstoned(input.workspaceId, input.projectId, evt)) {
        throw new Error('source_event_tombstoned');
      }
    }
    const record: LearningCandidateRecord = {
      candidateId: randomUUID(),
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      kind: input.kind,
      normalizedKey: input.normalizedKey,
      content: input.content,
      sourceEventIds: input.sourceEventIds,
      status: 'pending',
      createdAt: this.repo.now(),
    };
    this.candidates.set(record.candidateId, record);
    return record;
  }

  approveCandidate(input: {
    workspaceId: string;
    candidateId: string;
    authorPrincipalId: string;
  }): MemoryRecord {
    const candidate = this.candidates.get(input.candidateId);
    if (!candidate || candidate.workspaceId !== input.workspaceId || candidate.status !== 'pending') {
      throw new Error('candidate_not_pending');
    }
    this.candidates.set(candidate.candidateId, { ...candidate, status: 'approved' });
    return this.repo.createMemory({
      workspaceId: candidate.workspaceId,
      projectId: candidate.projectId,
      kind: candidate.kind,
      normalizedKey: candidate.normalizedKey,
      content: candidate.content,
      authorPrincipalId: input.authorPrincipalId,
      sourceEventIds: candidate.sourceEventIds,
    });
  }

  forgetMemory(input: {
    workspaceId: string;
    memoryId: string;
    expectedRevision: number;
    actorId: string;
  }): void {
    this.repo.revokeMemory(input);
  }
}
