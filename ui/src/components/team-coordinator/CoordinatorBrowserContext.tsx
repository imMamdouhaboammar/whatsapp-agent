import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { teamCoordinatorReadApi, type TeamCoordinatorBrowserContext } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';
import { CoordinatorScopedView, type CoordinatorProjectView } from './CoordinatorScopedView';

type ContextState = { phase: 'checking' | 'denied' | 'unavailable' }
  | { phase: 'ready'; scope: TeamCoordinatorBrowserContext };

interface BrowserContextProps {
  /** Host lifecycle counter, not a credential. Use null without a trusted host lifecycle; change it on session replacement. */
  ownerSessionRevision: number | null;
  renderProject?: CoordinatorProjectView;
}

/** Unmounted browser-only coordinator gate. The backend cookie check, not the host counter, supplies scope. */
export function CoordinatorBrowserContext({ ownerSessionRevision, renderProject }: BrowserContextProps) {
  const { language, direction, tr } = useLocale();
  const canCheck = typeof ownerSessionRevision === 'number'
    && Number.isSafeInteger(ownerSessionRevision) && ownerSessionRevision >= 0;
  return (
    <section lang={language} dir={direction} aria-label={tr('وصول المالك لمساعد الفريق', 'Team Coordinator owner access')}>
      {canCheck ? <BrowserContextCheck key={ownerSessionRevision} renderProject={renderProject} />
        : <output>{tr('يلزم التحقق من دخول المالك', 'Verified owner access required')}</output>}
    </section>
  );
}

function BrowserContextCheck({renderProject}: {renderProject?: CoordinatorProjectView}) {
  const { tr } = useLocale();
  const [state, setState] = useState<ContextState>({ phase: 'checking' });
  const activeRequest = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    try {
      const scope = await teamCoordinatorReadApi.getContext({ signal: controller.signal });
      if (!controller.signal.aborted) setState({ phase: 'ready', scope });
    } catch (error: unknown) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
      const status = error instanceof ApiError ? error.status : undefined;
      setState({ phase: status === 401 || status === 403 ? 'denied' : 'unavailable' });
    }
  }, []);

  useEffect(() => {
    const lifecycle = new AbortController();
    queueMicrotask(() => { if (!lifecycle.signal.aborted) void load(); });
    return () => {
      lifecycle.abort();
      activeRequest.current?.abort();
    };
  }, [load]);

  function recheck() {
    setState({ phase: 'checking' });
    void load();
  }

  const notice = {
    checking: tr('جارٍ التحقق من دخول المالك', 'Checking owner access'),
    denied: tr('يلزم دخول المالك', 'Owner access required'),
    unavailable: tr('مساعد الفريق غير متاح الآن', 'Team Coordinator unavailable'),
    ready: '',
  }[state.phase];
  return <>
    <output>{notice}</output>
    <button
      className="min-h-11 rounded-lg border border-[var(--wa-green-dark)] px-4 text-[var(--wa-green-dark)] focus-visible:outline-3 focus-visible:outline-[var(--wa-green-dark)]"
      type="button" onClick={recheck} disabled={state.phase === 'checking'}>
      {tr('تحقّق من الوصول مجددًا', 'Recheck access')}
    </button>
    {state.phase === 'ready' && <CoordinatorScopedView verifiedScope={state.scope} renderProject={renderProject} />}
  </>;
}
