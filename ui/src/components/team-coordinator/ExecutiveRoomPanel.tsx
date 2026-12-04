import { useLocale } from '../../locale-context';

export interface ExecutiveRoomPanelProps {
  roomId: string;
  status: 'verified' | 'suspended' | 'revoked';
  bindingRevision: number;
  membershipEpoch: number;
  onReverify: () => Promise<void>;
  onRevoke: () => Promise<void>;
}

export function ExecutiveRoomPanel({
  roomId,
  status,
  bindingRevision,
  membershipEpoch,
  onReverify,
  onRevoke,
}: ExecutiveRoomPanelProps) {
  const { language, direction, tr } = useLocale();
  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--wa-border)] pb-2">
        <div>
          <h2 className="text-lg font-semibold">{tr('غرفة القيادة التنفيذية', 'Executive Command Room')}</h2>
          <p className="text-xs text-[var(--wa-text-muted)]">
            {roomId} · {status} · rev {bindingRevision} · epoch {membershipEpoch}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void onReverify()} className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إعادة التحقق', 'Reverify')}
          </button>
          <button type="button" onClick={() => void onRevoke()} className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إلغاء الربط', 'Revoke')}
          </button>
        </div>
      </div>
    </section>
  );
}
