import type { TeamCoordinatorDigest } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';

export interface DigestViewProps {
  digest: TeamCoordinatorDigest | null;
}

export function DigestView({ digest }: DigestViewProps) {
  const { language, direction, tr } = useLocale();
  if (!digest) {
    return (
      <section lang={language} dir={direction} className="text-sm text-[var(--wa-text-muted)]">
        {tr('لا يوجد ملخص متاح بعد.', 'No digest report available yet.')}
      </section>
    );
  }
  const { counts } = digest;
  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--wa-border)] pb-2">
        <h2 className="text-lg font-semibold">{tr('ملخص المتابعة والأدلة', 'Evidence Digest')}</h2>
        <span className="text-xs text-[var(--wa-text-muted)]">
          {tr('حد البيانات (UTC):', 'Snapshot cutoff (UTC):')} {new Date(digest.cutoffAt).toISOString()}
        </span>
      </div>
      <p className="text-sm text-[var(--text-muted)]">{tr('الأعداد تخص الصفحة الحالية فقط.', 'Counts cover the current page only.')}</p>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-[var(--wa-text-muted)]">{tr('مكتمل وموثّق', 'Verified completion')}</dt><dd className="text-lg font-semibold">{counts.reviewedComplete}</dd></div>
        <div><dt className="text-[var(--wa-text-muted)]">{tr('مبلّغ ذاتيًا', 'Self-reported')}</dt><dd className="text-lg font-semibold">{counts.selfAttestedComplete}</dd></div>
        <div><dt className="text-[var(--wa-text-muted)]">{tr('إفادات قيد المراجعة', 'Participant claims')}</dt><dd className="text-lg font-semibold">{counts.participantClaims}</dd></div>
        <div><dt className="text-[var(--wa-text-muted)]">{tr('غير معروف', 'Unknown')}</dt><dd className="text-lg font-semibold">{counts.unknown}</dd></div>
      </dl>
    </section>
  );
}
