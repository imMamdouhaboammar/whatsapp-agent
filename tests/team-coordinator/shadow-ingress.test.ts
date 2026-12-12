import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFableWhatsAppAgent } from '../../src/index';
import { InboundJobLedger } from '../../src/domain/inbound-job-ledger';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';

const brandId = 'shadow-fixture';
const config = { graphVersion: 'v23.0', phoneNumberId: '12345678901', businessAccountId: '98765432101',
  accessToken: 'test-only', appSecret: 'synthetic-hmac-fixture', webhookVerifyToken: 'test-only' };
const id = () => crypto.randomUUID();
const scope = { workspaceId: id(), projectId: id(), objectiveId: id() };
const authority = { workspaceId: scope.workspaceId, ownerId: id(), coordinatorId: id(),
  brandId, transportAccountId: id() };
const mapping = { providerPhoneNumberId: config.phoneNumberId, ...authority };
const teamPhone = '15550100123';
const customerPhone = '15550100124';
const teamJid = teamPhone + '@s.whatsapp.net';

function signedRequest(messageId: string, phone: string, context?: unknown) {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: config.businessAccountId,
    changes: [{ field: 'messages', value: { messaging_product: 'whatsapp',
      metadata: { phone_number_id: config.phoneNumberId },
      messages: [{ id: messageId, from: phone, timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text', text: { body: 'Synthetic shadow message' }, ...(context === undefined ? {} : { context }) }],
    } }],
  }] });
  return { method: 'POST', body, headers: { 'content-type': 'application/json',
    'x-hub-signature-256': 'sha256=' + createHmac('sha256', config.appSecret).update(body).digest('hex') } };
}

function seed(dataDir: string) {
  const db = new Database(join(dataDir, 'fable_whatsapp.db'));
  db.exec('PRAGMA foreign_keys = ON');
  const directory = new ContactIdentityDirectory({ dbPath: join(dataDir, 'contact-identity.sqlite'), verifyEvidence: () => true });
  try {
    const policy = new TeamPolicyStore(db, authority, directory);
    const tasks = new TeamCoordinatorRepository(db);
    const owner = { workspaceId: scope.workspaceId, actorId: authority.ownerId, role: 'owner' as const };
    const alias = '20260702@lid';
    for (const jid of [teamJid, alias]) directory.observeAlias({ brandId, jid });
    directory.verifyAliasRelationship({ brandId, primaryJid: teamJid, relatedJid: alias, source: 'owner_verified', evidenceRef: id() });
    tasks.createProject(scope.workspaceId, scope.projectId);
    tasks.createObjective(scope);
    const memberId = id();
    policy.recordEnrollment(owner, { ...scope, memberId, jid: teamJid, intent: 'grant', consentSource: id(), expectedRevision: 0 }, Date.now() - 2000);
    const taskId = id();
    const criterionId = id();
    const meta = () => ({ mutationId: id(), actorId: owner.actorId, occurredAt: Date.now(), outboxId: id() });
    tasks.commitTask({ kind: 'create', task: { ...scope, id: taskId, assigneeId: memberId, title: 'Synthetic shadow task',
      dueAt: null, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterionId] },
    criteria: [{ ...scope, id: criterionId, taskId, reviewerId: owner.actorId, verification: 'reviewer_evidence' }], ...meta() });
    tasks.commitTask({ ...scope, kind: 'transition', taskId, command: { kind: 'assign', expectedRevision: 0 }, ...meta() });
  } finally { directory.close(); db.close(); }
}

async function close(agent: Awaited<ReturnType<typeof createFableWhatsAppAgent>>) {
  agent.burstAccumulator.destroy();
  await agent.shutdown();
  agent.unregisterLifecycle();
  agent.capabilities.close();
}

