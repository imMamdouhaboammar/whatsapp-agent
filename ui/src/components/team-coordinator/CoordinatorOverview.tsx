import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { TeamCoordinatorDigest } from '../../api/team-coordinator';
import { requestCoordinatorOverview, resolveCoordinatorOverview, type OverviewState } from './coordinator-overview-state';
import { useLocale } from '../../locale-context';
import styles from './coordinator-overview.module.css';

type Task = TeamCoordinatorDigest['tasks'][number];

interface OverviewProps {
  projectId: string;
  expectedWorkspaceId?: string;
  onAccessLost?: () => void;
}

/** Not mounted in the app. The host supplies one explicit owner-selected project. */
export function CoordinatorOverview(props: OverviewProps) {
  return <ProjectOverview key={JSON.stringify([props.expectedWorkspaceId, props.projectId])} {...props} />;
}

function ProjectOverview({ projectId, expectedWorkspaceId, onAccessLost }: OverviewProps) {
  const [state, setState] = useState<OverviewState>({ phase: 'loading' });
  const currentRequest = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    const result = await requestCoordinatorOverview(projectId, controller.signal);
    if (controller.signal.aborted || !result) return;
    if (result.phase === 'ready' && expectedWorkspaceId !== undefined && result.snapshot.workspaceId !== expectedWorkspaceId) {
      setState({ phase: 'denied' });
      onAccessLost?.();
      return;
    }
    setState(previous => resolveCoordinatorOverview(previous, result));
    if (result.phase === 'denied' || result.phase === 'missing') onAccessLost?.();
  }, [expectedWorkspaceId, onAccessLost, projectId]);

  useEffect(() => {
    let mounted = true;
    // Do not start a read for React's discarded development mount.
    queueMicrotask(() => { if (mounted) void load(); });
    return () => {
      mounted = false;
      currentRequest.current?.abort();
    };
  }, [load]);

  function refresh() {
    setState(previous => 'snapshot' in previous
      ? { phase: 'refreshing', snapshot: previous.snapshot }
      : { phase: 'loading' });
    void load();
  }

  return <CoordinatorOverviewContent state={state} onRefresh={refresh} />;
}

function UtcTime({ value }: { value: number }) {
  const { language } = useLocale();
  const date = new Date(value);
  const label = new Intl.DateTimeFormat(language === 'ar' ? 'ar' : 'en-GB', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  }).format(date);
  return <time dateTime={date.toISOString()}>{label} <bdi>UTC</bdi></time>;
}

function TaskRow({ task }: { task: Task }) {
  const { tr } = useLocale();
  const evidence = {
    reviewed_complete: tr('إنجاز تم التحقق منه', 'Verified completion'),
    self_attested_complete: tr('إنجاز بحسب إفادة المشارك', 'Self-reported completion'),
    participant_claim: tr('إفادة من المشارك', 'Participant report'),
    not_submitted: tr('لا يوجد تسليم', 'No submission'),
    unknown: tr('الدليل غير متاح', 'Evidence unavailable'),
  }[task.substantiation];
  const unverified = task.state === 'completed' && task.substantiation !== 'reviewed_complete';
  const taskState = {
    proposed: tr('مقترحة', 'Proposed'), assigned: tr('مُسندة', 'Assigned'),
    in_progress: tr('قيد العمل', 'In progress'), submitted: tr('تم التسليم', 'Submitted'),
    completed: tr('مكتملة', 'Completed'), cancelled: tr('ملغاة', 'Cancelled'),
  }[task.state];
  return (
    <li className={styles.task}>
      <details>
        <summary>
          <span>{tr('مهمة', 'Task')} <bdi>{task.taskId.slice(-8)}</bdi></span>
          <span>{unverified ? tr('لم يُتحقق من الإنجاز', 'Completion not verified') : taskState}</span>
          <span>{evidence}</span>
        </summary>
        <dl>
          <div><dt>{tr('معرّف المهمة', 'Task ID')}</dt><dd><bdi>{task.taskId}</bdi></dd></div>
          <div><dt>{tr('الموعد', 'Due')}</dt><dd>{task.dueAt === null ? tr('غير محدد', 'Not set') : <UtcTime value={task.dueAt} />}</dd></div>
          <div><dt>{tr('آخر تحديث مسجل للمهمة', 'Last recorded task update')}</dt>
            <dd>{task.source.taskEventAt === null ? tr('غير متاح', 'Unavailable') : <UtcTime value={task.source.taskEventAt} />}</dd></div>
          <div><dt>{tr('آخر وقت مسجل للدليل', 'Latest evidence timestamp')}</dt>
            <dd>{task.source.observedAt === null ? tr('غير متاح', 'Unavailable') : <UtcTime value={task.source.observedAt} />}</dd></div>
        </dl>
      </details>
      {(task.overdue || task.blocker) && (
        <p className={styles.risk}>
          {task.overdue && <span>{tr('متأخرة', 'Overdue')}</span>}
          {task.blocker === 'dependency_pending' && <span>{tr('بانتظار مهمة مرتبطة', 'Waiting on a dependency')}</span>}
          {task.blocker === 'reported_reason_unknown' && <span>{tr('تم الإبلاغ عن عائق، والسبب غير معروف', 'Blocker reported; reason unknown')}</span>}
        </p>
      )}
    </li>
  );
}

