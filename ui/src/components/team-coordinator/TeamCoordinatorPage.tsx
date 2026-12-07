import { useEffect, useRef, useState } from 'react';
import { Activity, ClipboardCheck, ClipboardList, FileBarChart, Settings, Users } from 'lucide-react';
import { useLocale } from '../../locale-context';
import { ApiError } from '../../api/client';
import { teamCoordinatorReadApi, type TeamCoordinatorBrowserContext, type TeamCoordinatorDigest, type TeamCoordinatorTaskList, type TeamCoordinatorTaskCursor, type TeamCoordinatorTaskDetail, type TeamCoordinatorTimeline } from '../../api/team-coordinator';
import { CoordinatorDraftComposer } from './CoordinatorDraftComposer';
import { CoordinatorOverview } from './CoordinatorOverview';
import { CoordinatorHostPanel } from './CoordinatorHostPanel';
import { CoordinatorProjectPicker } from './CoordinatorProjectPicker';
import { EnrollmentRequests } from './EnrollmentRequests';
import { ProjectGrantAvailability } from './ProjectGrantAvailability';
import { ProjectAuthorityPanel } from './ProjectAuthorityPanel';
import { DigestView } from './DigestView';
import { TaskDetail } from './TaskDetail';
import { TaskTable, type TaskFilter } from './TaskTable';
import './team-coordinator.css';

export type CoordinatorSection = 'overview' | 'tasks' | 'team' | 'decisions' | 'reports' | 'settings';
export interface TeamCoordinatorPageProps { projectId?: string; workspaceId?: string; onClose?: () => void }
const SECTIONS = [
  { id: 'overview', ar: 'نظرة عامة', en: 'Overview', icon: Activity, descAr: 'حالة المتابعة والمشروعات', descEn: 'Monitor follow-ups and project status.' },
  { id: 'tasks', ar: 'المهام', en: 'Tasks', icon: ClipboardList, descAr: 'تابع المهام والمتابعات النشطة', descEn: 'Review active follow-ups and project tasks.' },
  { id: 'team', ar: 'الفريق', en: 'Team', icon: Users, descAr: 'إدارة دليل الفريق', descEn: 'Manage your executive team roster.' },
  { id: 'decisions', ar: 'القرارات', en: 'Decisions', icon: ClipboardCheck, descAr: 'راجع التعارضات والقرارات', descEn: 'Review conflicts and pending decisions.' },
  { id: 'reports', ar: 'التقارير', en: 'Reports', icon: FileBarChart, descAr: 'راجع المتابعات المكتملة والأدلة', descEn: 'Review completed follow-ups and evidence.' },
  { id: 'settings', ar: 'الإعدادات', en: 'Settings', icon: Settings, descAr: 'إدارة الصلاحيات وجدولة المتابعة', descEn: 'Configure executive access and follow-up scheduling.' },
] as const;