test('signed shadow ingress does not enter the customer inbox, fusion, or second claim', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wa-shadow-ingress-'));
  let vendorCalls = 0;
  const fetch = (() => { vendorCalls++; throw new Error('Network is prohibited in the synthetic fixture'); }) as typeof globalThis.fetch;
  const options = { dataDir, autoConnect: false, transport: 'meta-cloud' as const, runtimeProfile: 'CORE_MINIMAL',
    capabilityAutopilotBrandId: brandId, metaCloud: { config, fetch },
    teamCoordinatorShadow: { syntheticTestOnly: true as const, mapping } };
  const agent = await createFableWhatsAppAgent(options);
  try {
    seed(dataDir);
    const msgId = 'wamid.shadow-fixture-member';
    const jobId = InboundJobLedger.jobIdFor(teamJid, msgId);
    const original = signedRequest(msgId, teamPhone);
    expect((await agent.app.request('/webhooks/meta', original)).status).toBe(200);
    expect(agent.memoryStore.getMessage(teamJid, msgId)).toBeUndefined();
    expect(agent.burstAccumulator.hasPending(teamJid)).toBe(false);
    expect(agent.memoryStore.getInboundJobLedger().getJob(jobId)?.state).toBe('completed');
    expect((await agent.app.request('/webhooks/meta', original)).status).toBe(200);
    expect(agent.memoryStore.getInboundJobLedger().getJob(jobId)?.attemptCount).toBe(1);
    const quotedId = 'wamid.shadow-fixture-quoted';
    const malformedId = 'wamid.shadow-fixture-malformed-context';
    expect((await agent.app.request('/webhooks/meta', signedRequest(quotedId, teamPhone, { id: 'wamid.synthetic-trigger' }))).status).toBe(200);
    expect((await agent.app.request('/webhooks/meta', signedRequest(malformedId, teamPhone, { id: false }))).status).toBe(200);
    const db = new Database(join(dataDir, 'fable_whatsapp.db'), { readonly: true });
    try {
      const receipt = (providerId: string) => db.query<{ kind: string }, [string]>(
        "SELECT json_extract(result_json, '$.kind') AS kind FROM tc_inbound_route_receipts WHERE provider_id = ?",
      ).get(providerId)?.kind;
      expect(receipt(msgId)).toBe('team');
      expect(receipt(quotedId)).toBe('unresolved');
      expect(receipt(malformedId)).toBe('unresolved');
    } finally { db.close(); }


    const customerId = 'wamid.shadow-fixture-customer';
    const customerJid = customerPhone + '@s.whatsapp.net';
    expect((await agent.app.request('/webhooks/meta', signedRequest(customerId, customerPhone))).status).toBe(200);
    expect(agent.memoryStore.getMessage(customerJid, customerId)?.id).toBe(customerId);
    expect(agent.burstAccumulator.hasPending(customerJid)).toBe(true);
    expect(vendorCalls).toBe(0);
  } finally {
    await close(agent);
    rmSync(dataDir, { recursive: true, force: true });
  }
});


test('a prior shadow job cannot fall through on authenticated replay after ordinary restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wa-shadow-restart-'));
  const fetch = (() => { throw new Error('Network is prohibited in the synthetic fixture'); }) as typeof globalThis.fetch;
  const baseline = { dataDir, autoConnect: false, transport: 'meta-cloud' as const, runtimeProfile: 'CORE_MINIMAL',
    capabilityAutopilotBrandId: brandId, metaCloud: { config, fetch } };
  const msgId = 'wamid.durable-shadow-replay';
  const pendingId = 'wamid.durable-shadow-pending';
  const pendingJobId = InboundJobLedger.jobIdFor(teamJid, pendingId);
  try {
    const shadow = await createFableWhatsAppAgent({ ...baseline, teamCoordinatorShadow: { syntheticTestOnly: true, mapping } });
    try {
      seed(dataDir);
      expect((await shadow.app.request('/webhooks/meta', signedRequest(msgId, teamPhone))).status).toBe(200);
      expect(shadow.memoryStore.getMessage(teamJid, msgId)).toBeUndefined();
    } finally { await close(shadow); }
    const db = new Database(join(dataDir, 'fable_whatsapp.db'));
    try {
      const ledger = new InboundJobLedger(db);
      db.transaction(() => {
        ledger.createJobInTransaction({ id: pendingId, nativeMessageId: pendingId,
          chatId: teamJid, sender: teamJid, text: 'Synthetic pending message', timestamp: Date.now(),
          type: 'text', isFromMe: false }, Date.now(), {
          provider: 'meta-cloud', providerMessageId: pendingId, transportAccountId: config.phoneNumberId, brandId,
          shadow: { workspaceId: scope.workspaceId, transportAccountId: authority.transportAccountId, replyContext: 'standalone' },
        });
      }).immediate();
    } finally { db.close(); }
    const ordinary = await createFableWhatsAppAgent(baseline);
    try {
      expect((await ordinary.app.request('/webhooks/meta', signedRequest(msgId, teamPhone))).status).toBe(200);
      expect(ordinary.memoryStore.getMessage(teamJid, msgId)).toBeUndefined();
      expect(ordinary.memoryStore.getInboundJobLedger().getJob(pendingJobId)?.state).toBe('pending');
      expect((await ordinary.app.request('/webhooks/meta', signedRequest(pendingId, teamPhone))).status).toBe(200);
      expect(ordinary.memoryStore.getMessage(teamJid, pendingId)).toBeUndefined();
      expect(ordinary.burstAccumulator.hasPending(teamJid)).toBe(false);
    } finally { await close(ordinary); }
    const resumed = await createFableWhatsAppAgent({ ...baseline, teamCoordinatorShadow: { syntheticTestOnly: true, mapping } });
    try {
      const job = resumed.memoryStore.getInboundJobLedger().getJob(pendingJobId);
      expect(job?.state).toBe('completed');
      expect(job?.attemptCount).toBe(1);
      expect(resumed.memoryStore.getMessage(teamJid, pendingId)).toBeUndefined();
      expect(resumed.burstAccumulator.hasPending(teamJid)).toBe(false);
    } finally { await close(resumed); }
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
}, 15_000);
