export type PlaybookLifecycle = 'candidate' | 'reviewed' | 'tested' | 'published' | 'deprecated' | 'revoked';

export type PlaybookCapability =
  | 'read_work_context'
  | 'draft_team_message'
  | 'send_internal_followup'
  | 'create_task'
  | 'request_approval'
  | 'publish_playbook'
  | 'bind_trigger'
  | 'read_approved_connector';

export interface PlaybookStep {
  role: string;
  action: string;
  note?: string;
}

export interface PlaybookRevisionRecord {
  playbookId: string;
  workspaceId: string;
  projectId: string;
  ownerPrincipalId: string;
  slug: string;
  revision: number;
  lifecycle: PlaybookLifecycle;
  steps: readonly PlaybookStep[];
  requiredCapabilities: readonly PlaybookCapability[];
  sourceEpisodeId: string;
  publishedAt: number;
}
