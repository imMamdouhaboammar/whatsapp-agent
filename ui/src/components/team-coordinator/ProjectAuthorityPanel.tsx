import {useEffect,useState,useRef} from 'react';
import {teamCoordinatorReadApi,teamApprovalApi,type TeamApprovalPage,type TeamMemberPage} from '../../api/team-coordinator';
import {useLocale} from '../../locale-context';
import {DecisionQueue,type PendingApprovalItem} from './DecisionQueue';

/** Read the exact project-scoped authority from the host. No inferred consent or send eligibility. */
export function ProjectAuthorityPanel({projectId,kind}:{projectId:string;kind:'approvals'|'members'}){
 const {tr}=useLocale();
 const [cursor,setCursor]=useState<string|undefined>();
 const [revision,setRevision]=useState(0);
 const requestKey=`${projectId}:${kind}:${cursor??''}:${revision}`;
 const [state,setState]=useState<{key:string;data:TeamApprovalPage|TeamMemberPage|null;failed:boolean}>({key:'',data:null,failed:false});
 const current=state.key===requestKey?state:null;
 const data=current?.data??null;
 const failed=current?.failed??false;
 const [notice,setNotice]=useState(false);
 const mutation=useRef<AbortController|null>(null);
 const [saving,setSaving]=useState(false);
 useEffect(()=>()=>mutation.current?.abort(),[]);
 useEffect(()=>{
  const controller=new AbortController();
  const run=async()=>{
   try{
    const value=kind==='approvals'?await teamCoordinatorReadApi.listApprovals(projectId,{after:cursor,signal:controller.signal}):await teamCoordinatorReadApi.listMembers(projectId,{after:cursor,signal:controller.signal});
    if(!controller.signal.aborted)setState({key:requestKey,data:value,failed:false});
   }catch{
    if(!controller.signal.aborted)setState({key:requestKey,data:null,failed:true});
   }
  };
  void run();
  return ()=>controller.abort();
 },[projectId,kind,cursor,requestKey]);
 const refresh=()=>{setNotice(false);setRevision(n=>n+1)};
 const page=(after?:string)=>{setCursor(after);refresh()};
 const decide=async(input:Parameters<React.ComponentProps<typeof DecisionQueue>['onDecide']>[0])=>{
  if(mutation.current)return;
  const c=new AbortController();mutation.current=c;setSaving(true);
  try{
   await teamApprovalApi.decide(projectId,{...input,mutationId:crypto.randomUUID()},{signal:c.signal});
   if(!c.signal.aborted){setNotice(true);setRevision(n=>n+1)}
  }finally{if(mutation.current===c){mutation.current=null;if(!c.signal.aborted)setSaving(false)}}
 };
 return <section className="tc-section flex flex-col gap-3">
  <div className="tc-executive-toolbar"><h3>{kind==='approvals'?tr('مراجعة موافقات المشروع','Project approvals'):tr('صلاحيات أعضاء المشروع','Project member access')}</h3><button type="button" className="tc-secondary" disabled={saving||(!data&&!failed)} onClick={refresh}>{tr('تحديث','Refresh')}</button></div>
  {notice&&<output className="block">{tr('تم تسجيل القرار. لم يتم تأكيد إرسال أي رسالة.','Decision recorded. No message delivery confirmed.')}</output>}
  {failed?<p className="tc-state" role="alert">{tr('الخدمة غير متاحة أو لا تملك صلاحية الوصول.','Service unavailable or access denied.')}</p>:!data?<output className="tc-state block">{tr('جارٍ التحميل…','Loading…')}</output>:'items' in data?
   <><p className="text-sm text-[var(--text-muted)]">{tr('الاعتماد يسجل القرار فقط، ولا يؤكد التسليم.','Approval records a decision, not message delivery.')}</p><DecisionQueue approvals={data.items.map((x):PendingApprovalItem=>({approvalId:x.id,taskId:x.taskId,recipientLabel:x.recipientMemberId,proposedText:x.text,authorityReason:tr('مقترح بانتظار مراجعتك','Pending owner review'),digest:x.digest,expectedRevision:x.revision,expiresAt:x.expiresAt}))} onDecide={decide}/>{data.items.length===0&&data.nextCursor&&<p>{tr('قد توجد طلبات قابلة للمراجعة في الصفحة التالية.','More candidates may be available on the next page.')}</p>}</>:
   <><p className="text-sm text-[var(--text-muted)]">{tr('بيانات التسجيل فقط، وليست إثباتًا لصلاحية الإرسال.','Enrollment metadata only; not proof of delivery eligibility.')}</p>
   {data.members.length===0?<p className="tc-state">{tr('لا توجد سجلات تسجيل في هذه الصفحة.','No enrollment records on this page.')}</p>:<ul className="tc-roster-list">{data.members.map(m=><li className="tc-roster-row" key={m.memberId}><bdi>{m.memberId}</bdi><span>{m.revoked?tr('ملغى','Revoked'):tr('تسجيل نشط','Active enrollment')}</span><span>rev {m.revision}</span></li>)}</ul>}</>}
  <div className="tc-pagination">{cursor&&<button type="button" className="tc-secondary" disabled={saving||(!data&&!failed)} onClick={()=>page()}>{tr('الصفحة الأولى','First page')}</button>}{data?.nextCursor&&<button type="button" className="tc-secondary" disabled={saving} onClick={()=>page(data.nextCursor??undefined)}>{tr('الصفحة التالية','Next page')}</button>}</div>
 </section>
}
