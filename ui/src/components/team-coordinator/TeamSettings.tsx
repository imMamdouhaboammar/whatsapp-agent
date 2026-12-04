import { useState } from 'react';
import { useLocale } from '../../locale-context';

export interface EnrolledMemberRow {
  memberId: string;
  displayName: string;
  role: string;
  zone: string;
  active: boolean;
  consentStatus: 'granted' | 'pending' | 'revoked';
}

export interface TeamSettingsProps {
  projectId: string;
  mode: 'shadow' | 'copilot' | 'autopilot' | 'paused';
  members: readonly EnrolledMemberRow[];
  loading: boolean;
  error: string | null;
  onEnroll: (input: { projectId: string; displayName: string; zone: string; role: string }) => Promise<void>;
  onRevoke: (memberId: string) => Promise<void>;
  onModeChange: (mode: 'shadow' | 'copilot' | 'paused') => Promise<void>;
}

export function TeamSettings({
  projectId,
  mode,
  members,
  loading,
  error,
  onEnroll,
  onRevoke,
  onModeChange,
}: TeamSettingsProps) {
  const { language, direction, tr } = useLocale();
  const [displayName, setDisplayName] = useState('');
  const [zone, setZone] = useState('Africa/Cairo');
  const [role, setRole] = useState('contributor');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!displayName.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onEnroll({ projectId, displayName: displayName.trim(), zone: zone.trim(), role });
      setDisplayName('');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section lang={language} dir={direction} className="flex flex-col gap-5 text-[var(--wa-text)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wa-border)] pb-3">
        <div>
          <h2 className="text-lg font-semibold">{tr('إعدادات الفريق والصلاحيات', 'Team & Authorization Settings')}</h2>
          <p className="text-sm text-[var(--wa-text-muted)]">
            {tr('الوضع الحالي:', 'Current mode:')} <strong>{mode === 'shadow' ? tr('تجريبي (Shadow)', 'Shadow') : mode}</strong>
          </p>
        </div>
        <fieldset className="flex gap-2 border-0 p-0" aria-label={tr('تبديل وضع التشغيل', 'Operating mode')}>
          {(['shadow', 'copilot', 'paused'] as const).map(nextMode => (
            <button
              key={nextMode}
              type="button"
              aria-pressed={mode === nextMode}
              onClick={() => void onModeChange(nextMode)}
              className="min-h-10 rounded-md border border-[var(--wa-border)] px-3 text-sm"
            >
              {nextMode === 'shadow' ? tr('تجريبي (Shadow)', 'Shadow') : nextMode === 'copilot' ? tr('مساعد بموافقة', 'Copilot') : tr('إيقاف مؤقت', 'Paused')}
            </button>
          ))}
        </fieldset>
      </div>

      <form onSubmit={e => void handleSubmit(e)} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span>{tr('اسم العضو', 'Member name')}</span>
          <input
            type="text"
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            placeholder={tr('مثال: أحمد', 'e.g. Ahmed')}
            className="min-h-10 rounded-md border border-[var(--wa-border)] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>{tr('المنطقة الزمنية', 'Working timezone')}</span>
          <input
            type="text"
            value={zone}
            onChange={e => setZone(e.target.value)}
            className="min-h-10 rounded-md border border-[var(--wa-border)] px-3"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>{tr('الدور', 'Role')}</span>
          <select value={role} onChange={e => setRole(e.target.value)} className="min-h-10 rounded-md border border-[var(--wa-border)] px-3">
            <option value="contributor">{tr('عضو فريق', 'Contributor')}</option>
            <option value="reviewer">{tr('مراجع', 'Reviewer')}</option>
          </select>
        </label>
        <button type="submit" disabled={submitting} className="min-h-10 rounded-md bg-[var(--wa-green-dark)] px-4 text-sm text-white">
          {tr('تسجيل عضو موثّق', 'Enroll team member')}
        </button>
      </form>

      {loading ? (
        <output className="text-sm">{tr('جارٍ تحميل الأعضاء...', 'Loading members...')}</output>
      ) : error ? (
        <p role="alert" className="text-sm text-[var(--wa-danger)]">{tr('تعذّر تحميل بيانات الأعضاء حاليًا.', 'Members list is currently unavailable.')}</p>
      ) : members.length === 0 ? (
        <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا يوجد أعضاء مسجلون بعد.', 'No enrolled members yet.')}</p>
      ) : (
        <ul className="divide-y divide-[var(--wa-border)]">
          {members.map(member => (
            <li key={member.memberId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <div className="font-medium">{member.displayName}</div>
                <div className="text-xs text-[var(--wa-text-muted)]">
                  {member.role} · {member.zone} · {member.consentStatus}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onRevoke(member.memberId)}
                className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm"
              >
                {tr('إلغاء الموافقة / خروج', 'Opt out / Revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
