import {test,expect} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FakeSocketEvents} from '../fixtures/fake-socket-events';
import {WhatsAppSocketClient,type WhatsAppSocketPort,type TeamProviderMessage} from '../../src/transport/whatsapp-socket';

test('only current authenticated live direct provider events reach consent ingress; reserved commands never invoke the ordinary reply path',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tc-provider-'));
 const ev=new FakeSocketEvents(),received:TeamProviderMessage[]=[],ordinary:string[]=[];
 const account='12025550100@s.whatsapp.net',phone='12025550123@s.whatsapp.net',lid='123456789@lid';
 const socket:WhatsAppSocketPort={ev,user:{id:'12025550100:5@s.whatsapp.net'},authState:{creds:{registered:true}},
   end:async()=>{},sendMessage:async()=>{throw Error('Unexpected send')},sendPresenceUpdate:async()=>{},requestPairingCode:async()=>{throw Error('Unexpected pairing')},
   signalRepository:{lidMapping:{getPNForLID:async value=>value===lid?phone:null,getLIDForPN:async value=>value===phone?lid:null}}};
 const client=new WhatsAppSocketClient({sessionDir:dir,socketFactory:()=>socket,authStateFactory:async()=>({state:{creds:{registered:true}},saveCreds:async()=>{}}),versionProvider:async()=>({version:[2,3000,0]}),
  onTeamProviderMessage:event=>received.push(event),onMessage:message=>ordinary.push(message.text)});
 const emit=async(id:string,remoteJid:string,fromMe=false,type:'notify'|'append'='notify',alt?:string,stamp=Math.floor(Date.now()/1000))=>ev.emit('messages.upsert',{type,messages:[{key:{id,remoteJid,fromMe,remoteJidAlt:alt},messageTimestamp:stamp,message:{conversation:'TC-ID'}}]});
 try{
  await client.start();
  await emit('pre-open',phone);
  expect(received).toEqual([]);
  await ev.emit('connection.update',{connection:'open'});
  expect(client.getVerifiedReceivingAccount()).toBe(account);
  await emit('valid-phone',phone);
  await emit('valid-lid',lid,false,'notify',phone);
  await emit('wrong-mapping',lid,false,'notify','12025550124@s.whatsapp.net');
  await emit('self',phone,true);
  await emit('history',phone,false,'append');
  await emit('group','120363000000000000@g.us');
  await emit('stale',phone,false,'notify',undefined,Math.floor(Date.now()/1000)-1000);
  expect(received.map(x=>[x.messageId,x.accountJid,x.phoneJid,x.lidJid])).toEqual([
   ['valid-phone',account,phone,null],['valid-lid',account,phone,lid]]);
  expect(ordinary).toEqual([]);
  await client.disconnect(false);
  expect(client.getVerifiedReceivingAccount()).toBeUndefined();
  await emit('after-disconnect',phone);
  expect(received).toHaveLength(2);
 }finally{await client.disconnect(false);rmSync(dir,{recursive:true,force:true});}
});
