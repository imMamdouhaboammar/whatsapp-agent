import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Layers, LoaderCircle, RefreshCw, Search } from 'lucide-react';
import { api, ApiError } from '../api/client';
import type { ChatMessage, ContextBudgetStatus, ConversationFold } from '../api/types';
import { useLocale } from '../locale-context';
import { ToolDialog } from './ToolDialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

type JobResult = Awaited<ReturnType<typeof api.getFoldJob>>;
type Operation = 'idle' | 'starting' | 'processing' | 'unverified' | 'refreshing';
type Message = { kind: 'success' | 'neutral' | 'warning' | 'error'; ar: string; en: string };

export function ContextCompressionModal({ chatId, status, onRefresh, onStatusChange, onClose }: {
  chatId: string;
  status: ContextBudgetStatus;
  onRefresh: () => Promise<void>;
  onStatusChange: (status: ContextBudgetStatus) => void;
  onClose: () => void;
}) {
  const { tr, language, direction } = useLocale();
  const [operation, setOperation] = useState<Operation>('idle');
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<JobResult | null>(null);
  const [feedback, setFeedback] = useState<Message | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<{ messages: ChatMessage[]; folds: ConversationFold[] } | null>(null);
  const [searchError, setSearchError] = useState(false);
  const lock = useRef(false);
  const searchLock = useRef(false);
  const mounted = useRef(true);
  const statusChange = useRef(onStatusChange);
  useEffect(() => { statusChange.current = onStatusChange; }, [onStatusChange]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const busy = operation === 'starting' || operation === 'processing' || operation === 'refreshing';
  const format = (value: number) => new Intl.NumberFormat(language === 'ar' ? 'ar-EG' : 'en-US').format(value);
  const percent = status.targetContextBudget > 0 ? Math.max(0, status.currentTokens / status.targetContextBudget * 100) : 0;
  const tiers = [
    { id: 'tier1', name: tr('جلسات المحادثة', 'Sessions'), detail: tr('ملخصات الحديث الأخير', 'Recent conversation summaries'), count: status.tier1Count },
    { id: 'tier2', name: tr('محطات مهمة', 'Milestones'), detail: tr('ملخصات الجلسات المجمعة', 'Combined session summaries'), count: status.tier2Count },
    { id: 'tier3', name: tr('أرشيف طويل الأمد', 'Archive'), detail: tr('ملخصات الذاكرة التاريخية', 'Long-term historical summaries'), count: status.tier3Count },
  ];
  useEffect(() => {
    if (operation !== 'processing' || !jobId) return undefined;
    const controller = new AbortController();
    const deadline = Date.now() + 120_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unverified = (expired = false) => {
      if (controller.signal.aborted) return;
      lock.current = false;
      setOperation(expired ? 'idle' : 'unverified');
      if (expired) setJobId(null);
      setFeedback(expired
        ? {kind:'warning',ar:'لم تعد نتيجة الطلب متاحة. حدّث الحالة قبل إعادة الضغط.',en:'The job record is no longer available. Refresh before compressing again.'}
        : {kind:'warning',ar:'لم يتم تأكيد النتيجة بعد. تحقق من التقدم قبل إعادة الطلب.',en:'The outcome is not confirmed yet. Check progress before retrying.'});
    };
    const poll = async () => {
      try {
        const result = await api.getFoldJob(chatId, jobId, controller.signal);
        if (controller.signal.aborted) return;
        if (result.jobId !== jobId) throw new Error('Unexpected job');
        if (result.status === 'processing') {
          if (Date.now() >= deadline) unverified();
          else timer = setTimeout(() => void poll(), 1000);
          return;
        }
        if (result.context) statusChange.current(result.context);
        setJob(result); setJobId(null);
        lock.current = false; setOperation('idle');
        if (result.status === 'completed') setFeedback({kind:'success',ar:'اكتمل الضغط وحُفظ الملخص.',en:'Compression completed. Summary saved.'});
        else if (result.status === 'partial') setFeedback({kind:'warning',ar:'حُفظ جزء من الملخصات، لكن لم تكتمل جميع مراحل الضغط.',en:'A summary was saved, but a later compression stage failed.'});
        else if (result.status === 'no_eligible') setFeedback({kind:'neutral',ar:'لا توجد رسائل مؤهلة للضغط الآن وفق قواعد الذاكرة.',en:'No eligible history to compress under the memory policy.'});
        else if (result.status === 'busy') setFeedback({kind:'warning',ar:'قائمة الضغط ممتلئة. أعد المحاولة لاحقًا.',en:'Compression queue is full. Try again later.'});
        else setFeedback({kind:'error',ar:'فشل الضغط. لم يُحفظ ملخص جديد. يمكنك إعادة المحاولة.',en:'Compression failed. No new summary was saved. You can retry.'});
      } catch (error) {
        unverified(error instanceof ApiError && error.status === 404);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [chatId, jobId, operation]);

  const refresh = async () => {
    if (lock.current) return;
    lock.current = true; setOperation('refreshing'); setFeedback(null);
    try { await onRefresh(); }
    catch { if (mounted.current) setFeedback({kind:'error',ar:'تعذّر تحديث حالة السياق. حاول مرة أخرى.',en:'Could not refresh context. Try again.'}); }
    finally { if (mounted.current) { lock.current = false; setOperation(jobId ? 'unverified' : 'idle'); } }
  };
  const compress = async () => {
    if (lock.current) return;
    lock.current = true; setFeedback(null);
    if (jobId) { setOperation('processing'); return; }
    setJob(null); setOperation('starting');
    try {
      const result = await api.foldNow(chatId);
      if (!mounted.current) return;
      setJobId(result.jobId); setOperation('processing');
    } catch {
      if (!mounted.current) return;
      lock.current = false; setOperation('idle');
      setFeedback({kind:'error',ar:'تعذّر تأكيد بدء الضغط. حدّث الحالة قبل إعادة المحاولة.',en:'Could not confirm compression started. Refresh before retrying.'});
    }
  };
  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim() || query.trim().length > 200 || searchLock.current) return;
    searchLock.current = true; setSearching(true); setSearchError(false); setResults(null);
    try {
      const response = await api.searchMemory(chatId, query.trim());
      if (mounted.current) setResults(response.results);
    } catch { if (mounted.current) setSearchError(true); }
    finally { if (mounted.current) { searchLock.current = false; setSearching(false); } }
  };
  const pending = operation === 'starting' || operation === 'processing';
  return <ToolDialog title={tr('سياق المحادثة وذاكرتها', 'Context & memory')} description={tr('تابع تقديرات السياق والملخصات وابحث في الرسائل السابقة.', 'Inspect context estimates, summaries and previous messages.')} wide busy={busy} className="wa-context-dialog" onClose={onClose} footer={<>
    <div className="wa-context-feedback" aria-live="polite" aria-atomic="true">
      {pending && <output className="wa-context-feedback-row"><LoaderCircle className="wa-context-spinner" size={18} aria-hidden="true"/><div><strong>{tr('جارٍ ضغط السياق…','Compressing context…')}</strong><p>{tr('يتم التحقق من الرسائل المؤهلة وحفظ الملخص.','Checking eligible history and saving the summary.')}</p></div></output>}
      {feedback && <div className="wa-context-feedback-row" data-kind={feedback.kind} role={feedback.kind === 'error' ? 'alert' : 'status'}>{feedback.kind === 'success' && <CheckCircle2 size={18} aria-hidden="true"/>}<div><strong>{tr(feedback.ar,feedback.en)}</strong>{job?.fold && (job.status === 'completed' || job.status === 'partial') && <p>{format(job.fold.messageCount)} {tr('رسالة يشملها الملخص','messages covered by the summary')} · {tr('المستوى','Tier')} {job.fold.tier}</p>}</div></div>}
    </div>
    <div className="wa-context-actions">
      <button type="button" className="wa-tool-button" disabled={busy} onClick={() => void refresh()}>{operation === 'refreshing' ? <LoaderCircle className="wa-context-spinner" size={16}/> : <RefreshCw size={16}/>}<span>{operation === 'refreshing' ? tr('جارٍ التحديث…', 'Refreshing…') : tr('تحديث الحالة', 'Refresh status')}</span></button>
      <button type="button" className="wa-tool-button wa-tool-primary" disabled={busy} onClick={() => void compress()}>{pending ? <LoaderCircle className="wa-context-spinner" size={17}/> : <Layers size={17}/>}<span>{pending ? tr('جارٍ الضغط…', 'Compressing…') : jobId ? tr('تحقق من التقدم','Check progress') : tr('ضغط السياق', 'Compress context')}</span></button>
    </div>
  </>}>
    <Tabs defaultValue="overview" dir={direction} className="wa-context-tabs-root">
      <TabsList className="wa-context-tabs" aria-label={tr('أقسام السياق والذاكرة','Context and memory sections')}>
        <TabsTrigger value="overview">{tr('نظرة عامة','Overview')}</TabsTrigger>
        <TabsTrigger value="search">{tr('بحث الذاكرة','Memory search')}</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" className="wa-context-panel">
        <div className="wa-context-budget">
          <div className="wa-context-budget-head"><h3>{tr('استهلاك السياق التقديري', 'Estimated context usage')}</h3><span className="wa-context-percent" dir="ltr">{format(Math.round(percent * 10) / 10)}%</span></div>
          <p className="wa-context-count"><strong>{format(status.currentTokens)}</strong> <span>/ {format(status.targetContextBudget)} {tr('توكن', 'tokens')}</span></p>
          <progress className={percent >= 90 ? 'wa-context-progress is-critical' : percent >= 75 ? 'wa-context-progress is-high' : 'wa-context-progress'} max={100} value={Math.min(100,percent)} aria-label={tr('استهلاك السياق التقديري', 'Estimated context usage')}/>
          <p className="wa-tool-note">{status.nudgeDecision === 'strong' ? tr('يوصى بالضغط حسب قواعد الذاكرة.', 'Compression recommended by the memory policy.') : status.nudgeDecision === 'soft' ? tr('يمكن ضغط السياق عند توفر رسائل مؤهلة.', 'Compression may be useful when messages are eligible.') : tr('لا توجد توصية بالضغط الآن.', 'No compression recommendation right now.')}</p>
        </div>
        <dl className="wa-context-metrics"><div><dt>{tr('التوفير التقديري', 'Est. savings')}</dt><dd>{format(Math.round(status.compressionRatio * 100))}%</dd></div><div><dt>{tr('الملخصات', 'Summaries')}</dt><dd>{format(status.activeFoldsCount)}</dd></div><div><dt>{tr('التوكنز الموفرة تقديريًا', 'Est. tokens saved')}</dt><dd>{format(status.tokensSaved)}</dd></div></dl>
        <section className="wa-tool-section"><h3>{tr('مستويات الذاكرة', 'Memory tiers')}</h3><ol className="wa-context-tiers">{tiers.map((tier, index) => <li key={tier.id}><span className="wa-tier-index">{index + 1}</span><div><strong>{tier.name}</strong><small>{tier.detail}</small></div><b>{format(tier.count)}</b></li>)}</ol></section>
        <p className="wa-context-preserved">{tr('يتم الاحتفاظ بالرسائل الأصلية. أحدث الرسائل تبقى دون ضغط.','Original messages are preserved. Recent messages remain uncompressed.')}</p>
      </TabsContent>
      <TabsContent value="search" className="wa-context-panel">
        <section className="wa-tool-section"><h3>{tr('البحث في الرسائل والملخصات', 'Search messages and summaries')}</h3>
        <form className="wa-tool-search" onSubmit={search}>
          <input aria-label={tr('كلمات البحث', 'Memory search query')} placeholder={tr('كلمات البحث', 'Search keywords')} maxLength={200} value={query} disabled={searching} onChange={e => { setQuery(e.target.value); setResults(null); setSearchError(false); }}/>
          <button type="submit" className="wa-tool-button" disabled={searching || !query.trim()}>{searching ? <LoaderCircle size={16} className="wa-context-spinner"/> : <Search size={16}/>}<span>{searching ? tr('جارٍ البحث…', 'Searching…') : tr('بحث', 'Search')}</span></button>
        </form>
        {searching && <output className="wa-tool-note">{tr('جارٍ البحث في الذاكرة…','Searching memory…')}</output>}
        {searchError && <p className="wa-tool-error" role="alert">{tr('تعذّر البحث في الذاكرة. حاول مرة أخرى.', 'Memory search failed. Try again.')}</p>}
        {results && <div className="wa-context-results" aria-live="polite">
          <p className="wa-tool-note">{format(results.folds.length)} {tr('ملخص','summaries')} · {format(results.messages.length)} {tr('رسالة','messages')}</p>
          {results.folds.map(f => <article key={f.id}><strong dir="auto">{f.topic}</strong><small>{tr('ملخص', 'Summary')} · {tr('المستوى', 'Tier')} {f.tier}</small><p dir="auto">{f.summary}</p></article>)}
          {results.messages.map(m => <article key={m.id}><strong>{m.isFromMe ? tr('أنت', 'You') : tr('العميل', 'Contact')}</strong><p dir="auto">{m.text || m.transcription || tr('لا يوجد نص متاح','No text available')}</p></article>)}
          {!results.folds.length && !results.messages.length && <p className="wa-tool-note">{tr('لا توجد نتائج مطابقة.', 'No matching results.')}</p>}
        </div>}
        {!results && !searching && !searchError && <p className="wa-context-preserved">{tr('أدخل كلمة أو عبارة للبحث في المحادثة السابقة.','Enter a word or phrase to search conversation history.')}</p>}
        </section>
      </TabsContent>
    </Tabs>
  </ToolDialog>;
}
