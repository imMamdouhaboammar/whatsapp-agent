import { useLocale } from '../../locale-context';

export interface MemoryLibraryRow {
  memoryId: string;
  kind: string;
  normalizedKey: string;
  content: string;
  revision: number;
  status: string;
}

export interface MemoryLibraryPanelProps {
  memories: readonly MemoryLibraryRow[];
  busy?: boolean;
  onRevoke: (memoryId: string, revision: number) => Promise<void>;
}

export function MemoryLibraryPanel({ memories, onRevoke,busy }: MemoryLibraryPanelProps) {
  const { language, direction, tr } = useLocale();
  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <h2 className="text-lg font-semibold">{tr('مكتبة الذاكرة والقواعد', 'Scoped Memory Library')}</h2>
      {memories.length === 0 ? (
        <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد قواعد مسجلة.', 'No active memory records.')}</p>
      ) : (
        <ul className="divide-y divide-[var(--wa-border)]">
          {memories.map(item => (
            <li key={item.memoryId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <div className="text-sm font-medium">{item.content}</div>
                <div className="text-xs text-[var(--wa-text-muted)]">{item.kind} · {item.normalizedKey} · rev {item.revision}</div>
              </div>
              <button
                type="button"
                disabled={busy} onClick={() => void onRevoke(item.memoryId, item.revision)}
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
