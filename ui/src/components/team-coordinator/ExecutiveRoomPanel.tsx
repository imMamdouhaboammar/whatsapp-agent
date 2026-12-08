import { useLocale } from '../../locale-context';

export interface ExecutiveRoomPanelProps {
  roomId: string;
  status: 'verified' | 'suspended' | 'revoked';
  bindingRevision: number;
  membershipEpoch: number;
  busy?:boolean;
  canReverify?:boolean;
  onReverify: () => Promise<void>;
  onRevoke: () => Promise<void>;
}

export function ExecutiveRoomPanel({
  roomId,
  status,
  bindingRevision,
  membershipEpoch,
  onReverify,
  busy,canReverify,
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
          <button type="button" disabled={busy||!canReverify||status==='revoked'} onClick={() => void onReverify()} className="min-h-11 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إعادة التحقق', 'Reverify')}
          </button>
          <button type="button" disabled={busy||status==='revoked'} onClick={() => void onRevoke()} className="min-h-11 rounded-md border border-[var(--wa-border)] px-3 text-sm">
            {tr('إلغاء الربط', 'Revoke')}
          </button>
        </div>
      </div>
      {!canReverify&&status!=='revoked'&&<p className="text-sm text-[var(--text-muted)]">{tr('التحقق من العضوية يتطلب اتصالًا موثوقًا بمزود الرسائل.','Membership verification requires a trusted transport connection.')}</p>}
    </section>
  );
}