export function TeamCoordinatorPage({ projectId, workspaceId, onClose }: TeamCoordinatorPageProps) {
  const { language, direction, tr } = useLocale();
  const [section, setSection] = useState<CoordinatorSection>('overview');
  const [scope, setScope] = useState<TeamCoordinatorBrowserContext | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [phase, setPhase] = useState<'loading'|'ready'|'unavailable'|'denied'>('loading');
  const [revision, setRevision] = useState(0);
  const [catalogRevision, setCatalogRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPhase('loading'); setScope(null); setProject(null);
    void teamCoordinatorReadApi.getContext({signal:controller.signal}).then(value => {
      if (controller.signal.aborted) return;
      setScope(value);
      setPhase('ready');
      // Project selection must be explicitly confirmed by the authorized catalog.
    }).catch(error => { if (!controller.signal.aborted) setPhase(error instanceof ApiError && (error.status === 401 || error.status === 403) ? 'denied' : 'unavailable'); });
    return () => controller.abort();
  }, [revision, projectId, workspaceId]);
  const current = SECTIONS.find(item => item.id === section)!;
  return (
    <main lang={language} dir={direction} className="tc-page">
      <header className="tc-header">
        <div><h1>{tr('مساعد الفريق', 'Team Coordinator')}</h1><p>{tr('متابعة المهام والأدلة والموافقات بصلاحيات محددة', 'Permission-bound task coordination, evidence, and approvals')}</p></div>
        {onClose && <button type="button" onClick={onClose} className="tc-secondary">{tr('العودة للدردشات', 'Back to chats')}</button>}
      </header>
      <nav aria-label={tr('أقسام مساعد الفريق', 'Team Coordinator sections')} className="tc-nav">
        {SECTIONS.map(item => <button key={item.id} type="button" aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}><item.icon size={17} aria-hidden="true"/>{tr(item.ar,item.en)}</button>)}
      </nav>
      <div className="tc-content">
        <div className="tc-section-heading"><h2>{tr(current.ar,current.en)}</h2><p>{tr(current.descAr,current.descEn)}</p></div>
        <section className="tc-project-section" hidden={false}>
          <h3>{tr('تنسيق المشروعات', 'Project coordination')}</h3>
          <CoordinatorHostPanel contextReady={phase === 'ready'} refreshKey={revision} onProjectCreated={() => { setProject(null); setCatalogRevision(n => n + 1); }}/>
          {phase === 'loading' ? <p className="tc-state" role="status">{tr('جارٍ التحقق من الوصول للمشروعات…','Checking project access…')}</p> : (phase === 'unavailable' || phase === 'denied') ? (
            <div className="tc-state" role="status"><p>{phase === 'denied' ? tr('يلزم التحقق من دخول المالك.', 'Verified owner access required.') : tr('بيانات المشروعات غير متاحة الآن. لا يمكن عرض المهام أو الموافقات أو التقارير الخاصة بالمشروعات.', 'Project data is unavailable. Project tasks, approvals and reports cannot be displayed.')}</p><button type="button" onClick={() => setRevision(n => n+1)}>{tr('إعادة المحاولة','Retry access')}</button></div>
          ) : scope && <>
            <CoordinatorProjectPicker key={catalogRevision} selectedProjectId={project} onSelectionChange={setProject}/>
            {!project ? <p className="tc-state">{tr('اختر مشروعًا لعرض بياناته.', 'Choose a project to view its data.')}</p> : <ProjectContent key={project+':'+section} section={section} projectId={project} workspaceId={scope.workspaceId}/>}
          </>}
        </section>
      </div>
    </main>
  );
}

