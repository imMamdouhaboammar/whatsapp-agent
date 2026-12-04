import { useLocale } from '../../locale-context';
import { OwnerSignOutButton } from '../OwnerAccessGate';
import { useOwnerAccess } from '../owner-access-context';
import { CoordinatorBrowserContext } from './CoordinatorBrowserContext';
import { CoordinatorDraftComposer } from './CoordinatorDraftComposer';

export function CoordinatorDraftPilotPage() {
  const { language, direction, setLanguage, tr } = useLocale();
  const access = useOwnerAccess();
  return (
    <main dir={direction} className="mx-auto flex max-w-3xl flex-col gap-5 px-5 py-6 text-[var(--wa-text)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--wa-border)] pb-4">
        <div>
          <h1 className="text-2xl font-semibold">{tr('تجربة إعداد خطة', 'Draft a plan')}</h1>
          <p className="mt-1 text-base">{tr('تجربة محلية ببيانات اختبار، من غير إرسال واتساب', 'Local demo with test data. Nothing is sent to WhatsApp.')}</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="min-h-11 rounded-md px-3 text-[var(--wa-green-dark)] focus-visible:outline-3 focus-visible:outline-[var(--wa-green-dark)]"
            onClick={() => setLanguage(language === 'ar' ? 'en' : 'ar')}>{language === 'ar' ? 'English' : 'العربية'}</button>
          {access.required && <OwnerSignOutButton onSignOut={access.signOut} pending={false} />}
        </div>
      </header>
      <CoordinatorBrowserContext ownerSessionRevision={access.required ? 0 : null}
        renderProject={({projectId,workspaceId}) => <CoordinatorDraftComposer projectId={projectId} workspaceId={workspaceId} />} />
    </main>
  );
}
