import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { isCoordinatorProjectName, teamCoordinatorHostApi, type CoordinatorHostStatus } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';

interface Props {
  contextReady: boolean;
  refreshKey: number;
  onProjectCreated: () => void;
}

export function CoordinatorHostPanel({ contextReady, refreshKey, onProjectCreated }: Props) {
  const { tr } = useLocale();
  const requestKey = String(refreshKey);
  const [statusState, setStatusState] = useState<{ key: string; status: CoordinatorHostStatus | null }>({ key: '', status: null });
  const status = statusState.key === requestKey ? statusState.status : null;
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<'created' | 'failed' | null>(null);
  const pending = useRef<AbortController | null>(null);
  const request = useRef<{ name: string; requestId: string } | null>(null);
  const inputId = useId();

  useEffect(() => {
    const controller = new AbortController();
    const run = async () => {
      try {
        const value = await teamCoordinatorHostApi.status({ signal: controller.signal });
        if (!controller.signal.aborted) setStatusState({ key: requestKey, status: value.state });
      } catch {
        if (!controller.signal.aborted) setStatusState({ key: requestKey, status: null });
      }
    };
    void run();
    return () => controller.abort();
  }, [requestKey]);
  useEffect(() => () => pending.current?.abort(), []);

  async function setup() {
    if (pending.current || status !== 'setup_required') return;
    const controller = new AbortController();
    pending.current = controller; setBusy(true); setNotice(null);
    try {
      const result = await teamCoordinatorHostApi.setup({ signal: controller.signal });
      if (!controller.signal.aborted) setStatusState({ key: requestKey, status: result.state });
    } catch {
      if (!controller.signal.aborted) setNotice('failed');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (pending.current || !contextReady || status !== 'ready' || !isCoordinatorProjectName(trimmed)) return;
    const controller = new AbortController();
    pending.current = controller; setBusy(true); setNotice(null);
    const input = request.current?.name === trimmed ? request.current : { name: trimmed, requestId: crypto.randomUUID() };
    request.current = input;
    try {
      await teamCoordinatorHostApi.createProject(input, { signal: controller.signal });
      if (controller.signal.aborted) return;
      request.current = null;
      setName(''); setNotice('created'); onProjectCreated();
    } catch {
      if (!controller.signal.aborted) setNotice('failed');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (status === null || (status === 'ready' && !contextReady)) return null;
  const labels = {
    authentication_required: tr('يلزم إعداد تسجيل دخول المالك قبل إنشاء المشروعات.', 'Owner sign-in must be configured before creating projects.'),
    setup_required: tr('أعد مساحة العمل الخاصة بك لإنشاء مشروعاتك وعرضها.', 'Set up your workspace to create and view your projects.'),
    restart_required: tr('تم حفظ إعداد مساحة العمل. أعد تشغيل التطبيق ثم سجّل الدخول لإكمال الإعداد.', 'Workspace setup saved. Restart the application, then sign in to finish setup.'),
    configuration_unavailable: tr('إعداد مساعد الفريق غير متاح. راجع إعدادات الاستضافة.', 'Team Coordinator configuration unavailable. Check the hosting configuration.'),
    storage_integrity_failure: tr('تعذر التحقق من سلامة بيانات مساحة العمل. يلزم فحص التخزين قبل المتابعة.', 'Workspace storage integrity check failed. Inspect storage before continuing.'),
    ready: tr('إنشاء مشروع جديد', 'Create a project'),
  };
  return (
    <section className="tc-state tc-host-panel" aria-label={tr('إعداد المشروعات', 'Project setup')}>
      {status === 'ready' ? (
        <form onSubmit={createProject} className="tc-form">
          <label htmlFor={inputId}>{tr('اسم المشروع', 'Project name')}
            <input id={inputId} value={name} onChange={event => setName(event.currentTarget.value)}
              maxLength={100} required disabled={busy} />
          </label>
          <button type="submit" disabled={busy || !isCoordinatorProjectName(name.trim())}>{labels.ready}</button>
        </form>
      ) : <>
        <output className="block">{labels[status]}</output>
        {status === 'setup_required' && <button type="button" disabled={busy} onClick={() => void setup()}>
          {tr('إعداد مساحة العمل', 'Set up workspace')}
        </button>}
      </>}
      {notice === 'created' && <output className="block">{tr('تم إنشاء المشروع.', 'Project created.')}</output>}
      {notice === 'failed' && <p role="alert">{tr('تعذر تأكيد العملية. حاول مرة أخرى.', 'Could not confirm the operation. Please retry.')}</p>}
    </section>
  );
}
