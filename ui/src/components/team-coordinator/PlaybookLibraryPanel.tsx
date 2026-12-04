import { useLocale } from '../../locale-context';

export interface PlaybookSummaryRow {
  playbookId: string;
  slug: string;
  activeRevision: number;
  lifecycle: string;
  triggerCount: number;
}

export interface PlaybookLibraryPanelProps {
  playbooks: readonly PlaybookSummaryRow[];
  onRevoke: (playbookId: string) => Promise<void>;
}

export function PlaybookLibraryPanel({ playbooks, onRevoke }: PlaybookLibraryPanelProps) {
  const { language, direction, tr } = useLocale();
  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <h2 className="text-lg font-semibold">{tr('مكتبة الإجراءات المعتمدة', 'Approved Playbook Library')}</h2>
      {playbooks.length === 0 ? (
        <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد إجراءات منشورة بعد.', 'No published playbooks yet.')}</p>
      ) : (
        <ul className="divide-y divide-[var(--wa-border)]">
          {playbooks.map(pb => (
            <li key={pb.playbookId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <div className="text-sm font-medium">{pb.slug}</div>
                <div className="text-xs text-[var(--wa-text-muted)]">
                  v{pb.activeRevision} · {pb.lifecycle} · {pb.triggerCount} {tr('مشغّلات', 'triggers')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onRevoke(pb.playbookId)}
                className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm"
              >
                {tr('إلغاء', 'Revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
