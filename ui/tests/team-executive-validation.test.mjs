import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
const vite=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,server:{middlewareMode:true},appType:'custom'});
after(()=>vite.close());
const panel=await vite.ssrLoadModule('/src/components/team-coordinator/executive-validation.ts');
void test('executive schedule validation rejects malformed entries without silently dropping them',()=>{
 assert.deepEqual(panel.parseSchedule('5, 60','09:00, 18:30',21,9),{nudgeIntervalsMinutes:[5,60],digestTimes:['09:00','18:30'],quietStartHour:21,quietEndHour:9});
 for(const cadence of ['','5, garbage','4','5.5','10081','5,,60'])assert.equal(panel.parseSchedule(cadence,'09:00',21,9),null);
 for(const digest of ['','24:00','09:60','09:00, bad'])assert.equal(panel.parseSchedule('60',digest,21,9),null);
 assert.equal(panel.parseSchedule('60','09:00',24,9),null);
});
void test('phone validation accepts formatted international numbers but rejects mixed text',()=>{
 assert.equal(panel.validExecutivePhone('+1 (202) 555-0100'),true);
 for(const value of ['', 'abc12025550100','123','120255501000000000'])assert.equal(panel.validExecutivePhone(value),false);
});
void test('time zone validation accepts IANA zones or empty, and rejects unknown zones (WA-AUDIT-05)',()=>{
 for(const zone of ['','Africa/Cairo','Asia/Riyadh',' UTC '])assert.equal(panel.validTimeZone(zone),true);
 for(const zone of ['Cairo','Mars/Base','not a zone'])assert.equal(panel.validTimeZone(zone),false);
});
void test('message template validation allows only each template variables (#268)',()=>{
 assert.equal(panel.validTemplateText('nudge1',''),true);
 assert.equal(panel.validTemplateText('nudge1','Hi {name}, any news on "{task}"?'),true);
 assert.equal(panel.validTemplateText('escalation','{label} silent after {count} reminders on {task}'),true);
 assert.equal(panel.validTemplateText('nudge1','{label} is late'),false);
 assert.equal(panel.validTemplateText('nudge2','Hi {nmae}'),false);
 assert.equal(panel.validTemplateText('nudge3','x'.repeat(501)),false);
 assert.equal(panel.isMessageLocale('ar-SA'),true);
 assert.equal(panel.isMessageLocale('fr'),false);
});
void test('notify policy validation matches the server choices (#306)',()=>{
 assert.deepEqual([...panel.NOTIFY_POLICIES],['important','all','digest_only']);
 for(const policy of ['important','all','digest_only'])assert.equal(panel.isNotifyPolicy(policy),true);
 for(const policy of ['','sometimes',null,undefined])assert.equal(panel.isNotifyPolicy(policy),false);
});