export function CoordinatorOverviewContent({ state, onRefresh }: { state: OverviewState; onRefresh: () => void }) {
  const { language, direction, tr } = useLocale();
  const id = useId();
  const busy = state.phase === 'loading' || state.phase === 'refreshing';
  const notice = {
    loading: tr('جارٍ تحميل بيانات المشروع', 'Loading project snapshot'),
    refreshing: tr('جارٍ تحديث بيانات المشروع', 'Refreshing project snapshot'),
    stale: tr('تعذّر التحديث. تُعرض آخر بيانات متاحة', 'Refresh failed. Showing the last available snapshot'),
    denied: tr('يلزم دخول المالك لعرض بيانات المشروع', 'Owner access required'),
    missing: tr('المشروع غير موجود أو لم يعد متاحًا لك', 'Project not found or no longer accessible'),
    unavailable: tr('بيانات المشروع غير متاحة الآن', 'Project snapshot unavailable'),
    ready: '',
  }[state.phase];
  const snapshot = 'snapshot' in state ? state.snapshot : undefined;
  const format = new Intl.NumberFormat(language);
  return (
    <section className={styles.overview} lang={language} dir={direction} aria-labelledby={id}>
      <header className={styles.header}>
        <div>
          <h1 id={id}>{tr('مساعد الفريق', 'Team Coordinator')}</h1>
          <p>{tr('نظرة على مهام المشروع للقراءة فقط', 'Read-only project overview')}</p>
        </div>
        <button type="button" onClick={onRefresh} disabled={busy}>{tr('تحديث', 'Refresh')}</button>
      </header>
      <output className={styles.notice}>{notice}</output>
      <div aria-busy={busy}>
        {snapshot && <>
          <p className={styles.cutoff}>{tr('البيانات حتى', 'Snapshot cutoff')}: <UtcTime value={snapshot.cutoffAt} /></p>
          {snapshot.tasks.length ? <>
            <h2>{tr('ملخص الصفحة الأولى', 'First page at a glance')}</h2>
            <dl className={styles.counts}>
              <div><dt>{tr('إنجاز تم التحقق منه', 'Verified completion')}</dt><dd>{format.format(snapshot.counts.reviewedComplete)}</dd></div>
              <div><dt>{tr('إنجاز بحسب إفادة المشارك', 'Self-reported completion')}</dt><dd>{format.format(snapshot.counts.selfAttestedComplete)}</dd></div>
              <div><dt>{tr('حالة الدليل غير معروفة', 'Evidence status unknown')}</dt><dd>{format.format(snapshot.counts.unknown)}</dd></div>
              <div><dt>{tr('مهام مفتوحة ومتأخرة', 'Open and overdue')}</dt><dd>{format.format(snapshot.counts.overdueOpen)}</dd></div>
            </dl>
            <h2>{tr('المهام', 'Tasks')}</h2>
            <ul className={styles.list}>
              {snapshot.tasks.map(task => <TaskRow key={task.taskId} task={task} />)}
            </ul>
            {snapshot.nextCursor && <p>{tr('هناك مهام أخرى لا تعرضها هذه النظرة', 'More tasks exist outside this overview')}</p>}
          </> : <p>{tr('لا توجد مهام في هذا المشروع', 'No tasks in this project')}</p>}
          {snapshot.sources.dependencies === 'unavailable' && <p>{tr('بيانات المهام المرتبطة غير متاحة', 'Dependency data unavailable')}</p>}
          {snapshot.sources.approvals === 'unavailable' && <p>{tr('بيانات الموافقات غير متاحة', 'Approval data unavailable')}</p>}
        </>}
      </div>
    </section>
  );
}
