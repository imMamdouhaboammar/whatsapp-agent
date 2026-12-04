import { useState } from 'react';
import { useLocale } from '../../locale-context';
import type { TeamCoordinatorTaskDetail, TeamCoordinatorTimeline } from '../../api/team-coordinator';
import { CoordinatorDraftComposer } from './CoordinatorDraftComposer';
import { CoordinatorOverview } from './CoordinatorOverview';
import { DecisionQueue, type PendingApprovalItem } from './DecisionQueue';
import { DigestView } from './DigestView';
import { TaskDetail } from './TaskDetail';
import { TaskTable, type TaskFilter, type TaskRow } from './TaskTable';
import { TeamSettings, type EnrolledMemberRow } from './TeamSettings';

export type CoordinatorSection = 'overview' | 'tasks' | 'team' | 'decisions' | 'reports' | 'settings';

export interface TeamCoordinatorPageProps {
  projectId?: string;
  workspaceId?: string;
  onClose?: () => void;
}

const SECTIONS: readonly { id: CoordinatorSection; ar: string; en: string }[] = [
  { id: 'overview', ar: 'نظرة عامة', en: 'Overview' },
  { id: 'tasks', ar: 'المهام', en: 'Tasks' },
  { id: 'team', ar: 'الفريق', en: 'Team' },
  { id: 'decisions', ar: 'القرارات', en: 'Decisions' },
  { id: 'reports', ar: 'التقارير', en: 'Reports' },
  { id: 'settings', ar: 'الإعدادات', en: 'Settings' },
];

export function TeamCoordinatorPage({ projectId, workspaceId, onClose }: TeamCoordinatorPageProps) {
  const { language, direction, tr } = useLocale();
  const [section, setSection] = useState<CoordinatorSection>('overview');
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');
  const [tasks] = useState<readonly TaskRow[]>([]);
  const [selectedTask, setSelectedTask] = useState<{ detail: TeamCoordinatorTaskDetail; timeline: TeamCoordinatorTimeline | null } | null>(null);
  const [members] = useState<readonly EnrolledMemberRow[]>([]);
  const [approvals] = useState<readonly PendingApprovalItem[]>([]);

  return (
    <main lang={language} dir={direction} className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5 text-[var(--wa-text)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wa-border)] pb-3">
        <div>
          <h1 className="text-xl font-semibold">{tr('مساعد الفريق', 'Team Coordinator')}</h1>
          <p className="text-sm text-[var(--wa-text-muted)]">
            {tr('متابعة المهام والأدلة والموافقات بصلاحيات محددة', 'Permission-bound task coordination, evidence, and approvals')}
          </p>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} className="min-h-10 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('العودة للدردشات', 'Back to chats')}
          </button>
        )}
      </header>

      <div className="flex flex-col gap-5 md:flex-row">
        <nav aria-label={tr('أقسام مساعد الفريق', 'Team Coordinator sections')} className="flex flex-row gap-1 overflow-x-auto md:w-48 md:flex-col">
          {SECTIONS.map(item => (
            <button
              key={item.id}
              type="button"
              aria-current={section === item.id ? 'page' : undefined}
              onClick={() => setSection(item.id)}
              className="min-h-10 rounded-md px-3 text-start text-sm font-medium"
            >
              {tr(item.ar, item.en)}
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1">
          {section === 'overview' && (
            <div className="flex flex-col gap-5">
              {projectId ? <CoordinatorOverview projectId={projectId} expectedWorkspaceId={workspaceId} /> : (
                <p className="text-sm text-[var(--wa-text-muted)]">{tr('اختر مشروعًا لعرض الحالة.', 'Select a project to view status.')}</p>
              )}
              {projectId && workspaceId && <CoordinatorDraftComposer projectId={projectId} workspaceId={workspaceId} />}
            </div>
          )}
          {section === 'tasks' && (
            <div className="flex flex-col gap-4">
              <TaskTable tasks={tasks} filter={taskFilter} onFilterChange={setTaskFilter} onSelectTask={() => {}} />
              {selectedTask && (
                <TaskDetail
                  detail={selectedTask.detail}
                  timeline={selectedTask.timeline}
                  onPause={() => {}}
                  onClose={() => setSelectedTask(null)}
                />
              )}
            </div>
          )}
          {section === 'team' && (
            <TeamSettings
              projectId={projectId ?? ''}
              mode="shadow"
              members={members}
              loading={false}
              error={null}
              onEnroll={async () => {}}
              onRevoke={async () => {}}
              onModeChange={async () => {}}
            />
          )}
          {section === 'decisions' && <DecisionQueue approvals={approvals} onDecide={async () => {}} />}
          {section === 'reports' && <DigestView digest={null} />}
          {section === 'settings' && (
            <TeamSettings
              projectId={projectId ?? ''}
              mode="shadow"
              members={members}
              loading={false}
              error={null}
              onEnroll={async () => {}}
              onRevoke={async () => {}}
              onModeChange={async () => {}}
            />
          )}
        </div>
      </div>
    </main>
  );
}
