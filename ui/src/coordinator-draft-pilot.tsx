import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import appCss from './index.css?url';
import { LocaleProvider } from './i18n';
import { OwnerAccessGate } from './components/OwnerAccessGate';
import { CoordinatorDraftPilotPage } from './components/team-coordinator/CoordinatorDraftPilotPage';

const root = document.getElementById('root');
if (!root) throw new Error('Missing coordinator pilot root');
createRoot(root).render(
  <StrictMode>
    <link rel="stylesheet" href={appCss} precedence="app" />
    <LocaleProvider>
      <OwnerAccessGate currentPath="/coordinator-draft-pilot.html"><CoordinatorDraftPilotPage /></OwnerAccessGate>
    </LocaleProvider>
  </StrictMode>
);
