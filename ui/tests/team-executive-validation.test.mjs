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
