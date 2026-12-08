import type { TeamCoordinatorTaskList } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';

export type TaskRow = TeamCoordinatorTaskList['tasks'][number];
export type TaskFilter = 'all' | 'blocked' | 'overdue' | 'unknown';

export interface TaskTableProps {
  tasks: readonly TaskRow[];
  filter: TaskFilter;
  onFilterChange: (next: TaskFilter) => void;
  onSelectTask: (taskId: string) => void;
}

export function TaskTable({ tasks, filter, onFilterChange, onSelectTask }: TaskTableProps) {
  const { language, direction, tr } = useLocale();
  const visible = tasks.filter(task => {
    if (filter === 'blocked') return task.health === 'blocked';
    if (filter === 'overdue') return task.overdue;
    if (filter === 'unknown') return task.health === 'unknown';
    return true;
  });

  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0" aria-label={tr('تصفية المهام', 'Filter tasks')}>
        {(['all', 'blocked', 'overdue', 'unknown'] as const).map(key => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => onFilterChange(key)}
            className="min-h-9 rounded-full border border-[var(--wa-border)] px-3 text-sm"
          >
            {key === 'all' ? tr('الكل', 'All') : key === 'blocked' ? tr('معطّلة', 'Blocked') : key === 'overdue' ? tr('متأخرة', 'Overdue') : tr('غير معروف', 'Unknown')}
          </button>
        ))}
      </fieldset>

      {visible.length === 0 ? (
        <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد مهام مطابقة للتصفية.', 'No matching tasks.')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-start text-sm">
            <thead>
              <tr className="border-b border-[var(--wa-border)]">
                <th className="py-2 pe-3">{tr('المهمة', 'Task')}</th>
                <th className="py-2 pe-3">{tr('الحالة', 'State')}</th>
                <th className="py-2 pe-3">{tr('الصحة', 'Health')}</th>
                <th className="py-2 pe-3">{tr('المنطقة الزمنية', 'Zone')}</th>
                <th className="py-2 pe-3">{tr('المعايير', 'Criteria')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(task => (
                <tr key={task.taskId} className="border-b border-[var(--wa-border)]">
                  <td className="py-2 pe-3">
                    <button type="button" onClick={() => onSelectTask(task.taskId)} className="underline">
                      {task.taskId.slice(0, 8)}
                    </button>
                  </td>
                  <td className="py-2 pe-3">{task.state}</td>
                  <td className="py-2 pe-3">{task.health}</td>
                  <td className="py-2 pe-3">{task.zone}</td>
                  <td className="py-2 pe-3">{task.criterionCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
