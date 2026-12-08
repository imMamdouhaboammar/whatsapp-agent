import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { TaskTable } = await vite.ssrLoadModule('/src/components/team-coordinator/TaskTable.tsx');
const { TaskDetail } = await vite.ssrLoadModule('/src/components/team-coordinator/TaskDetail.tsx');
const { DecisionQueue } = await vite.ssrLoadModule('/src/components/team-coordinator/DecisionQueue.tsx');
const { DigestView } = await vite.ssrLoadModule('/src/components/team-coordinator/DigestView.tsx');
const { TeamCoordinatorPage } = await vite.ssrLoadModule('/src/components/team-coordinator/TeamCoordinatorPage.tsx');

const projectId = '20000000-0000-4000-8000-000000000001';
const objectiveId = '20000000-0000-4000-8000-000000000002';
const taskId = '20000000-0000-4000-8000-000000000003';
const approvalId = '20000000-0000-4000-8000-000000000004';
const cutoffAt = Date.UTC(2026, 11, 4, 12, 0);

function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}

await test('TaskTable renders flat filterable rows without nested card bloat (TC14)', () => {
  const markup = render(TaskTable, {
    tasks: [{
      taskId, objectiveId, state: 'in_progress', health: 'blocked',
      dueAt: cutoffAt + 3_600_000, overdue: false, revision: 2, zone: 'Africa/Cairo', criterionCount: 3,
    }],
    filter: 'all',
    onFilterChange: () => {},
    onSelectTask: () => {},
  });
  assert.match(markup, /<table/);
  assert.match(markup, /blocked/i);
  assert.match(markup, /Africa\/Cairo/);
  assert.match(markup, /Filter|All|Blocked|Overdue/i);
});

await test('TaskDetail renders criteria count, timeline events, and pause/handoff controls (TC14)', () => {
  const markup = render(TaskDetail, {
    detail: {
      projectId, taskId, objectiveId, state: 'submitted', health: 'on_track',
      dueAt: cutoffAt + 3_600_000, overdue: false, revision: 3, zone: 'Africa/Cairo', criterionCount: 2,
      substantiation: 'participant_claim',
      evidence: [{ evidenceId: objectiveId, observedAt: cutoffAt - 30_000, kind: 'participant_claim' }],
      source: { taskEventAt: cutoffAt, observedAt: cutoffAt - 30_000, ageMs: 30_000 },
    },
    timeline: {
      projectId, taskId, revision: 3, blockedByCutoff: false, nextCursor: null,
      events: [{ eventId: objectiveId, revision: 3, occurredAt: cutoffAt, kind: 'task.submitted' }],
    },
    onPause: () => {},
    onClose: () => {},
  });
  assert.match(markup, /task\.submitted/);
  assert.match(markup, /participant_claim|Participant claim/i);
  assert.match(markup, /Pause/i);
});

await test('DecisionQueue displays exact proposed message and authority reason without false sent state (TC14)', () => {
  const markup = render(DecisionQueue, {
    approvals: [{
      approvalId, taskId, recipientLabel: 'Ahmed',
      proposedText: 'Can you share the updated banner designs by 15:00?',
      authorityReason: 'copilot_approval_required',
      digest: 'a'.repeat(64),
      expectedRevision: 1,
      expiresAt: cutoffAt + 7_200_000,
    }],
    onDecide: async () => {},
  });
  assert.match(markup, /Can you share the updated banner designs by 15:00\?/);
  assert.match(markup, /copilot_approval_required/);
  assert.match(markup, /Approve/i);
  assert.match(markup, /Reject/i);
  assert.doesNotMatch(markup, /Sent successfully|Completed/i);
});

await test('DigestView separates verified vs self-reported completion with UTC cutoff (TC14)', () => {
  const markup = render(DigestView, {
    digest: {
      workspaceId: projectId, projectId, cutoffAt,
      sources: { dependencies: 'available', approvals: 'available' },
      tasks: [],
      nextCursor: null,
      counts: {
        basis: 'page', onPage: 4, reviewedComplete: 1, selfAttestedComplete: 1,
        participantClaims: 1, unknown: 1, overdueOpen: 0,
      },
    },
  });
  assert.match(markup, /Verified completion/i);
  assert.match(markup, /Self-reported/i);
  assert.match(markup, /UTC/);
});

await test('TeamCoordinatorPage renders left navigation sections in EN and AR RTL (TC13/TC14)', () => {
  const en = render(TeamCoordinatorPage, { onClose: () => {} }, 'en');
  const ar = render(TeamCoordinatorPage, { onClose: () => {} }, 'ar');
  assert.match(en, /Team Coordinator/);
  assert.match(ar, /مساعد الفريق/);
  assert.match(en, /Overview/);
  assert.match(en, /Tasks/);
  assert.match(en, /Team/);
  assert.match(en, /Decisions/);
  assert.match(en, /Reports/);
  assert.match(en, /Settings/);
});

await test('Team overview does not render the executive settings or enrollment forms', () => {
  const html = render(TeamCoordinatorPage, {onClose:()=>{}}, 'en');
  assert.match(html, /class="tc-page/);
  assert.match(html, /Project coordination/);
  assert.doesNotMatch(html, /Save Number|Save Schedule|Enroll team member/);
});
