import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { CompactionDecision, CompactionOutcome, CompactionProposal } from '../api/types';
import { useLocale } from '../locale-context';

type Translate = (ar: string, en: string) => string;

function keptLine(kept: number, tr: Translate): string {
  if (kept === 0) return tr('مفيش قاعدة هتفضل زي ما هي', 'No rule stays as it is');
  if (kept === 1) return tr('قاعدة واحدة هتفضل زي ما هي', '1 rule stays as it is');
  if (kept === 2) return tr('قاعدتين هيفضلوا زي ما هما', '2 rules stay as they are');
  if (kept <= 10) return tr(`${kept} قواعد هيفضلوا زي ما هما`, `${kept} rules stay as they are`);
  return tr(`${kept} قاعدة هيفضلوا زي ما هما`, `${kept} rules stay as they are`);
}

interface CompactionProposalCardProps {
  proposal: CompactionProposal;
  busy: boolean;
  onDecide: (decision: CompactionDecision) => void;
}

/** #319: what the merge would change, laid out for an approve or keep decision. */
export function CompactionProposalCard({ proposal, busy, onDecide }: CompactionProposalCardProps) {
  const { tr } = useLocale();
  const original = new Set(proposal.originalRules);
  const proposed = [...new Set(proposal.proposedRules)];
  const removed = [...new Set(proposal.droppedRules)];
  const newWording = proposed.filter((rule) => !original.has(rule));
  const kept = proposed.length - newWording.length;

  return (
    <section className="wa-ps-card wa-ps-compaction" aria-labelledby="wa-ps-compaction-title">
      <div className="wa-ps-card-head">
        <div>
          <h2 id="wa-ps-compaction-title">{tr('اقتراح لدمج القواعد المتعلمة', 'Proposed merge of learned rules')}</h2>
          <p>{tr('قواعدك الحالية شغالة زي ما هي لحد ما توافق على الدمج.', 'Your current rules stay in force until you approve.')}</p>
        </div>
      </div>
      <div className="wa-ps-section-body">
        <h3>{tr(`هتتشال أو تتكتب بصياغة تانية (${removed.length})`, `Removed or reworded (${removed.length})`)}</h3>
        <ul className="wa-ps-compaction-list is-removed" dir="auto">
          {removed.map((rule) => <li key={rule}>{rule}</li>)}
        </ul>
        {newWording.length > 0 && <>
          <h3>{tr(`الصياغة الجديدة (${newWording.length})`, `New wording (${newWording.length})`)}</h3>
          <ul className="wa-ps-compaction-list is-added" dir="auto">
            {newWording.map((rule) => <li key={rule}>{rule}</li>)}
          </ul>
        </>}
        <p className="wa-ps-field-meta">
          {keptLine(kept, tr)}
        </p>
        <div className="wa-ps-compaction-actions">
          <button type="button" className="wa-ps-button wa-ps-button-primary" disabled={busy} onClick={() => onDecide('approve')}>
            {tr('اعتمد الدمج', 'Apply merge')}
          </button>
          <button type="button" className="wa-ps-button wa-ps-button-quiet" disabled={busy} onClick={() => onDecide('reject')}>
            {tr('خلّي القواعد زي ما هي', 'Keep my rules')}
          </button>
        </div>
      </div>
    </section>
  );
}

/** Loads the pending proposal, if any, and records the owner's decision on it. */
export function LearningCompactionPanel() {
  const { tr } = useLocale();
  const [proposal, setProposal] = useState<CompactionProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CompactionOutcome | 'error' | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const pending = await api.getPendingCompaction();
        if (!cancelled) setProposal(pending);
      } catch {
        // No proposal to show when the learning state cannot be read; the rules are unchanged.
      }
    };
    void load();
    return () => { cancelled = true; };
  }, []);

  const decide = async (decision: CompactionDecision) => {
    // A second click lands before React re-renders with busy set, so guard synchronously.
    if (!proposal || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      setOutcome(await api.resolveCompaction(proposal.id, decision));
      setProposal(null);
    } catch {
      setOutcome('error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const messages: Record<CompactionOutcome | 'error', string> = {
    applied: tr('اتطبق الدمج على قواعدك.', 'The merge was applied to your rules.'),
    rejected: tr('قواعدك فضلت زي ما هي.', 'Your rules were kept as they are.'),
    stale: tr('قواعدك اتغيرت بعد الاقتراح ده، فما اتطبقش حاجة.', 'Your rules changed after this proposal, so nothing was applied.'),
    blocked: tr('فحص الأمان وقف الدمج، وقواعدك زي ما هي.', 'The safety check stopped the merge; your rules are unchanged.'),
    not_found: tr('الاقتراح ده ما بقاش موجود، وقواعدك زي ما هي.', 'This proposal no longer exists; your rules are unchanged.'),
    error: tr('ما قدرناش نحفظ قرارك. جرّب تاني.', 'Your decision could not be saved. Try again.'),
  };

  return (
    <>
      {outcome && <output className={`wa-ps-feedback-banner ${outcome === 'applied' || outcome === 'rejected' ? 'is-success' : 'is-error'}`}>{messages[outcome]}</output>}
      {proposal && <CompactionProposalCard proposal={proposal} busy={busy} onDecide={(decision) => { void decide(decision); }} />}
    </>
  );
}
