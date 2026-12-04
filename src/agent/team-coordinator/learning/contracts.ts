export type MemoryStatus = 'candidate' | 'active' | 'disputed' | 'superseded' | 'rejected' | 'revoked';
export type MemoryKind = 'owner_rule' | 'business_fact' | 'role' | 'task_episode' | 'preference' | 'tactic' | 'outcome';

export interface MemoryRecord {
  memoryId: string;
  workspaceId: string;
  projectId: string;
  kind: MemoryKind;
  normalizedKey: string;
  content: string;
  status: MemoryStatus;
  revision: number;
  authorPrincipalId: string;
  sourceEventIds: readonly string[];
  updatedAt: number;
}

export interface LearningCandidateRecord {
  candidateId: string;
  workspaceId: string;
  projectId: string;
  kind: MemoryKind;
  normalizedKey: string;
  content: string;
  sourceEventIds: readonly string[];
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
}
