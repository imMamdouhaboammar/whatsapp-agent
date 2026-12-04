import type { TeamCoordinatorTaskDetail, TeamCoordinatorTimeline } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';

export interface TaskDetailProps {
  detail: TeamCoordinatorTaskDetail;
  timeline: TeamCoordinatorTimeline | null;
  onPause: (taskId: string) => void;
  onClose: () => void;
}

export function TaskDetail({ detail, timeline, onPause, onClose }: TaskDetailProps) {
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
          <button type="button" onClick={() => onPause(detail.taskId)} className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إيقاف مؤقت', 'Pause')}
          </button>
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
        {!timeline || timeline.events.length === 0 ? (
          <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد أحداث.', 'No timeline events.')}</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {timeline.events.map(ev => (
              <li key={ev.eventId}>#{ev.revision} · {ev.kind} · {new Date(ev.occurredAt).toISOString()}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
