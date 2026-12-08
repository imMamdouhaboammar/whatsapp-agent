import type { TeamCoordinatorTaskDetail, TeamCoordinatorTimeline } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';

export interface TaskDetailProps {
  detail: TeamCoordinatorTaskDetail;
  timeline: TeamCoordinatorTimeline | null;
  onTimelinePage?: (after?: {revision:number}) => void;
  timelineLoading?: boolean;
  timelineFailed?: boolean;
  timelinePage?: number;
  onPause?: (taskId: string) => void;
  onClose: () => void;
}

export function TaskDetail({ detail, timeline, onPause, onClose,onTimelinePage,timelineLoading,timelineFailed,timelinePage=1 }: TaskDetailProps) {
  const { language, direction, tr } = useLocale();
  return (
    <section lang={language} dir={direction} className="flex flex-col gap-4 border-t border-[var(--wa-border)] pt-4 text-[var(--wa-text)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">{tr('تفاصيل المهمة', 'Task Detail')} · {detail.taskId.slice(0, 8)}</h3>
          <p className="text-sm text-[var(--wa-text-muted)]">
            {detail.state} · {detail.health} · {detail.substantiation} · {detail.criterionCount} {tr('معايير', 'criteria')}
          </p>
        </div>
        <div className="flex gap-2">
          {onPause && <button type="button" onClick={() => onPause(detail.taskId)} className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إيقاف مؤقت', 'Pause')}
          </button>}
          <button type="button" onClick={onClose} className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إغلاق', 'Close')}
          </button>
        </div>
      </div>

      <div>
        <h4 className="text-sm font-medium">{tr('الأدلة المسجلة', 'Recorded Evidence')}</h4>
        {detail.evidence.length === 0 ? (
          <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد أدلة بعد.', 'No evidence recorded yet.')}</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {detail.evidence.map(ev => (
              <li key={ev.evidenceId}>{ev.kind} · {new Date(ev.observedAt).toISOString()}</li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className="text-sm font-medium">{tr('السجل الزمني', 'Timeline')}</h4>
        {timelineLoading?<output className="block">{tr('جارٍ تحميل السجل…','Loading timeline…')}</output>:timelineFailed?<p role="alert">{tr('تعذر تحميل السجل.','Timeline unavailable.')}</p>:null}
        {!timelineLoading&&!timelineFailed&&(!timeline || timeline.events.length === 0) ? (
          <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد أحداث.', 'No timeline events.')}</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {timeline?.events.map(ev => (
              <li key={ev.eventId}>#{ev.revision} · {ev.kind} · {new Date(ev.occurredAt).toISOString()}</li>
            ))}
          </ul>
        )}
        {timeline?.blockedByCutoff&&<p className="tc-state">{tr('بعض الأحداث غير متاحة حتى وقت اللقطة.','Some events are not yet visible at this snapshot cutoff.')}</p>}
        {onTimelinePage&&<div className="tc-pagination"><span>{tr('صفحة السجل','Timeline page')} {timelinePage}</span>
          {timelinePage>1&&<button type="button" className="tc-secondary" disabled={timelineLoading} onClick={()=>onTimelinePage()}>{tr('أول صفحة سجل','First timeline page')}</button>}
          {timeline?.nextCursor&&!timeline.blockedByCutoff&&<button type="button" className="tc-secondary" disabled={timelineLoading} onClick={()=>onTimelinePage(timeline.nextCursor??undefined)}>{tr('صفحة السجل التالية','Next timeline page')}</button>}
          {(timelineFailed||timeline?.blockedByCutoff)&&<button type="button" className="tc-secondary" disabled={timelineLoading} onClick={()=>onTimelinePage()}>{tr('تحديث السجل','Refresh timeline')}</button>}
        </div>}
      </div>
    </section>
  );
}
