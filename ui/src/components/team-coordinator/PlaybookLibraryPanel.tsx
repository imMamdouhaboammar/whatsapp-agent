import { useLocale } from '../../locale-context';

export interface PlaybookSummaryRow {
  playbookId: string;
  slug: string;
  activeRevision: number;
  lifecycle: string;
  stepCount: number;
}

export interface PlaybookLibraryPanelProps {
  playbooks: readonly PlaybookSummaryRow[];
  busy?:boolean;
  onRevoke: (playbookId: string, revision:number) => Promise<void>;
}

export function PlaybookLibraryPanel({ playbooks, onRevoke,busy }: PlaybookLibraryPanelProps) {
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
                  v{pb.activeRevision} · {pb.lifecycle} · {pb.stepCount} {tr('خطوات', 'steps')}
                </div>
              </div>
              <button
                type="button"
                disabled={busy} onClick={() => void onRevoke(pb.playbookId,pb.activeRevision)}
                className="min-h-11 rounded-md border border-[var(--wa-border)] px-3 text-sm"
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
