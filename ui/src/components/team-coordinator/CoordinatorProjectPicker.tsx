import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { teamCoordinatorReadApi, type TeamCoordinatorProjects } from '../../api/team-coordinator';
import { useLocale } from '../../locale-context';
import styles from './coordinator-project-picker.module.css';

type CatalogState = { after?: string } & (
  { phase: 'loading' | 'denied' | 'missing' | 'unavailable' }
  | { phase: 'ready'; page: TeamCoordinatorProjects }
);
interface PickerSelection {
  selectedProjectId: string | null;
  onSelectionChange: (projectId: string | null) => void;
}

function visibleSelection(state: CatalogState, projectId: string | null): string | null {
  return state.phase === 'ready' && state.page.projects.some(project => project.id === projectId) ? projectId : null;
}

/** Unmounted picker. Scope this component to the verified dashboard session when integrating. */
export function CoordinatorProjectPicker({ selectedProjectId, onSelectionChange }: PickerSelection) {
  const [state, setState] = useState<CatalogState>({ phase: 'loading' });
  const currentRequest = useRef<AbortController | null>(null);
  const invalidated = useRef<string | null>(null);

  const load = useCallback(async (after?: string) => {
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    try {
      const page = await teamCoordinatorReadApi.listProjects({ after, signal: controller.signal });
      if (!controller.signal.aborted) setState({ phase: 'ready', page, after });
    } catch (error: unknown) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
      const status = error instanceof ApiError ? error.status : undefined;
      const phase = status === 401 || status === 403 ? 'denied' : status === 404 ? 'missing' : 'unavailable';
      setState({ phase, after });
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) void load(); });
    return () => {
      mounted = false;
      currentRequest.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    if (selectedProjectId === null || visibleSelection(state, selectedProjectId) !== null) {
      invalidated.current = null;
    } else if (state.phase !== 'loading' && invalidated.current !== selectedProjectId) {
      invalidated.current = selectedProjectId;
      onSelectionChange(null);
    }
  }, [state, selectedProjectId, onSelectionChange]);

  function go(after?: string) {
    if (selectedProjectId !== null) {
      invalidated.current = selectedProjectId;
      onSelectionChange(null);
    }
    setState({ phase: 'loading', after });
    void load(after);
  }

  return <CoordinatorProjectPickerContent
    state={state}
    selectedProjectId={selectedProjectId}
    onSelectionChange={onSelectionChange}
    onPage={go}
    onRefresh={() => go(state.after)}
  />;
}

export function CoordinatorProjectPickerContent({ state, selectedProjectId, onSelectionChange, onPage, onRefresh }:
  PickerSelection & { state: CatalogState; onPage: (after?: string) => void; onRefresh: () => void }) {
  const { language, direction, tr } = useLocale();
  const id = useId();
  const visible = visibleSelection(state, selectedProjectId);
  const page = state.phase === 'ready' ? state.page : undefined;
  const busy = state.phase === 'loading';
  const notice = {
    loading: tr('جارٍ تحميل المشروعات', 'Loading projects'),
    denied: tr('يلزم دخول المالك', 'Owner access required'),
    missing: tr('صفحة المشروعات لم تعد متاحة', 'This project page is no longer available'),
    unavailable: tr('قائمة المشروعات غير متاحة الآن', 'Project catalog unavailable'),
    ready: page?.projects.length ? '' : tr('لا توجد مشروعات متاحة لك', 'No accessible projects'),
  }[state.phase];

  return (
    <section className={styles.picker} lang={language} dir={direction} aria-labelledby={id}>
      <h2 id={id}>{tr('المشروعات', 'Projects')}</h2>
      <output>{notice}</output>
      <div aria-busy={busy}>
        {page && page.projects.length > 0 && <>
          <label htmlFor={id + '-select'}>{tr('اختر مشروعًا', 'Choose a project')}</label>
          <select id={id + '-select'} value={visible ?? ''} onChange={event =>
            onSelectionChange(visibleSelection(state, event.currentTarget.value))}>
            <option value="">{tr('لم يُحدّد مشروع', 'No project selected')}</option>
            {page.projects.map(project =>
              <option key={project.id} value={project.id}>{project.name ?? `${tr('مشروع', 'Project')} ${project.id}`}</option>)}
          </select>
        </>}
        <div className={styles.actions}>
          <button type="button" disabled={busy} onClick={onRefresh}>{tr('تحديث', 'Refresh')}</button>
          {state.after !== undefined && <button type="button" disabled={busy} onClick={() => onPage()}>
            {tr('الصفحة الأولى', 'First page')}
          </button>}
          {page?.nextCursor && <button type="button" onClick={() => onPage(page.nextCursor ?? undefined)}>
            {tr('الصفحة التالية', 'Next page')}
          </button>}
        </div>
      </div>
    </section>
  );
}
