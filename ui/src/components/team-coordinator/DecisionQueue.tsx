import { useState } from 'react';
import { useLocale } from '../../locale-context';

export interface PendingApprovalItem {
  approvalId: string;
  taskId: string;
  recipientLabel: string;
  proposedText: string;
  authorityReason: string;
  digest: string;
  expectedRevision: number;
  expiresAt: number;
}

export interface DecisionQueueProps {
  approvals: readonly PendingApprovalItem[];
  onDecide: (input: { approvalId: string; decision: 'approve' | 'reject'; digest: string; expectedRevision: number }) => Promise<void>;
}

export function DecisionQueue({ approvals, onDecide }: DecisionQueueProps) {
  const { language, direction, tr } = useLocale();
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handle(item: PendingApprovalItem, decision: 'approve' | 'reject') {
    if (busyId) return;
    setBusyId(item.approvalId);
    try {
      await onDecide({
        approvalId: item.approvalId,
        decision,
        digest: item.digest,
        expectedRevision: item.expectedRevision,
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section lang={language} dir={direction} className="flex flex-col gap-3 text-[var(--wa-text)]">
      <h2 className="text-lg font-semibold">{tr('قائمة القرارات المعلقة', 'Pending Decisions')}</h2>
      {approvals.length === 0 ? (
        <p className="text-sm text-[var(--wa-text-muted)]">{tr('لا توجد قرارات معلقة.', 'No pending approvals.')}</p>
      ) : (
        <ul className="divide-y divide-[var(--wa-border)]">
          {approvals.map(item => (
            <li key={item.approvalId} className="flex flex-col gap-2 py-3">
              <div className="text-sm font-medium">
                {item.recipientLabel} · <span className="text-xs text-[var(--wa-text-muted)]">{item.authorityReason}</span>
              </div>
              <blockquote className="border-s-2 border-[var(--wa-border)] ps-3 text-sm">{item.proposedText}</blockquote>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--wa-text-muted)]">
                <span>{tr('ينتهي:', 'Expires:')} {new Date(item.expiresAt).toISOString()}</span>
                <button
                  type="button"
                  disabled={busyId === item.approvalId}
                  onClick={() => void handle(item, 'approve')}
                  className="min-h-9 rounded-md bg-[var(--wa-green-dark)] px-3 text-sm text-white"
                >
                  {tr('اعتماد', 'Approve')}
                </button>
                <button
                  type="button"
                  disabled={busyId === item.approvalId}
                  onClick={() => void handle(item, 'reject')}
                  className="min-h-9 rounded-md border border-[var(--wa-border)] px-3 text-sm"
                >
                  {tr('رفض', 'Reject')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
