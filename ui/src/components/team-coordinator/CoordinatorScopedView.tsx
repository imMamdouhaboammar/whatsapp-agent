import { useCallback, useState } from 'react';
import { useLocale } from '../../locale-context';
import { CoordinatorOverview } from './CoordinatorOverview';
import { CoordinatorProjectPicker } from './CoordinatorProjectPicker';

export interface CoordinatorVerifiedScope {
  readonly workspaceId: string;
  /** Host-supplied lifecycle counter, not a credential. Change it when the verified session changes or is revoked. */
  readonly sessionEpoch: number;
}

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Unmounted, read-only composition. The authorized host must supply the current verification scope. */
export function CoordinatorScopedView({ verifiedScope }: { verifiedScope?: CoordinatorVerifiedScope | null }) {
  const { language, direction, tr } = useLocale();
  const valid = verifiedScope && typeof verifiedScope.workspaceId === 'string' && WORKSPACE_ID.test(verifiedScope.workspaceId)
    && Number.isSafeInteger(verifiedScope.sessionEpoch) && verifiedScope.sessionEpoch >= 0;

  return (
    <section lang={language} dir={direction} aria-label={tr('مساعد الفريق', 'Team Coordinator')}>
      {valid && verifiedScope
        ? <VerifiedView key={JSON.stringify([verifiedScope.workspaceId, verifiedScope.sessionEpoch])}
            workspaceId={verifiedScope.workspaceId} />
        : <output>{tr('يلزم التحقق من دخول المالك', 'Verified owner access required')}</output>}
    </section>
  );
}

function VerifiedView({ workspaceId }: { workspaceId: string }) {
  const { tr } = useLocale();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [lostAccess, setLostAccess] = useState(false);

  const choose = useCallback((currentProjectId: string | null) => {
    setProjectId(currentProjectId);
    if (currentProjectId !== null) setLostAccess(false);
  }, []);

  const invalidate = useCallback(() => {
    setProjectId(null);
    setLostAccess(true);
    setCatalogRevision(previous => previous + 1);
  }, []);

  return <>
    <CoordinatorProjectPicker key={catalogRevision} selectedProjectId={projectId} onSelectionChange={choose} />
    {projectId === null
      ? <output>{lostAccess
          ? tr('لم يعد المشروع متاحًا لك', 'Project access is no longer available')
          : tr('اختر مشروعًا لعرض بياناته', 'Choose a project to view its overview')}</output>
      : <CoordinatorOverview projectId={projectId} expectedWorkspaceId={workspaceId} onAccessLost={invalidate} />}
  </>;
}