function ProjectContent({section,projectId,workspaceId}:{section:CoordinatorSection; projectId:string;workspaceId:string}) {
  const {tr}=useLocale();
  const [tasks,setTasks]=useState<TeamCoordinatorTaskList|null>(null);
  const [digest,setDigest]=useState<TeamCoordinatorDigest|null>(null);
  const [filter,setFilter]=useState<TaskFilter>('all');
  const [detail,setDetail]=useState<{detail:TeamCoordinatorTaskDetail;timeline:TeamCoordinatorTimeline}|null>(null);
  const [selected,setSelected]=useState<string|null>(null);
  const [error,setError]=useState(false);
  const [detailError,setDetailError]=useState(false);
  const [detailRevision,setDetailRevision]=useState(0);
  const [timelinePage,setTimelinePage]=useState(1);
  const [timelineLoading,setTimelineLoading]=useState(false);
  const [timelineFailed,setTimelineFailed]=useState(false);
  const timelineRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>timelineRequest.current?.abort(),[selected,projectId]);
  const loadTimeline=(after?:{revision:number})=>{
    if(!selected)return;
    timelineRequest.current?.abort();
    const controller=new AbortController();timelineRequest.current=controller;
    setTimelineLoading(true);setTimelineFailed(false);
    void teamCoordinatorReadApi.getTimeline(projectId,selected,{after,signal:controller.signal}).then(timeline=>{
      if(controller.signal.aborted)return;
      setDetail(previous=>previous&&previous.detail.taskId===selected?{...previous,timeline}:previous);
      setTimelinePage(n=>after?n+1:1);
    }).catch(()=>{if(!controller.signal.aborted)setTimelineFailed(true)}).finally(()=>{if(!controller.signal.aborted)setTimelineLoading(false)});
  };
  const [cursor,setCursor]=useState<TeamCoordinatorTaskCursor|undefined>();
  const [pageNumber,setPageNumber]=useState(1);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const c=new AbortController();
    setError(false);
    if(section==='tasks') void teamCoordinatorReadApi.listTasks(projectId,{signal:c.signal,after:cursor}).then(v=>{if(!c.signal.aborted)setTasks(v)}).catch(()=>{if(!c.signal.aborted)setError(true)});
    if(section==='reports') void teamCoordinatorReadApi.digest(projectId,{signal:c.signal,after:cursor}).then(v=>{if(!c.signal.aborted){if(v.workspaceId!==workspaceId)setError(true);else setDigest(v)}}).catch(()=>{if(!c.signal.aborted)setError(true)});
    return ()=>c.abort();
  },[section,projectId,workspaceId,revision,cursor]);
  useEffect(()=>{
    if(!selected)return;
    const c=new AbortController();setDetail(null);setDetailError(false);setTimelinePage(1);setTimelineLoading(false);setTimelineFailed(false);
    void Promise.all([teamCoordinatorReadApi.getTask(projectId,selected,{signal:c.signal}),teamCoordinatorReadApi.getTimeline(projectId,selected,{signal:c.signal})]).then(([detail,timeline])=>{if(!c.signal.aborted)setDetail({detail,timeline})}).catch(()=>{if(!c.signal.aborted)setDetailError(true)});
    return ()=>c.abort();
  },[projectId,selected,detailRevision]);
  if(section==='overview')return <><CoordinatorOverview projectId={projectId} expectedWorkspaceId={workspaceId}/><CoordinatorDraftComposer projectId={projectId} workspaceId={workspaceId}/></>;
  if(section==='decisions')return <ProjectAuthorityPanel projectId={projectId} kind='approvals'/>;
  if(section==='team')return <><ProjectAuthorityPanel projectId={projectId} kind='members'/><EnrollmentRequests projectId={projectId}/><ProjectGrantAvailability key={projectId} projectId={projectId}/></>;
  if(section==='settings')return <p className="tc-state">{tr('إدارة صلاحيات المشروع متاحة في تبويب الفريق. إعدادات التنفيذ الفعلي غير متاحة.','Manage project grants in the Team tab. Live execution settings are unavailable.')}</p>;
  if(error)return <div className="tc-state" role="alert">{tr('تعذر تحميل بيانات المشروع.','Could not load project data.')} <button type="button" onClick={()=>setRevision(n=>n+1)}>{tr('إعادة المحاولة','Retry')}</button></div>;
  const movePage=(after?:TeamCoordinatorTaskCursor)=>{
    setTasks(null);setDigest(null);setSelected(null);setDetail(null);setDetailError(false);
    setPageNumber(previous=>after?previous+1:1);setCursor(after);setRevision(n=>n+1);
  };
  const pagination=(next:TeamCoordinatorTaskCursor|null,kind:'tasks'|'reports')=><div className="tc-pagination">
    <span>{tr('صفحة','Page')} {pageNumber}</span>
    {pageNumber>1&&<button className="tc-secondary" type="button" onClick={()=>movePage()}>{kind==='tasks'?tr('أول صفحة مهام','First task page'):tr('أول صفحة تقارير','First report page')}</button>}
    {next&&<button className="tc-secondary" type="button" onClick={()=>movePage(next)}>{kind==='tasks'?tr('صفحة المهام التالية','Next task page'):tr('صفحة التقارير التالية','Next report page')}</button>}
  </div>;
  if(section==='reports')return digest?<><DigestView digest={digest}/>{pagination(digest.nextCursor,'reports')}</>:<p role="status" className="tc-state">{tr('جارٍ التحميل…','Loading report…')}</p>;
  return tasks?<><TaskTable tasks={tasks.tasks} filter={filter} onFilterChange={setFilter} onSelectTask={id=>{setSelected(id);setDetail(null);setDetailRevision(n=>n+1)}}/>{pagination(tasks.nextCursor,'tasks')}{selected&&!detail&&<div className="tc-state" role={detailError?'alert':'status'}>{detailError?tr('تعذر تحميل التفاصيل.','Task details unavailable.'):tr('جارٍ تحميل التفاصيل…','Loading task details…')}{detailError&&<button type="button" onClick={()=>setDetailRevision(n=>n+1)}>{tr('إعادة المحاولة','Retry details')}</button>}<button type="button" onClick={()=>{setSelected(null);setDetail(null)}}>{tr('إغلاق','Close')}</button></div>}{detail&&<TaskDetail detail={detail.detail} timeline={detail.timeline} onTimelinePage={loadTimeline} timelineLoading={timelineLoading} timelineFailed={timelineFailed} timelinePage={timelinePage} onClose={()=>{setSelected(null);setDetail(null)}}/>}</>:<p className="tc-state" role="status">{tr('جارٍ التحميل…','Loading tasks…')}</p>;
}
