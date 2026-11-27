/* =========================================================
   交付部门项目管理系统 · 单文件 H5 MVP
   同源鉴权数据服务，保存后独立回读核对
   ========================================================= */
const TODAY = new Date(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})+'T00:00:00');
const uid = () => Math.random().toString(36).slice(2,10);
const fmt = d => { if(!d) return '—'; if(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d))return d; const x=new Date(d); if(isNaN(x))return d; return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; };
const daysBetween = (a,b) => Math.round((new Date(b)-new Date(a))/86400000);
const addDays = (d,n) => { const x=new Date(d); x.setDate(x.getDate()+n); return x; };
const todayStr = () => fmt(TODAY);
const esc = s => String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const PROJECT_STATUS = ['立项','需求方案','执行交付','验收','已结项','运维中','暂停'];
const MILESTONE_STATUS = ['未开始','进行中','已完成','延期'];
const RISK_CAT = ['进度','资源','技术','客户','商务'];
const RISK_LV = ['高','中','低'];
const RISK_STATUS = ['开放','已缓解','已关闭'];
const WORK_TYPE = ['需求','开发','交付实施','客户沟通','项目管理','其他'];
const COMM_CHANNEL = ['现场','电话','视频','微信/钉钉'];
const COMM_SOURCE = ['闪记','A1','手工'];
const MOOD = ['积极','中性','消极'];
// All categorical data series share the CSS theme palette; semantic states use separate tokens.
const CHART_PALETTE = ['var(--chart-1)','var(--chart-2)','var(--chart-3)','var(--chart-4)','var(--chart-5)'];
const PM_COLORS = CHART_PALETTE;
const DEFAULT_WEIGHTS = {progress:30,cost:20,risk:20,customer:15,business:15};
const DIM_NAME = {progress:'进度',cost:'人天',risk:'风险',customer:'客户',business:'商务'};
let dashFrom=fmt(addDays(TODAY,-30));
let dashTo=todayStr();
let dashboardFilters={from:'',to:'',projectId:'all'};
let dashboardFilterManager='all';
const validFilterDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
function dashboardScopeActive(){return activeTab==='dash'&&dashSection!=='daily'||activeTab==='drill';}
function dashboardProjectInRange(p){
 const {from,to}=dashboardFilters;if(!from&&!to)return true;
 const start=validFilterDate(p.startDate)?p.startDate:'',end=validFilterDate(p.planEnd)?p.planEnd:'';
 if(!start&&!end||start&&end&&start>end)return false;
 return (!from||!end||end>=from)&&(!to||!start||start<=to);
}
function dashboardProjectChoices(){return projectOptions().filter(option=>viewPM==='all'||projectById(option.value)?.pmId===viewPM);}
function reconcileDashboardProject(){if(dashboardFilterManager===viewPM)return;dashboardFilterManager=viewPM;if(dashboardFilters.projectId!=='all'&&!dashboardProjectChoices().some(p=>p.value===dashboardFilters.projectId))dashboardFilters.projectId='all';}
function weekdaysBetween(from,to){let n=0,d=new Date(from);const e=new Date(to);while(d<=e){const g=d.getDay();if(g!==0&&g!==6)n++;d.setDate(d.getDate()+1);}return Math.max(n,1);}
let searchQ='';
let costExpanded=false;
let pageDates={wf:{from:fmt(addDays(TODAY,-30)),to:todayStr()},cf:{from:fmt(addDays(TODAY,-90)),to:todayStr()},of:{from:'',to:''}};
function pageHead(title,subtitle='',actions=''){
 return `<header class="page-head"><div class="page-heading"><h1 class="page-title">${esc(title)}</h1>${subtitle?`<p class="page-sub">${esc(subtitle)}</p>`:''}</div>${actions?`<div class="page-actions">${actions}</div>`:''}</header>`;
}
function summaryStrip(items,extra=''){
 return `<div class="summary-strip ${extra}">`+items.map(x=>{
  const value=x.comparison?`<div class="summary-value summary-comparison">${x.comparison.map(part=>`<span class="summary-part"><small>${esc(part.label)}</small><strong>${esc(part.value)}</strong></span>`).join('<span class="summary-separator" aria-hidden="true">/</span>')}</div>`:`<div class="summary-value">${esc(x.value)}${x.unit?`<small>${esc(x.unit)}</small>`:''}</div>`;
  const note=x.noteParts?x.noteParts.map(part=>part.danger?`<span style="color:var(--danger-text)">${esc(part.text)}</span>`:esc(part.text)).join(' · '):esc(x.note);
  return `<div class="summary-item ${x.tone||''}"><div class="summary-label">${esc(x.label)}</div>${value}${x.note?`<div class="summary-note">${note}</div>`:''}</div>`;
 }).join('')+'</div>';
}
function projectManagerSwitch(){
 if(currentUser?.role!=='owner')return '';
 return '<div class="pm-switch" role="group" aria-label="项目经理"><span class="pm-switch-label">项目经理</span><div class="pm-switch-buttons">'+[{id:'all',name:'全部'},...state.members.filter(m=>/经理/.test(m.role||''))].map(m=>`<button type="button" class="pm-option" data-project-pm="${esc(m.id)}" aria-pressed="${viewPM===m.id}">${esc(m.name)}</button>`).join('')+'</div></div>';
}
function filterBar(o){
 let h='<div class="filter-bar">';
 if(o.page){const D=pageDates[o.page];h+=`<div class="filter-field filter-dates"><label for="${o.page}-from">时间</label><input type="date" id="${o.page}-from" aria-label="开始日期" value="${D.from}"><span class="muted">至</span><input type="date" id="${o.page}-to" aria-label="结束日期" value="${D.to}"></div>`;}
 if(o.pmButtons){
  h+=projectManagerSwitch();
 }else h+=`<label class="filter-field">项目经理<select id="barPM"><option value="all" ${viewPM==='all'?'selected':''}>全部</option>${state.members.filter(m=>/经理/.test(m.role||'')).map(m=>`<option value="${esc(m.id)}" ${viewPM===m.id?'selected':''}>${esc(m.name)}</option>`).join('')}</select></label>`;
 h+=`<input class="filter-search" id="barSearch" data-search="1" aria-label="${esc(o.ph||'搜索')}" placeholder="${esc(o.ph||'搜索')}" value="${esc(searchQ)}">`;
 if(o.count!=null)h+=`<span class="filter-count">${esc(o.count)}</span>`;
 if(searchQ)h+='<button class="btn btn-sm" data-action="clear-search">清除搜索</button>';
 return h+'</div>';
}

/* ---------------- 登录、数据与保存 ---------------- */
const emptyState=()=>({members:[],projects:[],milestones:[],timesheets:[],risks:[],comms:[],payments:[],ops:[],weights:{...DEFAULT_WEIGHTS}});
let state=emptyState();
// 不缓存业务数据，退出或刷新后重新鉴权读取。
try{localStorage.removeItem('delivery_pm_app_v3');}catch(e){}
const API_BASE='';
const TBL={members:'EXAMPLE_REF_103',projects:'EXAMPLE_REF_024',milestones:'EXAMPLE_REF_091',timesheets:'EXAMPLE_REF_030',risks:'EXAMPLE_REF_077',comms:'EXAMPLE_REF_002',payments:'EXAMPLE_REF_051',ops:'EXAMPLE_REF_038'};
const SYNC_KEYS=Object.keys(TBL);
const d10=v=>{if(v&&v.value&&v.value[0]!=null)return d10(v.value[0]);if(typeof v==='number'||typeof v==='string'&&/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(v)){const date=new Date(v);return Number.isNaN(date.getTime())?'':date.toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});}if(typeof v==='string'&&v.length>=10)return v.slice(0,10);return '';};
const num=v=>{if(v==null||v==='')return 0;const raw=v&&v.value?v.value[0]:v;const n=Number(raw);return Number.isFinite(n)?n:0;};
const optionalNum=v=>v==null||v===''||Array.isArray(v?.value)&&!v.value.length?null:num(v);
const sel=v=>(v&&v.name)?v.name:(typeof v==='string'?v:'');
const memRef=v=>(Array.isArray(v)&&v[0])?{id:v[0].unionId||v[0].userId||'',name:v[0].name||''}:{id:'',name:''};
const lnk=v=>v?.linkedRecordIds?.[0]||(Array.isArray(v)?v[0]:'')||'';
const attName=v=>typeof v==='string'?v:Array.isArray(v)?v[0]?.name||v[0]?.url||'':v?.name||'';
const safeURL=v=>{try{const u=new URL(v);return ['http:','https:'].includes(u.protocol)?u.href:'';}catch(e){return '';}};
const money=v=>v==null?'待补录':v===0?'免费':'¥'+Number(v).toLocaleString();
let authToken=null,currentUser=null,READ_ONLY_UI=true,appConfig={},settingsVersion=null;
let lastSync=null,lastWeights=null,saving=false,syncBlocked=false,syncPromise=null,rejectedSyncDraft=null;
let saveNotice={kind:'',text:''},saveNoticeTimer=null,projectHistory={},entryAudit={},legacyStatus=null,legacyPlan=null,legacyBusy=false;
function setNotice(kind,text){
 clearTimeout(saveNoticeTimer);saveNoticeTimer=null;saveNotice={kind,text};renderSaveNotice();
 if(kind==='success'&&text){const notice=saveNotice;saveNoticeTimer=setTimeout(()=>{if(saveNotice===notice&&!syncBlocked)dismissSaveNotice();},5000);}
}
function dismissSaveNotice(){if(saving||syncBlocked||saveNotice.kind!=='success')return;setNotice('','');}
function renderSaveNotice(){const el=document.getElementById('saveStatus');if(!el)return;el.className='save-status '+saveNotice.kind;el.hidden=!saveNotice.text;el.innerHTML='<div class="save-notice-row"><span>'+esc(saveNotice.text)+'</span>'+(saveNotice.kind==='success'&&!saving&&!syncBlocked?'<button type="button" class="btn btn-ghost btn-sm save-notice-close" data-action="dismiss-save-notice" aria-label="关闭保存提示" title="关闭保存提示">×</button>':'')+'</div>'+(syncBlocked?'<div class="save-tools"><button class="btn btn-sm" data-action="export-draft">下载当前草稿</button><button class="btn btn-sm" data-action="reload-data">重新读取服务器数据</button></div>':'');}
async function apiJSON(url,opts={}){
  const headers={...(opts.headers||{})};if(authToken)headers.Authorization='Bearer '+authToken;
  let r;try{r=await fetch(url,{...opts,headers});}catch(cause){const e=new Error(opts.method&&opts.method!=='GET'?'请求中断，写入结果未知。请保留草稿并核对服务器记录，勿重复提交。':'无法连接服务器，请稍后重试。');e.unknown=!!opts.method;throw e;}
  let j;try{j=await r.json();}catch(e){throw new Error('服务器返回了无法识别的响应，请核对记录后再操作。');}
  if(!r.ok||j.error){const e=new Error(j.error||'服务器拒绝请求');e.status=r.status;e.code=j.code;e.details=j;throw e;}return j;
}
function inDingTalk(){return typeof dd!=='undefined'&&dd.env&&dd.env.platform&&dd.env.platform!=='notInDingTalk';}
function showMask(html,pick){const m=document.getElementById('loginMask');if(!m)return;m.style.display='flex';document.getElementById('loginMsg').innerHTML=html;const box=document.getElementById('loginPick');box.innerHTML='';box.style.display=pick?'flex':'none';if(pick)pick(box);}
function hideMask(){document.getElementById('loginMask').style.display='none';}
function pickIdentity(list){return new Promise(resolve=>showMask(appConfig.demo?'演示模式：以下均为虚构身份与数据。请选择体验身份。':'联调模式：请选择已登记身份。',box=>{for(const it of list){const b=document.createElement('button');b.className='btn';b.textContent=it.name+' · '+it.role;b.onclick=()=>resolve(it);box.appendChild(b);}}));}
async function ensureLogin(){
  appConfig=await apiJSON('/api/config');READ_ONLY_UI=!!appConfig.readOnly;
  const flag=document.getElementById('modeFlag');if(flag){flag.hidden=!appConfig.demo;flag.textContent='演示环境 · 全部为虚构数据';}
  if(!appConfig.demo&&/DingTalk/i.test(navigator.userAgent)&&typeof dd==='undefined')await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://g.alicdn.com/dingding/dingtalk-jsapi/3.0.12/dingtalk.open.js';script.onload=resolve;script.onerror=()=>reject(new Error('钉钉登录组件加载失败'));document.head.appendChild(script);});
  let j;if(inDingTalk()&&appConfig.corpId&&!appConfig.demo){const code=await new Promise((resolve,reject)=>{dd.ready(()=>dd.runtime.permission.requestAuthCode({corpId:appConfig.corpId,onSuccess:r=>resolve(r.code),onFail:reject}));dd.error?.(reject);});j=await apiJSON('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});}
  else if(appConfig.devLogin||appConfig.demo){const d=await apiJSON('/api/dev-identities');const who=await pickIdentity(d.identities||[]);j=await apiJSON('/api/login-dev',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(who)});}
  else throw new Error('请在钉钉中打开本应用');
  if(!j.token)throw new Error('登录未完成');authToken=j.token;currentUser=j.user;
}
function showLoginLanding(){const badge=document.getElementById('userBadge');if(badge)badge.hidden=true;const logout=document.getElementById('logoutButton');if(logout)logout.hidden=true;document.getElementById('content').innerHTML='';document.getElementById('nav').innerHTML='';const view=document.querySelector('.viewsel');if(view)view.hidden=true;showMask('已退出登录。'+(appConfig.demo?'可重新选择虚构演示身份。':'点击下方按钮重新登录。'),box=>{const b=document.createElement('button');b.className='btn btn-primary';b.textContent=appConfig.demo?'选择演示身份':'重新登录';b.onclick=()=>{showMask('正在登录…');ensureLogin().then(()=>refreshFromAPI()).then(()=>{hideMask();afterLogin();}).catch(e=>showMask('登录失败：'+esc(e.message)));};box.appendChild(b);});}
function afterLogin(){const badge=document.getElementById('userBadge');if(badge){badge.hidden=false;badge.textContent=currentUser.name+' · '+(currentUser.role==='owner'?'部门负责人':'项目经理');}const logout=document.getElementById('logoutButton');if(logout)logout.hidden=false;if(currentUser?.role==='pm')viewPM=currentUser.unionId||currentUser.userId;const bar=document.querySelector('.viewsel');if(bar)bar.hidden=currentUser?.role!=='owner';render();if(READ_ONLY_UI)setNotice('info','当前为只读模式，数据修改已关闭。');}
function isWriteAction(a){return /^(new|edit|del|claim)-/.test(a)||['close-project','reopen-project','save-weights','reset-weights'].includes(a);}
function isSensitiveAction(a){return /^del-/.test(a)||['close-project','reopen-project','save-weights','reset-weights'].includes(a)||/cissue/.test(a)||/member/.test(a);}
function actionProjectId(action,id,pid){
 if(pid)return pid;
 if(['edit-project','edit-plan','close-project','reopen-project','del-project','edit-workload-estimate'].includes(action))return id;
 const key={milestone:'milestones',ts:'timesheets',comm:'comms',risk:'risks',payment:'payments',ops:'ops',workload:'projects',cissue:'projects'}[action.split('-').slice(1).join('-')];
 const row=key&&state[key]?.find(x=>x.id===id);
 return key==='projects'?row?.id:row?.projectId;
}
function closedActionProject(action,id,pid){const project=projectById(actionProjectId(action,id,pid));return isWriteAction(action)&&action!=='reopen-project'&&project?.closed?project:null;}
function canDo(a,id,pid){if(!isWriteAction(a))return true;if(!currentUser||READ_ONLY_UI||saving||syncBlocked||closedActionProject(a,id,pid))return false;return currentUser.role==='owner'||currentUser.role==='pm'&&!isSensitiveAction(a);}
async function apiRecords(tbl){let out=[],cursor='';for(;;){const j=await apiJSON('/api/tables/'+tbl+'/records?maxResults=100'+(cursor?'&nextCursor='+encodeURIComponent(cursor):''));if(!Array.isArray(j.records))throw new Error('记录响应缺少 records，未替换当前数据');out.push(...j.records);if(!j.hasMore||!j.nextCursor)break;cursor=j.nextCursor;}return out;}
function mapState(raw){
  const S=emptyState(),meta=r=>({_recordId:r.recordId||r.id,_version:r._version});
  (raw.members||[]).forEach((r,i)=>{const f=r.fields||{};S.members.push({...meta(r),id:f['钉钉UnionId']||f['钉钉UserId']||r.recordId||r.id,unionId:f['钉钉UnionId']||'',userId:f['钉钉UserId']||'',name:f['姓名']||'',role:sel(f['角色'])||'成员',status:sel(f['状态'])||'在职',color:PM_COLORS[i%PM_COLORS.length]});});
  // 先收集稳定身份别名，避免项目中的 userId 与工时中的 unionId 被拆成两个人。
  const aliases=new Map(S.members.filter(m=>m.userId).map(m=>[m.userId,m.id]));
  for(const rows of Object.values(raw))if(Array.isArray(rows))for(const row of rows)for(const value of Object.values(row.fields||{}))if(Array.isArray(value))for(const ref of value)if(ref?.unionId&&ref?.userId)aliases.set(ref.userId,ref.unionId);
  const canonical=id=>aliases.get(id)||id;
  const resolve=v=>{const ref=memRef(v);if(!ref.id&&!ref.name)return '';const refId=canonical(ref.id);const found=S.members.find(m=>canonical(m.id)===refId||m.userId&&canonical(m.userId)===refId||!ref.id&&m.name===ref.name);if(found)return found.id;const id=refId||'unknown-'+S.members.length;S.members.push({id,unionId:v?.[0]?.unionId||'',userId:v?.[0]?.userId||'',name:ref.name||id,role:'关联人员',_virtual:true,color:PM_COLORS[S.members.length%PM_COLORS.length]});return id;};
  const people=v=>(Array.isArray(v)?v:[]).map(x=>resolve([x])).filter(Boolean);
  (raw.projects||[]).forEach(r=>{const f=r.fields||{},ci=sel(f['客户问题类型']);S.projects.push({...meta(r),id:r.recordId||r.id,name:f['项目名称']||'',client:f['客户名称']||'',pmId:resolve(f['负责PM']),salesIds:people(f['销售']),developerIds:people(f['开发人员']),status:sel(f['项目阶段'])||'立项',priority:sel(f['优先级'])||'中',startDate:d10(f['开始日期']),planEnd:d10(f['计划完成']),actualEnd:d10(f['实际完成']),prodAmt:optionalNum(f['产品金额']),devAmt:optionalNum(f['开发服务包金额']),contractAmount:optionalNum(f['合同总额']),amount:optionalNum(f['合同总额'])??(num(f['产品金额'])+num(f['开发服务包金额'])),estDays:optionalNum(f['评估人天']),contractStatus:sel(f['合同状态'])||'已签',desc:f['备注']||'',customerIssue:ci?{type:ci,desc:f['客户问题说明']||'',attachments:f['客户确认文件']||[],link:f['客户确认链接']||'',file:attName(f['客户确认文件'])||(f['客户确认链接']||''),fileDate:d10(f['客户确认日期'])}:null,closed:sel(f['关闭类型'])?{type:sel(f['关闭类型']),reason:f['关闭说明']||'',date:d10(f['关闭日期'])}:null});});
  (raw.milestones||[]).forEach(r=>{const f=r.fields||{};S.milestones.push({...meta(r),id:r.recordId||r.id,projectId:lnk(f['所属项目']),name:f['里程碑名称']||'',planStart:d10(f['计划开始']),planDate:d10(f['计划完成']),actualDate:d10(f['实际完成']),status:sel(f['状态'])||'未开始',ownerId:resolve(f['负责人']),deliverable:f['交付物']||''});});
  (raw.timesheets||[]).forEach(r=>{const f=r.fields||{};S.timesheets.push({...meta(r),id:r.recordId||r.id,date:d10(f['日期']),memberId:resolve(f['填报人']),projectId:lnk(f['项目']),hours:num(f['工时数']),workType:sel(f['工作类型'])||'其他',note:f['工作内容']||'',status:sel(f['状态'])||'已提交',contributionRole:sel(f['投入角色']),enteredBy:f['录入人姓名']||r._enteredBy?.name||'',enteredById:f['录入人ID']||''});});
  (raw.risks||[]).forEach(r=>{const f=r.fields||{};S.risks.push({...meta(r),id:r.recordId||r.id,projectId:lnk(f['项目']),desc:f['风险描述']||'',category:sel(f['类型'])||'进度',prob:sel(f['概率'])||'中',impact:sel(f['影响'])||'中',action:f['应对措施']||'',ownerId:resolve(f['责任人']),status:sel(f['状态'])||'开放',logDate:d10(f['登记日期']),sourceCommId:String(f['来源沟通ID']||'')});});
  (raw.comms||[]).forEach(r=>{const f=r.fields||{};S.comms.push({...meta(r),id:r.recordId||r.id,projectId:lnk(f['项目']),title:f['主题']||'',date:d10(f['沟通日期']),memberId:resolve(f['沟通人']),contact:f['客户联系人']||'',source:sel(f['来源'])||'手工',summary:f['纪要摘要']||'',brief:String(f['简要总结']||f['AI简要总结']||''),riskHint:String(f['风险提示']||f['AI风险提示']||''),_hasBrief:Object.hasOwn(f,'简要总结'),_hasRiskHint:Object.hasOwn(f,'风险提示'),keywords:String(f['关键词']||''),mood:String(f['客户情绪']||'').trim(),todos:String(f['待办事项']||''),opportunity:String(f['商机线索']||''),link:f['听记链接']||'',minutesId:f['听记ID']||''});});
  (raw.payments||[]).forEach(r=>{const f=r.fields||{};S.payments.push({...meta(r),id:r.recordId||r.id,projectId:lnk(f['项目']),stage:sel(f['期次'])||'首付款',receivable:optionalNum(f['应收金额']),receivableDate:d10(f['应收日期']),received:optionalNum(f['实际回款金额']),receivedDate:d10(f['实际回款日期'])});});
  (raw.ops||[]).forEach(r=>{const f=r.fields||{};S.ops.push({...meta(r),id:r.recordId||r.id,projectId:lnk(f['项目']),client:f['客户名称']||'',name:f['运维标题']||'',expiry:d10(f['运维到期日']),fee:optionalNum(f['运维费']),server:optionalNum(f['服务器费']),ownerId:resolve(f['运维负责人']),note:f['备注']||''});});return S;
}
const recKey=r=>r._recordId||r.id;
function snapshot(){const out={};for(const k of SYNC_KEYS){out[k]={};for(const r of state[k]||[])if(!r._virtual)out[k][recKey(r)]=JSON.parse(JSON.stringify(r));}return out;}
async function fetchState(){const keys=Object.keys(TBL);const [rows,cfg]=await Promise.all([Promise.all(keys.map(k=>apiRecords(TBL[k]))),apiJSON('/api/settings')]);const raw={};keys.forEach((k,i)=>raw[k]=rows[i]);const next=mapState(raw);next.weights={...DEFAULT_WEIGHTS,...cfg.settings?.weights};return {next,settingsVersion:cfg.version};}
async function refreshFromAPI(){const got=await fetchState();state=got.next;invalidateWorkloads();settingsVersion=got.settingsVersion;lastSync=snapshot();lastWeights={...state.weights};rejectedSyncDraft=null;render();return true;}
function toFields(k,r){
  const U=id=>{if(!id)return [];const m=state.members.find(m=>m.id===id);return [m?.unionId?{unionId:m.unionId}:m?.userId?{userId:m.userId}:{unionId:id}];};
  const many=ids=>(ids||[]).flatMap(U),L=id=>({linkedRecordIds:id?[id]:[]});
  const date=v=>v||null;
  switch(k){
    case 'members':return {'姓名':r.name,'角色':r.role,'钉钉UserId':r.userId||'','钉钉UnionId':r.unionId||'','状态':r.status||'在职'};
    case 'projects':return {'项目名称':r.name,'客户名称':r.client,'负责PM':U(r.pmId),'销售':many(r.salesIds),'开发人员':many(r.developerIds),'项目阶段':r.status,'优先级':r.priority,'合同状态':r.contractStatus||'已签','备注':r.desc||'','开始日期':date(r.startDate),'计划完成':date(r.planEnd),'实际完成':date(r.actualEnd),'产品金额':r.prodAmt??null,'开发服务包金额':r.devAmt??null,'评估人天':r.estDays??null,'客户问题类型':r.customerIssue?.type||null,'客户问题说明':r.customerIssue?.desc||'','客户确认链接':r.customerIssue?.link||'','客户确认日期':date(r.customerIssue?.fileDate),'关闭类型':r.closed?.type||null,'关闭说明':r.closed?.reason||'','关闭日期':date(r.closed?.date)};
    case 'milestones':return {'里程碑名称':r.name,'所属项目':L(r.projectId),'状态':r.status,'交付物':r.deliverable||'','计划开始':date(r.planStart),'计划完成':date(r.planDate),'实际完成':date(r.actualDate),'负责人':U(r.ownerId)};
    case 'timesheets':return {'记录':(r.date||'')+' '+(r.workType||''),'日期':r.date,'工时数':r.hours,'工作类型':r.workType,'工作内容':r.note||'','状态':r.status||'已提交','项目':L(r.projectId),'填报人':U(r.memberId)};
    case 'risks':return {...(r.sourceCommId?{'来源沟通ID':r.sourceCommId}:{}),'风险描述':r.desc,'类型':r.category,'概率':r.prob,'影响':r.impact,'应对措施':r.action||'','状态':r.status,'登记日期':date(r.logDate),'项目':L(r.projectId),'责任人':U(r.ownerId)};
    case 'comms':return {'主题':r.title||r.summary?.slice(0,30)||'沟通记录','客户联系人':r.contact||'','沟通日期':date(r.date),'来源':r.source||'手工','纪要摘要':r.summary||'',...(r._hasBrief||r.brief?{'简要总结':r.brief||''}:{}),...(r._hasRiskHint||r.riskHint?{'风险提示':r.riskHint||''}:{}),'听记链接':r.link||'','关键词':r.keywords||'','客户情绪':r.mood||'','待办事项':r.todos||'','商机线索':r.opportunity||'','项目':L(r.projectId),'沟通人':U(r.memberId)};
    case 'payments':return {'回款项':(r.stage||'')+'-'+(r.projectId||'').slice(0,6),'期次':r.stage,'应收金额':r.receivable??null,'实际回款金额':r.received??null,'应收日期':date(r.receivableDate),'实际回款日期':date(r.receivedDate),'项目':L(r.projectId)};
    case 'ops':return {'运维标题':r.name,'客户名称':r.client||'','运维费':r.fee??null,'服务器费':r.server??null,'备注':r.note||'','运维到期日':date(r.expiry),'项目':L(r.projectId),'运维负责人':U(r.ownerId)};
  }return {};
}
function changedFields(before,after){const out={};for(const [k,v] of Object.entries(after))if(JSON.stringify(v)!==JSON.stringify(before[k]))out[k]=v;return out;}
function syncJobs(){const cur=snapshot(),jobs=[];for(const k of SYNC_KEYS){for(const [id,r] of Object.entries(cur[k])){const old=lastSync?.[k]?.[id];if(!old)jobs.push({kind:'create',k,id,rec:r,fields:toFields(k,r)});else{const fields=changedFields(toFields(k,old),toFields(k,r));if(Object.keys(fields).length)jobs.push({kind:'update',k,id,rec:r,fields,version:old._version});}}for(const [id,r] of Object.entries(lastSync?.[k]||{}))if(!cur[k][id])jobs.push({kind:'delete',k,id,version:r._version});}const order=j=>j.k==='members'?0:j.k==='projects'&&j.kind==='create'?1:2;return jobs.sort((a,b)=>order(a)-order(b));}
function queueSync(){return doSync();}
function persist(){return queueSync();}
function equivalentField(a,b){if(a==null||a===''||Array.isArray(a)&&!a.length)return b==null||b===''||Array.isArray(b)&&!b.length;return JSON.stringify(a)===JSON.stringify(b);}
function restoreRejectedSync(){
  // The form owns the editable input. Restore only uncommitted model changes so
  // retrying a new record cannot also resubmit the previous temporary record.
  // Keep existing objects alive: edit callbacks still refer to those objects.
  rejectedSyncDraft=JSON.parse(JSON.stringify(state));
  for(const k of SYNC_KEYS){const current=new Map(state[k].map(r=>[recKey(r),r])),restored=Object.entries(lastSync?.[k]||{}).map(([id,saved])=>{const row=current.get(id)||{};for(const key of Object.keys(row))delete row[key];Object.assign(row,JSON.parse(JSON.stringify(saved)));return row;});state[k].splice(0,state[k].length,...restored,...state[k].filter(r=>r._virtual));}
  state.weights={...lastWeights};
  if(projectDetailId&&!state.projects.some(p=>p.id===projectDetailId))projectDetailId=null;
}
function validateMilestoneEntry(d,old){
  const valid=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  const changed=key=>!old||(d[key]||'')!==(old[key]||''),planningChanged=['planStart','planDate','actualDate','projectId'].some(changed);
  const labels={planStart:'计划开始',planDate:'计划完成',actualDate:'实际完成'};
  if(!d.name?.trim())throw new Error('阶段名称不能为空。');
  for(const key of Object.keys(labels))if((planningChanged||changed(key))&&d[key]&&!valid(d[key]))throw new Error(labels[key]+'必须是有效的 YYYY-MM-DD 日期。');
  if(planningChanged){
    if(!d.planStart||!d.planDate)throw new Error('阶段必须填写有效的计划开始和完成日期。');
    if(d.planDate<d.planStart)throw new Error('计划完成不能早于计划开始。');
    const project=projectById(d.projectId);if(!project)throw new Error('请选择有效的所属项目。');
    if(valid(project.startDate)&&d.planStart<project.startDate)throw new Error('阶段计划开始不能早于项目开始日期。');
    if(valid(project.planEnd)&&d.planDate>project.planEnd)throw new Error('阶段计划完成不能晚于项目计划完成日期。');
  }
  if(changed('status')&&d.status&&!MILESTONE_STATUS.includes(d.status))throw new Error('阶段状态无效。');
  if(planningChanged||changed('status')){
    if(d.status==='已完成'&&!d.actualDate)throw new Error('已完成阶段必须填写实际完成日期。');
    if(d.actualDate>todayStr())throw new Error('实际完成不能晚于今天。');
    if(d.actualDate&&d.planStart&&d.actualDate<d.planStart)throw new Error('实际完成不能早于计划开始。');
  }
}
async function doSync(){
  if(saving)return syncPromise;if(syncBlocked||READ_ONLY_UI||!currentUser)throw new Error('当前不可保存，请先核对服务器数据');
  saving=true;rejectedSyncDraft=null;setNotice('info','正在保存并回读核对，请勿重复操作。');document.getElementById('msave')?.setAttribute('disabled','');
  syncPromise=(async()=>{const jobs=syncJobs(),projectIds=new Map();let acknowledged=0,writeInFlight=false;try{
    for(const j of jobs){
      const mapped=projectIds.get(j.rec?.projectId);
      if(mapped){const fields=toFields(j.k,{...j.rec,projectId:mapped});j.fields=Object.fromEntries(Object.keys(j.fields).map(key=>[key,fields[key]]));}
      const path='/api/tables/'+TBL[j.k]+'/records';
      writeInFlight=true;
      if(j.kind==='delete')await apiJSON(path+'/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({recordIds:[j.id],versions:{[j.id]:j.version}})});
      else{
        const record={fields:j.fields};if(j.kind==='update'){record.id=j.id;record.version=j.version;if(j.rec.budgetReason)record.budgetReason=j.rec.budgetReason;}
        j.response=await apiJSON(path,{method:j.kind==='create'?'POST':'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({records:[record]})});
      }
      acknowledged++;
      writeInFlight=false;
      if(j.kind==='create'){
        const saved=j.response?.records?.length===1?j.response.records[0]:null,savedId=saved?.recordId||saved?.id;
        if(typeof savedId!=='string'||!savedId||typeof saved._version!=='string'||!saved._version||lastSync?.[j.k]?.[savedId])throw new Error('新增结果未返回可核对的真实记录编号，请先核对服务器记录，勿重复新增');
        const draft=state[j.k].find(r=>recKey(r)===j.id);if(!draft)throw new Error('保存期间草稿发生变化，请核对服务器记录');
        j.savedId=savedId;draft._recordId=savedId;draft._version=saved._version;if(j.k!=='members')draft.id=savedId;
        if(j.k==='projects'){
          projectIds.set(j.id,savedId);
          for(const key of SYNC_KEYS)for(const row of state[key])if(row.projectId===j.id)row.projectId=savedId;
          if(projectDetailId===j.id)projectDetailId=savedId;
        }
      }
    }
    if(JSON.stringify(state.weights)!==JSON.stringify(lastWeights)){writeInFlight=true;await apiJSON('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({settings:{weights:state.weights},version:settingsVersion})});acknowledged++;writeInFlight=false;}
    const got=await fetchState();const previous=state;state=got.next;
    try{for(const j of jobs){const candidates=state[j.k].filter(r=>!r._virtual);if(j.kind==='delete'){if(candidates.some(r=>recKey(r)===j.id))throw new Error('删除尚未通过回读确认');continue;}const matches=candidates.filter(r=>recKey(r)===(j.kind==='update'?j.id:j.savedId));const ok=matches.some(r=>{const actual=toFields(j.k,r);return Object.entries(j.fields).every(([k,v])=>equivalentField(v,actual[k]));});if(!ok)throw new Error('保存结果尚未通过独立回读确认，请核对记录后再操作');}}catch(e){state=previous;throw e;}
    if(JSON.stringify(got.next.weights)!==JSON.stringify(previous.weights)){state=previous;throw new Error('统一权重尚未通过回读确认');}settingsVersion=got.settingsVersion;lastSync=snapshot();lastWeights={...state.weights};rejectedSyncDraft=null;projectHistory={};entryAudit={};syncBlocked=false;const warnings=jobs.map(j=>j.response?.warning||(j.response?.auditPending?'审计或同步队列需核对，请勿重复提交此操作。':'')).filter(Boolean);setNotice(warnings.length?'info':'success',warnings.length?'新表保存已回读确认；'+warnings.join('；'):'已保存，服务器回读核对完成。');render();return true;
  }catch(e){const canCorrect=!!lastSync&&writeInFlight&&acknowledged===0&&e.status===400&&e.code==='INVALID_INPUT'&&!e.unknown&&!e.details?.writeOutcomeUnknown&&!e.details?.operationId;syncBlocked=!canCorrect;if(canCorrect){restoreRejectedSync();setNotice('error',e.message+'；本次未写入，表单草稿已保留，请修正后再次保存。');}else setNotice('error',(acknowledged?'已有 '+acknowledged+' 项写入请求返回；本次尚未全部保存或完成回读核对。':'')+(e.status===409?'数据已被其他人修改，当前草稿已保留。请下载草稿，重新读取后人工合并。':e.message+'；当前草稿已保留。'));render();return false;}finally{saving=false;render();document.getElementById('msave')?.removeAttribute('disabled');}})();return syncPromise;
}
async function loadProjectHistory(id){try{projectHistory[id]=await apiJSON('/api/project-history/'+encodeURIComponent(id));const audit=await apiJSON('/api/audit?projectId='+encodeURIComponent(id));entryAudit[id]=audit;render();}catch(e){projectHistory[id]={error:e.message};render();}}
function downloadDraft(){const blob=new Blob([JSON.stringify({notice:'人工核对草稿，不能直接导入',state:rejectedSyncDraft||state,baseline:lastSync},null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='交付系统草稿_'+todayStr()+'.json';a.click();URL.revokeObjectURL(a.href);}

let viewPM = 'all';
let activeTab = 'dash';
let projectDetailId = null;
let projectOrigin = null;
let projectSection = 'delivery';
const PROJECT_DETAIL_SECTIONS=[['workload','工作量清单'],['delivery','交付与工时'],['business','回款与运维'],['customer','沟通与责任'],['analysis','规则与风险']];
let drill = null;

/* ---------------- Lookups ---------------- */
const memberById = id => state.members.find(m=>m.id===id) || {name:'未知',color:'var(--ink3)'};
const projectById = id => state.projects.find(p=>p.id===id);
const msByProject = pid => state.milestones.filter(m=>m.projectId===pid);
const risksByProject = pid => state.risks.filter(r=>r.projectId===pid);
const commsByProject = pid => state.comms.filter(c=>c.projectId===pid).sort((a,b)=>b.date.localeCompare(a.date));
function countsAsDelivery(t){if(t.contributionRole)return ['项目经理','PM','开发'].includes(t.contributionRole);const p=projectById(t.projectId);return !!p&&(t.memberId===p.pmId||(p.developerIds||[]).includes(t.memberId));}
const tsByProject = pid => state.timesheets.filter(t=>t.projectId===pid&&countsAsDelivery(t));
const paysByProject = pid => (state.payments||[]).filter(x=>x.projectId===pid);
const opsByProject = pid => (state.ops||[]).filter(x=>x.projectId===pid);

function visibleProjects(ignoreSearch=false){
  let list = state.projects.filter(p=>!p.closed);
  if(viewPM!=='all') list = list.filter(p=>p.pmId===viewPM);
  const dashboard=dashboardScopeActive();
  if(dashboard){reconcileDashboardProject();list=list.filter(p=>(dashboardFilters.projectId==='all'||p.id===dashboardFilters.projectId)&&dashboardProjectInRange(p));}
  if(searchQ&&(!ignoreSearch||dashboard)){ const q=searchQ.toLowerCase(); list = list.filter(p=>(p.name||'').toLowerCase().includes(q)||(p.client||'').toLowerCase().includes(q)); }
  return list.slice().sort((a,b)=> PROJECT_STATUS.indexOf(a.status)-PROJECT_STATUS.indexOf(b.status));
}
function archivedProjects(){
  let list = state.projects.filter(p=>p.closed);
  if(viewPM!=='all') list = list.filter(p=>p.pmId===viewPM);
  if(searchQ){ const q=searchQ.toLowerCase(); list = list.filter(p=>(p.name||'').toLowerCase().includes(q)||(p.client||'').toLowerCase().includes(q)); }
  return list.slice().sort((a,b)=>(b.closed.date||'').localeCompare(a.closed.date||''));
}
function visibleIds(){ return new Set(visibleProjects(true).map(p=>p.id)); }

/* ---------------- Algorithms ---------------- */
function riskLevel(r){
  const map={'高':3,'中':2,'低':1};
  const s = (map[r.prob]||1)*(map[r.impact]||1);
  if(s>=6) return {lv:'高',score:s}; if(s>=3) return {lv:'中',score:s}; return {lv:'低',score:s};
}
function projectDeliveryEnded(p){return !!p.closed||['已结项','运维中'].includes(p.status)||!!(p.actualEnd&&p.actualEnd<=todayStr());}
function dimScores(p){
  const today=todayStr(); const d={};
  // 进度
  {
    const ended=projectDeliveryEnded(p);
    const ms=msByProject(p.id);
    const overdue=ms.filter(m=>m.status!=='已完成'&&m.planDate&&m.planDate<today);
    let msDed=0; if(ms.length) msDed=Math.min(40,Math.round(overdue.length/ms.length*40));
    let projDed=0;
    if(!ended&&p.planEnd&&p.planEnd<today){ const daysOver=daysBetween(p.planEnd,today); projDed=Math.min(30,10+Math.floor(daysOver/7)*5); }
    const active = ms.length>0 || projDed>0 || ended;
    const detail=(overdue.length?`里程碑延期${overdue.length}/${ms.length}(-${msDed}) `:'')+(projDed?`整体超期(-${projDed})`:'')||(ended?'交付工期已结束，停止整体超期判断':ms.length?'暂无已登记延期':'里程碑待补，暂无法判断实际进度');
    d.progress={score:active?Math.max(0,100-msDed-projDed):null,active,detail};
  }
  // 成本（未录评估人天 → 不计入）
  const c=projectCost(p);
  if(c.estDays>0&&c.hasHours){
    let sc; if(c.burn>1) sc=Math.max(0,60-Math.round((c.burn-1)*100));
    else sc=Math.max(0,100-Math.round(Math.max(0,c.burn-c.prog)*100));
    d.cost={score:sc,active:true,detail:`消耗${Math.round(c.burn*100)}% vs 进度${Math.round(c.prog*100)}%`};
  } else d.cost={score:null,active:false,detail:'评估或实际工时待补录'};
  // 风险（未录风险 → 不计入）
  const rs=risksByProject(p.id);
  if(rs.length){
    const open=rs.filter(r=>r.status==='开放');
    const hi=open.filter(r=>riskLevel(r).lv==='高').length, mi=open.filter(r=>riskLevel(r).lv==='中').length;
    d.risk={score:Math.max(0,100-Math.min(60,hi*30)-Math.min(36,mi*12)),active:true,detail:open.length?`开放风险 高${hi}/中${mi}`:'风险均已闭环'};
  } else d.risk={score:null,active:false,detail:'未录风险，暂不计'};
  // 客户（无沟通且无客户问题 → 不计入）
  const comms=commsByProject(p.id); const ci=p.customerIssue;
  if(comms.length||ci){
    const recent=comms.filter(x=>x.date&&x.date<=today&&daysBetween(x.date,today)<=30);
    const judged=recent.filter(x=>MOOD.includes(x.mood));
    const neg=recent.filter(x=>x.mood==='消极').length;
    let sc=100; sc-=Math.min(50,neg*25);
    if(ci) sc-=20; if(ci&&!ci.file) sc-=15;
    if(!recent.length&&p.status!=='已结项') sc-=15;
    const detail=(neg?`消极沟通${neg}次 `:'')+(ci?'客户问题'+(ci.file?'(已确认)':'(缺确认文件) '):'')||(!recent.length?'近30天沟通资料待补':!judged.length?'客户情绪待人工判断':'已登记情绪暂无负面信号');
    const active=judged.length>0||!!ci;
    d.customer={score:active?Math.max(0,sc):null,active,detail};
  } else d.customer={score:null,active:false,detail:'暂无沟通/客户问题记录，暂不计'};
  // 商务（无回款且合同正常 → 不计入）
  const pays=paysByProject(p.id);
  if(pays.length||p.contractStatus!=='已签'){
    const con=pays.reduce((s,x)=>s+(+x.receivable||0),0), col=pays.reduce((s,x)=>s+(+x.received||0),0);
    const rate=con?col/con:0, unverified=pays.some(x=>x.receivable==null||x.received==null);
    const odPay=pays.filter(x=>x.receivable!=null&&x.received!=null&&x.receivableDate&&x.receivableDate<today&&num(x.received)<num(x.receivable)).length;
    let sc=100;
    if(p.contractStatus==='未补签')sc-=40;
    if(con>0&&col===0&&pays.every(x=>x.receivable!=null&&x.received!=null)&&pays.some(x=>x.receivableDate&&x.receivableDate<today))sc-=25;
    sc-=Math.min(30,odPay*15);
    if(!unverified&&rate<0.5&&['验收','已结项'].includes(p.status))sc-=15;
    const detail=(unverified?'回款金额待核实':`回款率${Math.round(rate*100)}%`)+(p.contractStatus==='未补签'?' 未补签':'')+(odPay?` 已知逾期${odPay}笔`:'');
    const active=!unverified||odPay>0||p.contractStatus==='未补签';
    d.business={score:active?Math.max(0,sc):null,active,detail};
  } else d.business={score:null,active:false,detail:'暂无回款/合同异常，暂不计'};
  return d;
}
function projectDataGaps(p){const gaps=[];if(!msByProject(p.id).length)gaps.push('里程碑');if(p.estDays==null)gaps.push('评估人天');if(!tsByProject(p.id).length)gaps.push('实际工时');if(!paysByProject(p.id).length&&num(p.amount)>0)gaps.push('回款计划');if(paysByProject(p.id).some(x=>x.receivable==null||x.received==null))gaps.push('回款金额');return gaps;}
function projectHealth(p){
  const w=state.weights||DEFAULT_WEIGHTS;
  const d=dimScores(p);
  let num=0,den=0; const factors=[], dims=[];
  Object.keys(w).forEach(k=>{
    const dim=d[k]||{score:null,active:false,detail:''};
    dims.push({key:k,name:DIM_NAME[k],score:dim.score,weight:w[k],active:dim.active,detail:dim.detail});
    if(dim.active&&w[k]>0){ num+=dim.score*w[k]; den+=w[k]; if(dim.score<100) factors.push(`${DIM_NAME[k]} ${dim.score}分：${dim.detail}`); }
  });
  const gaps=projectDataGaps(p);const score=den&&!gaps.length?Math.round(num/den):null;
  let level=score==null?'待完善':p.status==='已结项'?'已结项':(score>=80?'健康':score>=60?'关注':'风险');
  if(['健康','待完善'].includes(level)&&projectIssues(p).some(i=>i.sev==='high')) level='关注'; // 与问题红榜对齐：有高危问题不判健康
  return {score,level,factors,dims};
}
function healthBadge(h){
  const cls = h.level==='健康'?'b-green':h.level==='关注'?'b-amber':['已结项','待补录','待完善'].includes(h.level)?'b-gray':'b-red';
  const col = h.level==='健康'?'var(--success-text)':h.level==='关注'?'var(--warning-text)':['已结项','待补录','待完善'].includes(h.level)?'var(--ink3)':'var(--danger-text)';
  return `<span class="badge ${cls}"><span class="dot" style="background:${col}"></span>${h.level} ${h.score??'—'}</span>`;
}
const healthColor = lv => lv==='健康'?'var(--success-text)':lv==='关注'?'var(--warning-text)':['已结项','待补录','待完善'].includes(lv)?'var(--ink3)':'var(--danger-text)';
function msProgress(p){
  const ms=msByProject(p.id); if(!ms.length) return 0;
  return Math.round(ms.filter(m=>m.status==='已完成').length/ms.length*100);
}
/* ---------------- 人天与成本核算（1人天=8小时） ---------------- */
const HPD = 8;
const pd = h => Math.round((+h||0)/HPD*10000)/10000;
function weekStart(d){const x=new Date(d);const wd=(x.getDay()+6)%7;x.setDate(x.getDate()-wd);x.setHours(0,0,0,0);return x;}
function projectCost(p){
 const records=tsByProject(p.id),actualHours=records.reduce((n,t)=>n+num(t.hours),0),actualDays=pd(actualHours),estDays=p.estDays??null;
 const burn=estDays>0?actualDays/estDays:0,prog=msProgress(p)/100,remainDays=estDays==null?null:Math.round((estDays-actualDays)*10000)/10000;
 const overDays=estDays==null?null:Math.max(0,Math.round((actualDays-estDays)*10000)/10000);
 let status=estDays==null||estDays<=0?'未评估':!records.length?'待填报':actualDays>estDays?'超支':p.status==='已结项'?'正常':burn>=.85||msByProject(p.id).length&&burn>prog+.15?'预警':'正常';
 return {actualHours,actualDays,estDays,burn,remainDays,overDays,status,prog,hasHours:records.length>0};
}
function costBadge(st){return {'正常':'b-green','预警':'b-amber','超支':'b-red','未评估':'b-gray','待填报':'b-gray'}[st]||'b-gray';}
function costComment(p,c){
 if(c.estDays==null||c.estDays<=0)return '尚未登记预计总投入人天，请补充 PM 与开发人员的合计评估。';
 if(!c.hasHours)return '暂无实际工时记录，暂无法判断投入是否超出评估。';
 if(c.overDays>0)return `实际投入 ${c.actualDays} 人天，较当前评估 ${c.estDays} 人天超出 ${c.overDays} 人天。请核对范围变化与投入记录。`;
 if(c.status==='预警')return `已投入 ${c.actualDays} 人天，占当前评估 ${Math.round(c.burn*100)}%，剩余 ${c.remainDays} 人天，请核对后续工作量。`;
 return `已投入 ${c.actualDays} 人天，当前评估 ${c.estDays} 人天，剩余 ${c.remainDays} 人天。`;
}
function projectIssues(p){
  const iss=[], today=todayStr();
  const gaps=projectDataGaps(p);if(gaps.length)iss.push({sev:'med',tag:'待完善',txt:gaps.join('、')+'待补充，暂不判为健康'});
  const lateMs=msByProject(p.id).filter(m=>m.status!=='已完成'&&m.planDate&&m.planDate<today);
  if(lateMs.length) iss.push({sev:'high',tag:'里程碑延期',txt:lateMs.length+'个里程碑已过计划日未完成'});
  if(!projectDeliveryEnded(p)&&p.planEnd&&p.planEnd<today) iss.push({sev:'high',tag:'项目超期',txt:'计划'+fmt(p.planEnd)+'已过仍未结项'});
  if(p.contractStatus==='未补签') iss.push({sev:'high',tag:'未补签',txt:'已开工但合同未补签'});
  const pays=paysByProject(p.id);
  const con=pays.reduce((s,x)=>s+(+x.receivable||0),0), col=pays.reduce((s,x)=>s+(+x.received||0),0);
  if(con>0&&col===0&&pays.every(x=>x.receivable!=null&&x.received!=null)&&pays.some(x=>x.receivableDate&&x.receivableDate<today)) iss.push({sev:'med',tag:'零回款',txt:'应收¥'+con.toLocaleString()+'分文未回'});
  const odPay=pays.filter(x=>x.receivable!=null&&x.received!=null&&x.receivableDate&&x.receivableDate<today&&num(x.received)<num(x.receivable));
  if(pays.some(x=>x.receivable==null||x.received==null))iss.push({sev:'med',tag:'回款待核实',txt:'分期应收或实收金额待核实，不能据空值判断逾期'});
  if(odPay.length) iss.push({sev:'med',tag:'应收逾期',txt:odPay.length+'笔应收已过应收日未回'});
  const ops=opsByProject(p.id);
  const overOps=ops.filter(o=>o.expiry&&o.expiry<today);
  if(overOps.length) iss.push({sev:'high',tag:'运维超期',txt:overOps.length+'项运维已过保仍在服务'});
  const soonOps=ops.filter(o=>o.expiry&&daysBetween(today,o.expiry)>=0&&daysBetween(today,o.expiry)<=30);
  if(soonOps.length) iss.push({sev:'med',tag:'运维临期',txt:soonOps.length+'项30天内到期'});
  const c=projectCost(p);
  if(c.status==='超支') iss.push({sev:'high',tag:'人天超出',txt:'实际'+c.actualDays+'人天>评估'+c.estDays+'人天'});
  else if(c.status==='预警') iss.push({sev:'med',tag:'人天预警',txt:'人天消耗'+Math.round(c.burn*100)+'%'});
  const neg=commsByProject(p.id).filter(x=>x.mood==='消极'&&daysBetween(x.date,today)<=30);
  if(neg.length) iss.push({sev:'med',tag:'客户消极',txt:'近30天'+neg.length+'次消极沟通'});
  const ci=p.customerIssue;
  if(ci){
    iss.push({sev:'med',tag:'客户问题',txt:(ci.type||'客户原因')+(ci.desc?'：'+ci.desc:'')});
    if(!ci.file) iss.push({sev:'med',tag:'缺确认文件',txt:'客户问题尚无客户确认文件，责任未界定'});
  }
  return iss;
}
const OPP_KEYWORDS = ['扩容','增购','新需求','二期','三期','追加','续签','升级','推荐','预算','新项目','合作','扩产','新增'];
function scanOpportunity(c){
  const hit=[];
  if(c.opportunity && c.opportunity.trim()) hit.push('客户明示线索');
  const text=(c.summary||'')+' '+(c.keywords||'');
  OPP_KEYWORDS.forEach(k=>{ if(text.includes(k)) hit.push(k); });
  return [...new Set(hit)];
}
function detectOpportunities(){
  const out=[];
  state.comms.forEach(c=>{
    const pidSet = visibleIds();
    if(!pidSet.has(c.projectId)) return;
    const hit = scanOpportunity(c);
    if(hit.length) out.push({comm:c,project:projectById(c.projectId),reasons:hit});
  });
  return out.sort((a,b)=>b.comm.date.localeCompare(a.comm.date));
}
function memberWorkload(days=14){
  const since = fmt(addDays(TODAY,-days));
  const res = state.members.map(m=>{
    const ts = state.timesheets.filter(t=>countsAsDelivery(t)&&visibleIds().has(t.projectId)&&t.memberId===m.id && t.date>=since);
    const total = ts.reduce((s,t)=>s+(+t.hours||0),0);
    const workdays = ts.length? new Set(ts.map(t=>t.date)).size : 0;
    const projCount = state.projects.filter(p=>!p.closed&&p.pmId===m.id && p.status!=='已结项').length;
    return {member:m,total,workdays,avg: workdays? +(total/Math.max(workdays,1)).toFixed(1):0, projects: projCount};
  });
  return res;
}
function statusColor(s){
  return {'立项':'b-gray','需求方案':'b-blue','执行交付':'b-amber','验收':'b-purple','已结项':'b-green','运维中':'b-blue','暂停':'b-red'}[s]||'b-gray';
}

/* ---------------- Gantt ---------------- */
function ganttScale(dates){
  let ds=dates.filter(Boolean).map(d=>new Date(d).getTime()).filter(t=>!isNaN(t));
  if(!ds.length){ ds=[TODAY.getTime(), TODAY.getTime()+86400000*60]; }
  let min=Math.min(...ds), max=Math.max(...ds);
  const pad=Math.max((max-min)*0.04, 86400000*5);
  min-=pad; max+=pad; const span=(max-min)||1;
  return {min,max,span,pct:d=>{const t=new Date(d).getTime(); if(isNaN(t))return 0; return Math.max(0,Math.min(100,(t-min)/span*100));}};
}
function ganttTicks(sc){
  const ticks=[]; const days=(sc.max-sc.min)/86400000;
  if(days>100){
    const d=new Date(sc.min); d.setDate(1); d.setHours(0,0,0,0);
    if(d.getTime()<sc.min) d.setMonth(d.getMonth()+1);
    const y0=new Date(sc.min).getFullYear();
    while(d.getTime()<=sc.max){ ticks.push({pct:sc.pct(d),label:(d.getFullYear()!==y0?d.getFullYear()+'/':'')+(d.getMonth()+1)+'月'}); d.setMonth(d.getMonth()+1); }
  }else{
    const d=new Date(sc.min); d.setHours(0,0,0,0); const wd=(d.getDay()+6)%7; d.setDate(d.getDate()+(wd===0?7:7-wd));
    while(d.getTime()<=sc.max){ ticks.push({pct:sc.pct(d),label:(d.getMonth()+1)+'/'+d.getDate()}); d.setDate(d.getDate()+7); }
  }
  if(ticks.length<2) ticks.push({pct:50,label:''});
  return ticks;
}
const gtGrid = ticks => ticks.map(t=>`<span class="gt-grid" style="left:${t.pct}%"></span>`).join('');
const gtHead = ticks => `<div class="gt-row gt-hrow"><div class="gt-label"></div><div class="gt-track">${ticks.map(t=>`<span class="gt-tick" style="left:${t.pct}%">${t.label}</span>`).join('')}</div></div>`;

let ganttExpanded=false;
const GANTT_PREVIEW_LIMIT=20;
function ganttMilestoneText(p,m,point='计划完成节点',inferredStart=''){
  const start=m.planStart?fmt(m.planStart):inferredStart?`${fmt(inferredStart)}（按相邻节点推算）`:'未填写';
  return [`${p.name} · ${m.name||'未命名里程碑'}`,point,`计划开始：${start}`,`计划完成：${m.planDate?fmt(m.planDate):'未填写'}`,`实际完成：${m.actualDate?fmt(m.actualDate):'尚未登记'}`,`状态：${m.status||'未填写'}`].join('\n');
}
function ganttMilestoneNode(p,m,pct,color,{actual=false,combined=false,inferredStart=''}={}){
  const text=ganttMilestoneText(p,m,combined?'计划 / 实际完成节点':actual?'实际完成节点':'计划完成节点',inferredStart);
  return `<button type="button" class="gt-marker${actual?' gt-marker-actual':''}" data-chart-tooltip="${esc(text)}" aria-label="${esc(text)}" style="left:${pct}%;--node-color:${color}"><span class="gt-marker-dot" aria-hidden="true"></span></button>`;
}
function renderGanttOverview(){
  const eligible=visibleProjects().filter(p=>p.startDate&&(p.planEnd||p.actualEnd));
  if(!eligible.length) return `<div class="empty">暂无可绘制的项目（需填写开始/计划完成日期）</div>`;
  const ps=ganttExpanded?eligible:eligible.slice(0,GANTT_PREVIEW_LIMIT);
  const dates=[todayStr()]; ps.forEach(p=>{dates.push(p.startDate,p.actualEnd||p.planEnd); msByProject(p.id).forEach(m=>m.planDate&&dates.push(m.planDate));});
  const sc=ganttScale(dates), ticks=ganttTicks(sc), tp=sc.pct(todayStr());
  let rows=gtHead(ticks);
  ps.forEach(p=>{
    const end=p.actualEnd||p.planEnd, left=sc.pct(p.startDate), w=Math.max(sc.pct(end)-left,1.2);
    const h=projectHealth(p);
    const marks=msByProject(p.id).filter(m=>m.planDate).map(m=>{
      const mc=m.status==='已完成'?'var(--success-text)':m.status==='延期'?'var(--danger-text)':'var(--brand)';
      return ganttMilestoneNode(p,m,sc.pct(m.planDate),mc);
    }).join('');
    const barCls=p.status==='已结项'?'closed':(h.level==='风险'?'late':h.level==='关注'?'soon':'done');
    rows+=`<div class="gt-row clickable" data-open-project="${esc(p.id)}"><div class="gt-label" title="${esc(p.name)}">${esc(p.name)}</div>
      <div class="gt-track">${gtGrid(ticks)}<span class="gt-today" style="left:${tp}%"></span>
      <div class="gt-bar ${barCls}" style="left:${left}%;width:${w}%" title="${esc(p.name)} ${fmt(p.startDate)}~${fmt(end)}"></div>${marks}</div></div>`;
  });
  return `<div class="gantt-summary"><span>展示 ${ps.length} / ${eligible.length} 个项目<span class="gantt-hint"> · 悬停或点击节点查看里程碑</span></span>${eligible.length>GANTT_PREVIEW_LIMIT?`<button type="button" class="btn btn-sm" id="gantt-toggle" data-action="toggle-gantt" aria-expanded="${ganttExpanded}" aria-controls="gantt-overview">${ganttExpanded?'收起至 20 个项目':`展开全部 ${eligible.length} 个项目`}</button>`:''}</div>
    <div class="gantt" id="gantt-overview">${rows}</div>
    <div class="gt-legend">
      <span class="lg"><i class="done" style="background:var(--success-text)"></i>健康</span>
      <span class="lg"><i class="soon" style="background:var(--warning-text)"></i>关注</span>
      <span class="lg"><i class="late" style="background:var(--danger-text)"></i>风险</span>
      <span class="lg"><i style="background:var(--ink3)"></i>已结项</span>
      <span class="lg"><span class="lg-dot" style="background:var(--brand)"></span>里程碑</span>
      <span class="lg"><span class="lg-line"></span>今天</span>
    </div>`;
}
function renderGanttProject(p){
  const ms=msByProject(p.id).filter(m=>m.planDate).sort((a,b)=>a.planDate.localeCompare(b.planDate));
  const dates=[p.startDate,p.actualEnd||p.planEnd,todayStr()]; ms.forEach(m=>{dates.push(m.planStart,m.planDate,m.actualDate);});
  const sc=ganttScale(dates), ticks=ganttTicks(sc), tp=sc.pct(todayStr());
  const pEnd=p.actualEnd||p.planEnd;
  let rows=gtHead(ticks);
  rows+=`<div class="gt-row"><div class="gt-label">项目周期</div><div class="gt-track">${gtGrid(ticks)}<span class="gt-today" style="left:${tp}%"></span>
    <div class="gt-bar" style="left:${sc.pct(p.startDate)}%;width:${Math.max(sc.pct(pEnd)-sc.pct(p.startDate),1.5)}%" title="${fmt(p.startDate)}~${fmt(pEnd)}"></div></div></div>`;
  if(!ms.length) return `<div class="gantt">${rows}</div><div class="muted" style="margin-top:8px;font-size:12px">暂无里程碑，添加后可见阶段甘特条</div>`;
  let prev=p.startDate;
  ms.forEach(m=>{
    const start=m.planStart||prev;
    const left=sc.pct(start), w=Math.max(sc.pct(m.planDate)-left,1.2);
    const col=m.status==='已完成'?'var(--success-text)':m.status==='延期'?'var(--danger-text)':m.status==='进行中'?'var(--brand)':'var(--ink3)';
    const barCls=m.status==='已完成'?'done':m.status==='延期'?'late':m.status==='进行中'?'':'closed';
    const separateActual=!!m.actualDate&&m.actualDate!==m.planDate;
    const planned=ganttMilestoneNode(p,m,sc.pct(m.planDate),col,{combined:m.actualDate===m.planDate,inferredStart:start});
    const actual=separateActual?ganttMilestoneNode(p,m,sc.pct(m.actualDate),col,{actual:true,inferredStart:start}):'';
    rows+=`<div class="gt-row${separateActual?' gt-row-actual':''}"><div class="gt-label" title="${esc(m.name)}">${esc(m.name)}</div><div class="gt-track">${gtGrid(ticks)}<span class="gt-today" style="left:${tp}%"></span>
      <div class="gt-bar ${barCls}" style="left:${left}%;width:${w}%" title="${esc(m.name)} ${fmt(start)}~${fmt(m.planDate)}${m.planStart?'':'（开始按相邻节点推算）'}"></div>
      ${planned}${actual}</div></div>`;
    prev=m.planDate;
  });
  return `<div class="gantt">${rows}</div>
    <div class="gt-legend">
      <span class="lg"><i class="done" style="background:var(--success-text)"></i>已完成</span>
      <span class="lg"><i style="background:var(--brand)"></i>进行中</span>
      <span class="lg"><i class="late" style="background:var(--danger-text)"></i>延期</span>
      <span class="lg"><i style="background:var(--ink3)"></i>未开始</span>
      <span class="lg"><span class="lg-dot gt-legend-actual"></span>实际完成</span>
      <span class="lg"><span class="lg-line"></span>今天</span>
    </div>`;
}

/* ---------------- Charts: 阶段分布 / 人天投入 / 人力负载 / 成本表 ---------------- */
function renderStatusFunnel(){
  const ps=visibleProjects();
  const order=['立项','需求方案','执行交付','验收','已结项','运维中','暂停'];
  const data=order.map((s,i)=>({s,v:ps.filter(p=>p.status===s).length,c:CHART_PALETTE[i%CHART_PALETTE.length]})).filter(d=>d.v>0);
  if(!data.length) return '<div class="empty">暂无项目</div>';
  const total=data.reduce((s,d)=>s+d.v,0);
  const legend=data.map(d=>`<div class="donut-legend-item"><span style="display:inline-flex;align-items:center;gap:8px"><span class="dl-dot" style="background:${d.c}"></span>${d.s}</span><span class="dl-val">${d.v}<span class="muted" style="font-weight:400;margin-left:6px">${Math.round(d.v/total*100)}%</span></span></div>`).join('');
  return `<div class="donut-wrap">${donutChart(data.map(d=>({v:d.v,c:d.c})),150)}<div class="donut-legend" style="flex:1;min-width:180px">${legend}</div></div>`;
}
function renderPersonDayChart(){
  const ps=visibleProjects();
  const data=ps.map(p=>({p,d:pd(tsByProject(p.id).reduce((s,t)=>s+(+t.hours||0),0)),est:+p.estDays||0})).sort((a,b)=>b.d-a.d);
  if(!data.length||!data.some(x=>x.d>0)) return `<div class="empty">暂无工时数据</div>`;
  const max=Math.max(...data.map(x=>Math.max(x.d,x.est)));
  return data.map(({p,d,est})=>{const over=est&&d>est;
    return `<div class="pd-row">
      <span class="pd-label" title="${esc(p.name)}">${esc(p.name)}</span>
      <div class="pd-track">
        <div class="pd-bar${over?' over':''}" style="width:${d/max*100}%"></div>
        ${est?`<span class="pd-est" style="left:${est/max*100}%" title="评估 ${est} 人天"></span>`:''}
      </div>
      <b class="pd-val" style="color:${over?'var(--danger-text)':'var(--ink)'}">${d} / ${est||'—'} 人天</b></div>`;}).join('')
    +`<div class="muted" style="font-size:11px;margin-top:6px">紫条=实际交付人天，竖线=评估人天，珊瑚红数值=已超支</div>`;
}
function renderWorkloadChart(from,to){
  return WorkloadCharts.renderWeekly(WorkloadCharts.weeklyModel({...state,projects:visibleProjects(),from,to}));
}
function renderCostTable(limit){
  let rows=visibleProjects().map(p=>({p,c:projectCost(p)}));
  const sev={'超支':0,'预警':1,'待填报':2,'未评估':3,'正常':4};
  rows.sort((a,b)=>sev[a.c.status]-sev[b.c.status]||b.c.burn-a.c.burn);
  if(limit) rows=rows.slice(0,limit);
  let h=`<div class="tbl-scroll"><table class="tbl"><thead><tr><th>项目</th><th>PM</th><th>进度</th><th>评估人天</th><th>实际人天</th><th>消耗率</th><th>超出人天</th><th>状态</th></tr></thead><tbody>`;
  if(!rows.length) h+=`<tr><td colspan="8"><div class="empty">暂无项目</div></td></tr>`;
  rows.forEach(({p,c})=>{const over=c.status==='超支';
    h+=`<tr class="clickable" data-open-project="${p.id}"><td><b>${esc(p.name)}</b></td><td class="muted">${esc(memberById(p.pmId).name)}</td>
      <td><div style="display:flex;align-items:center;gap:6px"><div class="prog" style="width:46px"><i style="width:${msProgress(p)}%"></i></div><span class="muted num">${msProgress(p)}%</span></div></td>
      <td class="num">${c.estDays||'—'}</td><td class="num" style="color:${over?'var(--danger-text)':'var(--ink)'}">${c.hasHours?c.actualDays:'待填报'}</td>
      <td class="num" style="color:${over?'var(--danger-text)':c.burn>=0.85?'var(--warning-text)':'var(--ink)'}">${c.estDays&&c.hasHours?Math.round(c.burn*100)+'%':'—'}</td>
      <td class="num">${c.hasHours?(c.overDays??'—'):'—'}</td><td><span class="badge ${costBadge(c.status)}">${c.status}</span></td></tr>`;});
  h+=`</tbody></table></div>`;
  return h;
}

/* ---------------- Nav ---------------- */
const TABS = [
  {id:'dash',name:'总览'},
  {id:'projects',name:'项目'},
  {id:'timesheet',name:'工时填报'},
  {id:'comms',name:'客户沟通'},
  {id:'risks',name:'风险'},
  {id:'pay',name:'回款'},
  {id:'ops',name:'运维'},
  {id:'archives',name:'已关闭项目'},
  {id:'settings',name:'设置'},
];
function renderNav(){
  document.getElementById('nav').innerHTML = TABS.map(t=>`<button data-tab="${t.id}" class="${activeTab===t.id?'active':''}">${t.name}</button>`).join('');
}
function renderPMView(){
  const sel=document.getElementById('pmView');
  sel.innerHTML = `<option value="all">部门负责人（全部）</option>` + state.members.filter(m=>/经理/.test(m.role||'')).map(m=>`<option value="${m.id}">${esc(m.name)}（${esc(m.role)}）</option>`).join('');
  sel.value=viewPM;
}

/* ---------------- Router ---------------- */
function go(tab){if(!TABS.some(item=>item.id===tab))return;activeTab=tab;projectDetailId=null;projectOrigin=null;drill=null;render();window.scrollTo(0,0);}
function openProject(id){
 if(!projectById(id))return;
 if(activeTab!=='projects')projectOrigin={tab:activeTab,drill};
 projectDetailId=id;projectSection='delivery';activeTab='projects';render();
 document.getElementById('project-reader-title')?.focus({preventScroll:true});
 window.scrollTo(0,0);
}
function selectProjectSection(id){
 if(!PROJECT_DETAIL_SECTIONS.some(([key])=>key===id))return;
 projectSection=id;render();document.getElementById('project-tab-'+id)?.focus({preventScroll:true});
}
function returnFromProject(){
 const origin=projectOrigin;projectDetailId=null;projectOrigin=null;
 activeTab=origin?.tab||'projects';if(origin?.tab==='drill')drill=origin.drill;render();window.scrollTo(0,0);
}
function render(){
  WorkloadCharts.hideTooltip();
  renderNav(); renderPMView();
  const c=document.getElementById('content');
  if(activeTab==='drill') c.innerHTML=viewDrill();
  else if(activeTab==='dash') c.innerHTML=viewDash();
  else if(activeTab==='projects') c.innerHTML=viewProjects();
  else if(activeTab==='timesheet') c.innerHTML=viewTimesheet();
  else if(activeTab==='comms') c.innerHTML=viewComms();
  else if(activeTab==='risks') c.innerHTML=viewRisks();
  else if(activeTab==='pay') c.innerHTML=viewPayments();
  else if(activeTab==='ops') c.innerHTML=viewOps();
  else if(activeTab==='archives') c.innerHTML=viewArchives();
  else if(activeTab==='settings') c.innerHTML=viewSettings();
  bindNav();
  enhanceClamp();
  renderSaveNotice();
  document.querySelectorAll("[data-action]").forEach(b=>{if(isWriteAction(b.dataset.action)){b.disabled=!canDo(b.dataset.action,b.dataset.id,b.dataset.pid)||b.dataset.recordReadonly==='true';b.title=b.disabled?(closedActionProject(b.dataset.action,b.dataset.id,b.dataset.pid)?"项目已关闭留档，请由负责人重新打开后修改":READ_ONLY_UI?"只读模式":"当前身份或保存状态不允许此操作"):"";}});
  document.querySelectorAll("#barPM,#dashPM").forEach(el=>{if(currentUser?.role!=="owner")el.closest("label")?el.closest("label").hidden=true:el.hidden=true;});
}
function bindNav(){
  document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>go(b.dataset.tab));
}
/* 并排卡片：内容超高时自动包裹并加"展开/收起"按钮 */
function enhanceClamp(){
  document.querySelectorAll('.grid.two > div > .card').forEach(card=>{
    if(card.querySelector(':scope > .clamp-body')) return;
    card.innerHTML='<div class="clamp-body">'+card.innerHTML+'</div>';
    const body=card.firstElementChild;
    if(body && body.scrollHeight>380){
      card.classList.add('clamped');
      const btn=document.createElement('button');
      btn.className='expand-btn'; btn.type='button';
      btn.innerHTML='展开全部 <span class="chev">▾</span>';
      card.appendChild(btn);
    }
  });
}
document.addEventListener('click',e=>{
  const b=(e.target&&e.target.closest)?e.target.closest('.expand-btn'):null;
  if(!b) return;
  const card=b.closest('.card'); if(!card) return;
  const open=card.classList.toggle('open');
  b.innerHTML=open?'收起 <span class="chev">▾</span>':'展开全部 <span class="chev">▾</span>';
});

/* ---------------- View: Dashboard ---------------- */
const DASH_SECTIONS=[['g1','整体态势'],['g2','交付与进度'],['g3','经营与回款'],['g4','风险·客户·运维'],['daily','每日分析']];
let dashSection='g1';
function selectDashSection(id){
  if(activeTab!=='dash'||!DASH_SECTIONS.some(([key])=>key===id))return;
  if(dashSection!==id){dashSection=id;render();}
  document.getElementById('dash-tab-'+id)?.focus({preventScroll:true});
}
const groupOpen=(id,icon,title,sub)=>`<section class="dash-group" id="${id}" role="tabpanel" aria-labelledby="dash-tab-${id}" tabindex="0">`;
const groupClose=`</section>`;
function milestoneWarn(){
  const inR=m=>m.planDate&&m.planDate>=dashFrom&&m.planDate<=dashTo;
  const od=state.milestones.filter(m=>visibleIds().has(m.projectId)&&m.status!=='已完成'&&inR(m)&&m.planDate<todayStr()).sort((a,b)=>a.planDate.localeCompare(b.planDate));
  const up=state.milestones.filter(m=>visibleIds().has(m.projectId)&&m.status!=='已完成'&&inR(m)&&m.planDate>=todayStr()).sort((a,b)=>a.planDate.localeCompare(b.planDate));
  if(!od.length&&!up.length)return '<div class="empty">近期无预警里程碑</div>';
  let h='';
  od.slice(0,5).forEach(m=>{const p=projectById(m.projectId);h+=`<div class="li"><span class="badge b-red">延期${daysBetween(m.planDate,todayStr())}天</span><div class="li-body"><div class="li-title">${esc(m.name)}</div><div class="li-meta"><span>${esc(p?p.name:'')}</span><span>${fmt(m.planDate)}</span></div></div></div>`;});
  up.slice(0,5).forEach(m=>{const p=projectById(m.projectId);h+=`<div class="li"><span class="badge b-amber">${daysBetween(todayStr(),m.planDate)}天后</span><div class="li-body"><div class="li-title">${esc(m.name)}</div><div class="li-meta"><span>${esc(p?p.name:'')}</span><span>${fmt(m.planDate)}</span></div></div></div>`;});
  return h;
}
function memberLoadList(){
  const wd=weekdaysBetween(dashFrom,dashTo);
  let h='';state.members.filter(m=>viewPM==='all'||m.id===viewPM).forEach(m=>{
    const ts=state.timesheets.filter(t=>countsAsDelivery(t)&&visibleIds().has(t.projectId)&&t.memberId===m.id&&t.date>=dashFrom&&t.date<=dashTo&&visibleIds().has(t.projectId));
    const total=ts.reduce((s,t)=>s+(+t.hours||0),0);
    const avg=Math.round(total/wd*10)/10;
    const projN=visibleProjects().filter(pp=>pp.pmId===m.id&&pp.status!=='已结项').length;
    const pct=Math.min(avg/8*100,100);const col=avg>8?'var(--danger-text)':avg>6?'var(--warning-text)':'var(--success-text)';
    h+=`<div class="li"><span class="avatar" style="background:${m.color}">${esc(m.name[0])}</span><div class="li-body"><div class="li-title">${esc(m.name)} <span class="muted" style="font-weight:400">· ${projN}个在管</span></div><div style="display:flex;align-items:center;gap:10px;margin-top:5px"><div class="prog"><i style="width:${pct}%;background:${CHART_PALETTE[0]}"></i></div><span class="num" style="color:${col}">${avg}h/天</span><span class="muted">${pd(total)}人天</span></div></div></div>`;});
  return h||'<div class="empty">暂无</div>';
}
function payMini(){
 const severity=a=>a.risk==='逾期'?2:a.unverified?1:0;
 const rows=payAggList().filter(a=>a.contract>0||a.collected>0).sort((a,b)=>severity(b)-severity(a)||b.overdue-a.overdue);
 if(!rows.length)return '<div class="empty">暂无合同或回款数据</div>';
 const overdue=rows.filter(a=>a.risk==='逾期').length,pending=rows.filter(a=>a.unverified).length;
 let h=`<div class="pay-sum"><span class="badge ${overdue?'b-red':'b-gray'}">逾期 ${overdue} 个 · 回款资料待补 ${pending} 个</span></div>`;
 for(const a of rows.slice(0,12)){const label=a.risk==='逾期'?'逾期未收齐':a.noPlan?'待补回款计划':a.unverified?'回款待核实':a.due<=0?'已收齐':'计划内待回';h+=`<div class="pay-row clickable" data-open-project="${a.p.id}"><div class="pr-main"><div class="pr-name">${esc(a.p.client)} · ${esc(a.p.name)}</div><div class="pr-meta">${esc(memberById(a.p.pmId).name)} · 合同 ¥${a.contract.toLocaleString()}</div></div><div class="pr-bar"><div class="prog"><i style="width:${Math.min(100,Math.round(a.rate*100))}%"></i></div><span class="pr-rate">${a.unverified?'待核实':Math.round(a.rate*100)+'%'}</span></div><div class="pr-due"><b style="color:${a.overdue>0?'var(--danger-text)':'var(--text-body)'}">${a.overdue>0?'逾期 ¥'+a.overdue.toLocaleString():a.unverified?'回款资料待补':'计划未回 ¥'+Math.max(0,a.due).toLocaleString()}</b><span class="badge ${a.overdue?'b-red':'b-gray'}">${label}</span></div></div>`;}return h;
}
function riskTop(){
  const open=state.risks.filter(r=>visibleIds().has(r.projectId)&&r.status==='开放');
  const top=open.map(r=>({r,p:projectById(r.projectId),lv:riskLevel(r)})).sort((a,b)=>b.lv.score-a.lv.score).slice(0,6);
  if(!top.length)return '<div class="empty">暂无开放风险</div>';
  return top.map(x=>`<div class="li"><span class="badge ${x.lv.lv==='高'?'b-red':x.lv.lv==='中'?'b-amber':'b-gray'}">${x.lv.lv}</span><div class="li-body"><div class="li-title">${esc(x.r.desc)}</div><div class="li-meta"><span>${esc(x.p?x.p.name:'')}</span><span>${esc(memberById(x.r.ownerId).name)}</span></div></div></div>`).join('');
}
function custMini(){
  const rows=visibleProjects().filter(p=>p.customerIssue);
  if(!rows.length)return '<div class="empty">暂无客户问题登记</div>';
  return rows.map(p=>{const ci=p.customerIssue;return `<div class="li"><span class="badge ${ci.file?'b-green':'b-red'}">${ci.file?'已确认':'缺文件'}</span><div class="li-body"><div class="li-title">${esc(p.name)}</div><div class="li-meta"><span>${esc(ci.type)}</span><span>${esc(memberById(p.pmId).name)}</span></div></div></div>`;}).join('');
}
function opsMini(){
  const scoped=dashboardScopeActive()&&(dashboardFilters.from||dashboardFilters.to||dashboardFilters.projectId!=='all'||searchQ);
  const list=(state.ops||[]).filter(o=>o.projectId?visibleIds().has(o.projectId):viewPM==='all'&&!scoped);
  const L=o=>daysBetween(todayStr(),o.expiry);
  const over=list.filter(o=>o.expiry&&L(o)<0).sort((a,b)=>L(a)-L(b));
  const soon=list.filter(o=>o.expiry&&L(o)>=0&&L(o)<=30).sort((a,b)=>L(a)-L(b));
  if(!over.length&&!soon.length)return '<div class="empty">近期无超期/临期运维</div>';
  let h='';
  over.slice(0,4).forEach(o=>{h+=`<div class="li"><span class="badge b-red">超期${-L(o)}天</span><div class="li-body"><div class="li-title">${esc(o.client)}</div><div class="li-meta"><span>${esc(o.name)}</span><span>${fmt(o.expiry)}</span></div></div></div>`;});
  soon.slice(0,4).forEach(o=>{h+=`<div class="li"><span class="badge b-amber">${L(o)}天后</span><div class="li-body"><div class="li-title">${esc(o.client)}</div><div class="li-meta"><span>${esc(o.name)}</span><span>${fmt(o.expiry)}</span></div></div></div>`;});
  return h;
}
function viewDash(){
  const ps=visibleProjects();
  const withIssues=ps.map(p=>({p,iss:projectIssues(p)}));
  const hasHigh=x=>x.iss.some(i=>i.sev==='high');
  const problem=withIssues.filter(x=>x.iss.length).sort((a,b)=>(hasHigh(b)?1:0)-(hasHigh(a)?1:0)||b.iss.length-a.iss.length);
  const normal=withIssues.filter(x=>!x.iss.length);
  const progN=withIssues.filter(x=>x.iss.some(i=>['里程碑延期','项目超期'].includes(i.tag))).length;
  const bizN=withIssues.filter(x=>x.iss.some(i=>['未补签','零回款','应收逾期'].includes(i.tag))).length;
  const opsN=withIssues.filter(x=>x.iss.some(i=>['运维超期','运维临期'].includes(i.tag))).length;
  const custN=withIssues.filter(x=>x.iss.some(i=>i.tag==='客户问题')).length;
  const noFileN=withIssues.filter(x=>x.iss.some(i=>i.tag==='缺确认文件')).length;

  let html=dashSection==='daily'
    ?pageHead('项目经理每日分析','按天查看经理本人和负责项目的团队投入','<button class="btn btn-primary" data-action="new-ts">填报工时</button>')
    :pageHead('总览看板',`交付、投入与待处理事项 · 数据截至 ${todayStr()}`);
  if(dashSection!=='daily'){
   const choices=dashboardProjectChoices(),selected=dashboardFilters.projectId,filtered=dashboardFilters.from||dashboardFilters.to||selected!=='all'||searchQ;
   html+=`<div class="filter-bar dashboard-filters">${projectManagerSwitch()}<div class="dashboard-filter-controls"><div class="filter-field dashboard-period"><label for="dashboard-from">时间周期</label><input type="date" id="dashboard-from" aria-label="项目周期开始日期" aria-describedby="dashboard-filter-scope" value="${dashboardFilters.from}" ${dashboardFilters.to?`max="${dashboardFilters.to}"`:''}><span class="muted">至</span><input type="date" id="dashboard-to" aria-label="项目周期结束日期" aria-describedby="dashboard-filter-scope" value="${dashboardFilters.to}" ${dashboardFilters.from?`min="${dashboardFilters.from}"`:''}></div><label class="filter-field dashboard-project" for="dashboard-project">项目<select id="dashboard-project"><option value="all" ${selected==='all'?'selected':''}>全部项目</option>${selected!=='all'&&!choices.some(p=>p.value===selected)?`<option value="${esc(selected)}" selected>该项目当前不可用，请重新选择</option>`:''}${choices.map(p=>`<option value="${esc(p.value)}" ${selected===p.value?'selected':''}>${esc(p.label)}</option>`).join('')}</select></label><input class="filter-search" id="dashSearch" aria-label="搜索项目或客户" placeholder="搜索项目 / 客户" value="${esc(searchQ)}"><span class="filter-count">${ps.length} 个项目</span>${filtered?'<button class="btn btn-sm" data-action="reset-dashboard-filters">重置筛选</button>':''}</div><p class="dashboard-filter-scope" id="dashboard-filter-scope">按项目计划周期筛选；实际与预计均为项目累计人天。未填日期时不限制项目周期；完全缺少计划日期的项目不纳入时间筛选。</p></div>`;
  }
  html+=`<div class="dash-nav" role="tablist" aria-label="总览分区">`+DASH_SECTIONS.map(([id,label])=>`<button type="button" class="dash-tab" id="dash-tab-${id}" role="tab" aria-controls="${id}" aria-selected="${dashSection===id}" tabindex="${dashSection===id?'0':'-1'}" data-dash-tab="${id}">${label}</button>`).join('')+`</div>`;

  // 整体态势
  if(dashSection==='g1'){
  html+=groupOpen('g1','','整体态势','');
  const costs=ps.map(p=>({p,c:projectCost(p)})),recorded=costs.filter(x=>x.c.hasHours),estimated=costs.filter(x=>x.c.estDays!=null);
  const allHours=ps.reduce((n,p)=>n+tsByProject(p.id).reduce((v,t)=>v+num(t.hours),0),0),estimatedDays=estimated.reduce((n,x)=>n+x.c.estDays,0);
  html+=summaryStrip([{label:'待处理项目',value:problem.length,unit:'个',tone:problem.length?'tone-warn':'',note:`其中 ${problem.filter(hasHigh).length} 个有高优先级事项`},{label:'已录实际投入',value:recorded.length?pd(allHours):'待填报',unit:recorded.length?'人天':'',note:`${recorded.length} / ${ps.length} 个项目已有工时`},{label:'已评估投入',value:estimated.length?Math.round(estimatedDays*10000)/10000:'待评估',unit:estimated.length?'人天':'',note:`${ps.length-estimated.length} 个项目评估待补`},{label:'当前项目',value:ps.length,unit:'个',note:'关闭留档项目不参与统计'}],'dashboard-metrics');
  html+='<div class="issue-categories" aria-label="问题分类">'+[['prog','进度',progN],['biz','商务',bizN],['ops','运维',opsN],['cust','客户',custN]].map(([key,label,n])=>`<button class="btn btn-sm" data-drill="${key}">${label} <strong>${n}</strong></button>`).join('')+`<button class="btn btn-sm" data-drill="normal">暂无已登记问题 <strong>${normal.length}</strong></button></div>`;
  html+='<div class="dashboard-overview"><section class="dashboard-problems"><div class="section-h"><h3>优先处理</h3><button class="btn btn-sm" data-drill="problem">查看全部 '+problem.length+' 个</button></div><div class="card problem-list">';
  if(!problem.length)html+='<div class="empty">当前筛选下暂无已登记问题，仍需持续补充项目记录。</div>';
  else for(const {p,iss} of problem.slice(0,5)){html+=`<button type="button" class="problem-row" data-open-project="${esc(p.id)}"><span class="problem-row-main"><strong>${esc(p.name)}</strong><span class="project-list-meta">${esc(p.client)} · ${esc(memberById(p.pmId).name)}</span><span class="problem-tags">${iss.slice(0,3).map(i=>`<span class="badge ${i.sev==='high'?'b-red':'b-amber'}">${esc(i.tag)}</span>`).join('')}</span><span class="problem-summary">${esc(iss[0]?.txt||'')}</span></span><span class="problem-count">${iss.length}<small>项</small></span></button>`;}
  html+='</div></section><section class="dashboard-effort"><div class="section-h"><h3>实际与预计投入</h3><span class="tag">项目累计 · 人天</span></div><div class="card"><div class="effort-legend"><span class="actual">实际</span><span class="planned">预计</span><span class="overrun">超出预计</span></div>';
  if(!costs.length)html+='<div class="empty">暂无项目投入数据</div>';
  for(const {p,c} of costs.slice().sort((a,b)=>b.c.overDays-a.c.overDays).slice(0,5)){
    const max=Math.max(c.actualDays||0,c.estDays||0,1),isOver=c.hasHours&&c.estDays!=null&&c.overDays>0,withinDays=isOver?c.estDays:c.actualDays;
    html+=`<button type="button" class="effort-row" data-open-project="${esc(p.id)}"><span class="effort-values"><strong>${esc(p.name)}</strong><span class="effort-comparison"><span><span${isOver?' class="effort-over-value"':''}>${c.hasHours?c.actualDays:'待填报'}</span> <span class="muted">/ ${c.estDays??'待评估'}</span></span>${isOver?`<span class="effort-over-note">超出 ${c.overDays} 人天</span>`:''}</span></span>${c.hasHours||c.estDays!=null?`<span class="effort-track" aria-label="实际 ${c.hasHours?c.actualDays:'待填报'}，预计 ${c.estDays??'待评估'} 人天${isOver?`，超出 ${c.overDays} 人天`:''}">${c.estDays!=null?`<i class="effort-planned" style="width:${c.estDays/max*100}%" aria-hidden="true"></i>`:''}${c.hasHours?`<i class="effort-actual" style="width:${withinDays/max*100}%" aria-hidden="true"></i>`:''}${isOver?`<i class="effort-overrun" style="left:${c.estDays/max*100}%;width:${c.overDays/max*100}%" aria-hidden="true"></i>`:''}</span>`:'<span class="muted">投入资料待补</span>'}</button>`;
  }
  html+='<p class="panel-note">依据已录工时与当前评估；未填报不代表零投入。</p></div></section></div>'+groupClose;
  }

  // 交付与进度
  if(dashSection==='g2'){
  html+=groupOpen('g2','','交付与进度','甘特 · 里程碑 · 人力负载');
  html+=`<div class="section-h"><h3>项目甘特图</h3><span class="tag">项目完整周期 · 点击查看项目</span></div><div class="card">${renderGanttOverview()}</div>`;
  const lastLoadWeek=weekStart(new Date(dashTo)),firstLoadWeek=new Date(Math.max(weekStart(new Date(dashFrom)).getTime(),addDays(lastLoadWeek,-25*7).getTime()));
  html+=`<div class="filter-bar"><div class="filter-field filter-dates"><label for="dashFrom">预警与负载区间</label><input type="date" id="dashFrom" aria-label="开始日期" aria-describedby="dash-range-scope" value="${dashFrom}"><span class="muted">至</span><input type="date" id="dashTo" aria-label="结束日期" aria-describedby="dash-range-scope" value="${dashTo}"></div></div><p class="panel-note" id="dash-range-scope">里程碑按计划完成日筛选，成员工时按所选起止日汇总。人力负载按覆盖的完整自然周汇总，最多显示最近 26 周；甘特图和人天投入分布展示项目全周期。</p>`;
  html+=`<div class="section-h"><h3>人力负载 · 每周投入</h3><span class="tag">整周 ${fmt(firstLoadWeek)} ~ ${fmt(addDays(lastLoadWeek,6))}</span></div><div class="card">${renderWorkloadChart(dashFrom,dashTo)}</div><div class="section-h"><h3>里程碑预警</h3><span class="tag">计划完成日 ${dashFrom} ~ ${dashTo}</span></div><div class="card">${milestoneWarn()}</div>`;
  html+=`<div class="grid two">
    <div><div class="section-h"><h3>人天投入分布</h3><span class="tag">项目累计实际 / 当前评估</span></div><div class="card">${renderPersonDayChart()}</div></div>
    <div><div class="section-h"><h3>成员负载</h3><span class="tag">工时 ${dashFrom} ~ ${dashTo}</span></div><div class="card">${memberLoadList()}<p class="panel-note">工时按所选区间统计；在管项目数为当前数量。</p></div></div>
  </div>`;
  html+=groupClose;
  }

  // 经营与回款
  if(dashSection==='g3'){
  html+=groupOpen('g3','','经营与回款','人天 · 回款 · 项目盘子');
  html+=`<div class="grid two">
    <div><div class="section-h"><h3>人天投入</h3><span class="tag">不健康优先</span><div style="flex:1"></div><button class="btn btn-sm" data-action="toggle-cost">${costExpanded?'收起':'展开全部'}</button></div><div class="card cost-summary-card">${renderCostTable(costExpanded?0:5)}</div></div>
    <div><div class="section-h"><h3>回款概览</h3><div style="flex:1"></div><button class="btn btn-sm" data-tab="pay">进回款页 ›</button></div><div class="card">${payMini()}</div></div>
  </div>`;
  html+=`<div class="section-h"><h3>项目阶段分布</h3></div><div class="card">${renderStatusFunnel()}</div>`;
  html+=groupClose;
  }

  // 风险·客户·运维
  if(dashSection==='g4'){
  html+=groupOpen('g4','','风险 · 客户 · 运维','需要您介入的事项');
  html+=`<div class="grid two">
    <div><div class="section-h"><h3>高优先级风险</h3></div><div class="card">${riskTop()}</div></div>
    <div><div class="section-h"><h3>客户问题与责任确认</h3><div style="flex:1"></div><button class="btn btn-sm" data-drill="cust">全部 ${custN} ›</button></div><div class="card">${custMini()}</div></div>
  </div>`;
  html+=`<div class="section-h"><h3>运维到期</h3><div style="flex:1"></div><button class="btn btn-sm" data-tab="ops">进运维页 ›</button></div><div class="card">${opsMini()}</div>`;
  html+=groupClose;
  }
  if(dashSection==='daily')html+=groupOpen('daily')+viewDailyTimesheet()+groupClose;
  // 未选分区仅保留无障碍关联节点，不渲染图表，避免隐藏内容参与高度测量。
  html+=DASH_SECTIONS.filter(([id])=>id!==dashSection).map(([id])=>`<div id="${id}" role="tabpanel" aria-labelledby="dash-tab-${id}" hidden></div>`).join('');
  return html;
}

/* ---------------- View: 指标卡下钻清单 ---------------- */
const DRILL_MAP={
  problem:{t:'有问题项目',f:x=>x.iss.length>0},
  normal:{t:'正常项目',f:x=>x.iss.length===0},
  prog:{t:'进度问题项目',f:x=>x.iss.some(i=>['里程碑延期','项目超期'].includes(i.tag))},
  biz:{t:'商务问题项目',f:x=>x.iss.some(i=>['未补签','零回款','应收逾期'].includes(i.tag))},
  ops:{t:'运维问题项目',f:x=>x.iss.some(i=>['运维超期','运维临期'].includes(i.tag))},
  cust:{t:'客户问题项目',f:x=>x.iss.some(i=>i.tag==='客户问题')},
  nofile:{t:'缺客户确认文件',f:x=>x.iss.some(i=>i.tag==='缺确认文件')}
};
function viewDrill(){
  const cfg=DRILL_MAP[drill]||DRILL_MAP.problem;
  const rows=visibleProjects().map(p=>({p,iss:projectIssues(p)})).filter(cfg.f)
    .sort((a,b)=>b.iss.length-a.iss.length);
  let html=`<button class="back btn btn-sm" data-action="back-dash">返回总览</button>`;
  html+=pageHead(cfg.t,`共 ${rows.length} 个项目 · 点击查看详情`);
  html+=`<div class="card tbl-scroll"><table class="tbl"><thead><tr><th>项目 / 客户</th><th>PM</th><th>阶段</th><th>问题标签</th><th>健康度</th></tr></thead><tbody>`;
  if(!rows.length) html+=`<tr><td colspan="5"><div class="empty">当前视角下暂无此类项目</div></td></tr>`;
  rows.forEach(({p,iss})=>{const h=projectHealth(p);
    html+=`<tr class="clickable" data-open-project="${p.id}"><td><b>${esc(p.name)}</b><div class="muted" style="font-size:12px">${esc(p.client)}</div></td>
      <td>${esc(memberById(p.pmId).name)}</td><td><span class="badge ${statusColor(p.status)}">${p.status}</span></td>
      <td>${iss.length?iss.map(i=>`<span class="badge ${i.sev==='high'?'b-red':'b-amber'}" style="margin:1px 3px 1px 0">${i.tag}</span>`).join(''):'<span class="badge b-green">无</span>'}</td>
      <td>${healthBadge(h)}</td></tr>`;});
  html+=`</tbody></table></div>`;
  return html;
}

/* ---------------- View: Projects ---------------- */
function projectRenewals(p){
 return opsByProject(p.id).map(o=>{
  const stamp=Date.parse(o.expiry+'T00:00:00Z');
  const valid=/^\d{4}-\d{2}-\d{2}$/.test(o.expiry||'')&&Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===o.expiry;
  const expiry=valid?o.expiry:'',left=expiry?daysBetween(todayStr(),expiry):null;
  const reminder=expiry?new Date(Date.parse(expiry+'T00:00:00Z')-30*86400000).toISOString().slice(0,10):'';
  const status=p.closed?'已关闭 · 不再提醒':left==null?'到期日待补':left<0?'已到期 · 核对续签':left===0?'今天到期 · 跟进续签':left<=30?`${left} 天后到期 · 跟进续签`:'尚未到提醒时间';
  return {id:o.id,name:o.name||'未命名服务',expiry,reminder,left,status,tone:p.closed?'':left!=null&&left<0?'tone-danger':left==null||left<=30?'tone-warn':'',active:!p.closed&&left!=null&&left<=30};
 }).sort((a,b)=>(a.expiry||'9999').localeCompare(b.expiry||'9999')||a.name.localeCompare(b.name));
}
function projectRenewalHint(p){
 if(p.closed)return '';
 const rows=projectRenewals(p),due=rows.filter(r=>r.active),dated=rows.find(r=>r.expiry),missing=rows.filter(r=>!r.expiry).length;
 const text=due.length?`续签提醒 ${due.length} 项 · ${due[0].expiry} 服务到期`:dated?`服务到期 ${dated.expiry}`:'服务到期日待补';
 return `<span class="project-list-meta renewal-hint ${due.length?'tone-warn':''}">${esc(text)}${dated&&missing?` · ${missing} 项日期待补`:''}</span>`;
}
function projectRenewalPanel(p){
 const rows=projectRenewals(p);
 let html='<section class="project-renewal" aria-label="合同续签提醒"><div class="section-h"><h3>合同续签提醒</h3><span class="tag">按运维 / 服务到期日 · 提前 30 天</span></div>';
 if(!rows.length)return html+`<div class="renewal-empty"><span>尚未登记服务到期日，补充后显示续签提醒。</span>${p.closed?'':`<button class="btn btn-sm" data-action="new-ops" data-pid="${esc(p.id)}">登记服务期限</button>`}</div></section>`;
 html+='<div class="renewal-list">'+rows.map(r=>`<div class="renewal-row"><div class="renewal-service"><strong>${esc(r.name)}</strong><span class="${r.tone}">${esc(r.status)}</span></div><div class="renewal-date"><span>服务到期</span><strong>${esc(r.expiry||'待补充')}</strong></div><div class="renewal-date"><span>开始提醒</span><strong>${esc(r.reminder||'待补充')}</strong></div>${p.closed?'':`<button class="btn btn-sm" data-action="edit-ops" data-id="${esc(r.id)}" aria-label="维护服务期限：${esc(r.name)}">维护日期</button>`}</div>`).join('')+'</div><p class="renewal-note">完成续签后，请核对并更新对应服务的到期日；到期记录不代表尚未续签。</p>';
 return html+'</section>';
}
let projFilter='全部';
function viewProjects(){
 const ps=visibleProjects(),arch=archivedProjects();
 const counts={'全部':ps.length};PROJECT_STATUS.forEach(stage=>counts[stage]=ps.filter(p=>p.status===stage).length);
 const list=projFilter==='全部'?ps:ps.filter(p=>p.status===projFilter);
 const selected=list.find(p=>p.id===projectDetailId)||(projectOrigin?projectById(projectDetailId):null)||list[0];
 const outside=selected&&!list.some(p=>p.id===selected.id);
 const shown=outside?[selected,...list]:list;
 let html=pageHead('项目台账',`${ps.length} 个项目参与统计 · ${arch.length} 个已关闭留档`, '<button class="btn" data-action="plan-template">下载计划模板</button><button class="btn btn-primary" data-action="new-project">新建项目</button>');
 html+=filterBar({ph:'搜索项目 / 客户',count:list.length+' 个项目',pmButtons:true});
 html+='<div class="pill-tabs project-stage-tabs" aria-label="项目阶段筛选">'+['全部',...PROJECT_STATUS].map(stage=>`<button type="button" class="pill ${projFilter===stage?'active':''}" aria-pressed="${projFilter===stage}" data-pfilter="${stage}">${stage} <span>${counts[stage]||0}</span></button>`).join('')+'</div>';
 html+=`<div class="project-workspace ${projectDetailId&&selected?'has-detail':''}"><aside class="project-index" aria-label="项目列表"><div class="project-index-head"><h2>项目</h2><span>${list.length}</span></div><div class="project-list">`;
 if(!shown.length)html+='<div class="empty">当前筛选下暂无项目</div>';
 for(const p of shown){const h=projectHealth(p),c=projectCost(p),issues=projectIssues(p);html+=`<button type="button" class="project-list-item ${selected?.id===p.id?'is-selected':''}" data-open-project="${esc(p.id)}" aria-pressed="${selected?.id===p.id}"><span class="project-list-name">${esc(p.name)}</span><span class="project-list-meta">${esc(p.client)} · ${esc(memberById(p.pmId).name)}</span><span class="project-list-meta"><span class="badge ${statusColor(p.status)}">${esc(p.status)}</span>${p.closed?'<span class="badge b-gray">已关闭留档</span>':healthBadge(h)}${outside&&p.id===selected.id?'<span class="badge b-gray">当前查看 · 筛选外</span>':''}</span><span class="project-list-metrics"><span>实际 ${c.hasHours?c.actualDays+' 人天':'待填报'}</span><span>预计 ${c.estDays==null?'待评估':c.estDays+' 人天'}</span></span>${projectRenewalHint(p)}${issues.length?`<span class="project-list-meta">${issues.slice(0,2).map(x=>`<span class="badge ${x.sev==='high'?'b-red':'b-amber'}">${esc(x.tag)}</span>`).join('')}${issues.length>2?`<span class="muted">+${issues.length-2}</span>`:''}</span>`:''}</button>`;}
 html+='</div></aside><article class="project-reader" aria-label="项目详情">';
 if(selected){const sourceTitle={dash:'总览',drill:'问题清单',archives:'已关闭项目',pay:'回款',ops:'运维',timesheet:'工时',comms:'沟通',risks:'风险'}[projectOrigin?.tab];html+=`<div class="project-reader-toolbar"><button type="button" class="btn btn-sm mobile-project-back" data-action="back-projects">返回项目列表</button>${sourceTitle?`<button type="button" class="btn btn-sm project-source-back" data-action="back-project-source">返回${sourceTitle}</button>`:''}</div>`+viewProjectDetail(selected.id);}
 else html+='<div class="empty project-empty">选择一个项目查看投入、交付进度和待处理事项</div>';
 return html+'</article></div>';
}

function projectDeadline(p){
 const plan=p.planEnd,actual=p.actualEnd;
 if(actual&&actual>todayStr())return {label:'实际完成日期',value:'待核实',note:`所填 ${fmt(actual)} 晚于今天，请核对`,tone:'tone-warn'};
 if(actual){const delta=plan?daysBetween(plan,actual):null;return {label:'实际完成日期',value:fmt(actual),note:plan?`计划 ${fmt(plan)} · ${delta>0?'晚于计划 '+delta+' 天':delta<0?'提前 '+(-delta)+' 天':'按期完成'}`:'计划完成日期待补',tone:delta>0?'tone-warn':''};}
 const ended=projectDeliveryEnded(p);
 if(ended)return {label:'计划完成日期',value:plan?fmt(plan):'待补充',note:p.closed?'已关闭留档 · 停止倒计时':`${p.status==='运维中'?'已转运维':'已结项'} · 实际完成日期待补`,tone:''};
 if(!plan)return {label:'计划完成日期',value:'待补充',note:'尚未设置项目完成日期',tone:'tone-warn'};
 const remaining=daysBetween(todayStr(),plan);
 return {label:'计划完成日期',value:fmt(plan),note:remaining<0?`已延期 ${-remaining} 天`:remaining===0?'今天计划完成':`距计划完成 ${remaining} 天`,tone:remaining<0?'tone-danger':remaining<=7?'tone-warn':''};
}
function projectOutstanding(p){
 const ps=paysByProject(p.id),round=v=>Math.round((v+Number.EPSILON)*100)/100,currency=v=>'¥'+round(v).toLocaleString('zh-CN',{maximumFractionDigits:2});
 const contract=p.contractAmount!=null?num(p.contractAmount):p.prodAmt!=null&&p.devAmt!=null?round(num(p.prodAmt)+num(p.devAmt)):null;
 const collected=round(ps.reduce((sum,x)=>sum+(x.received==null?0:num(x.received)),0));
 if(contract==null)return {label:'未回款金额',value:'待补录',note:`合同金额待补 · 已录回款 ${currency(collected)}`,tone:'outstanding-metric'};
 if(ps.some(x=>x.received==null))return {label:'未回款金额',value:'待核实',note:`实收金额未填完整 · 已录回款 ${currency(collected)}`,tone:'outstanding-metric'};
 if(!ps.length)return {label:'未回款金额',value:'待核实',note:`合同参考余额 ${currency(contract)} · 暂无回款记录`,tone:'outstanding-metric'};
 const balance=round(contract-collected),overdue=round(ps.filter(x=>x.receivable!=null&&x.receivableDate&&x.receivableDate<todayStr()&&num(x.received)<num(x.receivable)).reduce((sum,x)=>sum+num(x.receivable)-num(x.received),0));
 const note=[];
 if(balance<0)note.push(`已录回款超合同 ${currency(-balance)}，请核对`);
 else note.push('合同金额 − 已录回款');
 if(ps.some(x=>x.receivable==null))note.push('分期资料待补，待核实');
 if(overdue>0)note.push(overdue>Math.max(0,balance)?`已登记分期逾期 ${currency(overdue)} · 与合同余额不一致，请核对`:`其中逾期 ${currency(overdue)}`);
 return {label:'未回款金额',value:currency(Math.max(0,balance)),note:note.join(' · '),tone:'outstanding-metric',noteParts:note.map((text,i)=>({text,danger:overdue>0&&i===note.length-1}))};
}
function viewProjectDetail(id=projectDetailId){
 const p=projectById(id);if(!p)return '<div class="empty">项目记录不存在或不在可见范围内</div>';
 const h=projectHealth(p),cst=projectCost(p),ms=msByProject(p.id).sort((a,b)=>a.planDate.localeCompare(b.planDate));
 const rs=risksByProject(p.id),cs=commsByProject(p.id),ts=tsByProject(p.id),issues=projectIssues(p);
 const totalH=ts.reduce((n,t)=>n+(+t.hours||0),0),deadline=projectDeadline(p),panels={workload:viewWorkload(p),delivery:'',business:'',customer:'',analysis:''};
 const effortNote=!cst.hasHours?'暂无已录工时 · PM 与开发合计':cst.estDays==null?`累计 ${totalH} 小时 · 预计人天待评估`:`${cst.overDays>0?'超出 '+cst.overDays+' 人天':cst.remainDays===0?'已用完预计人天':'剩余 '+cst.remainDays+' 人天'} · 已录 ${totalH} 小时`;
 let html=p.closed?`<div class="insight warn"><div class="it">已关闭留档 · ${esc(p.closed.type||'')}</div><div class="id">${fmt(p.closed.date||'')} · ${esc(p.closed.reason||'')} · 不参与日常统计。留档只读，需要修改时由负责人先重新打开。</div></div>`:'';
 html+=`<header class="project-detail-head"><div class="page-heading"><h2 id="project-reader-title" class="project-detail-title" tabindex="-1">${esc(p.name)}</h2><p class="page-sub">${esc(p.client)} · ${esc(memberById(p.pmId).name)} 负责</p><div class="project-detail-status">${healthBadge(h)}<span class="badge ${statusColor(p.status)}">${esc(p.status)}</span>${workloadBadge(p)}</div></div><div class="page-actions"><button class="btn btn-sm" data-action="edit-project" data-id="${p.id}">编辑项目</button>${p.closed?`<button class="btn btn-sm" data-action="reopen-project" data-id="${p.id}">重新打开</button>`:`<button class="btn btn-sm btn-danger" data-action="close-project" data-id="${p.id}">关闭留档</button>`}</div></header>`;
 html+=summaryStrip([{...deadline,tone:deadline.tone+' deadline-metric'},projectOutstanding(p),{label:'人天投入',comparison:[{label:'实际',value:cst.hasHours?cst.actualDays:'待填报'},{label:'预计',value:cst.estDays??'待评估'}],note:effortNote,tone:'effort-metric'+(cst.hasHours&&cst.overDays>0?' tone-danger':'')},{label:'里程碑完成',value:ms.length?ms.filter(x=>x.status==='已完成').length+' / '+ms.length:'待补资料',note:ms.length?msProgress(p)+'% 已完成':'尚未登记里程碑'},{label:'待处理事项',value:issues.length,unit:'项',tone:issues.length?'tone-warn':'',note:issues.length?'按已录数据和固定规则':'暂无已登记问题'}],'detail-metrics');
 html+=projectRenewalPanel(p);
 html+=`<div class="project-facts"><span>开始 ${fmt(p.startDate)}</span><span>计划完成 ${fmt(p.planEnd)}</span><span>优先级 ${esc(p.priority||'未填写')}</span></div>${p.desc?`<p class="project-description">${esc(p.desc)}</p>`:''}`;
 html+='<div class="project-detail-tabs pill-tabs" role="tablist" aria-label="项目详情分组">'+PROJECT_DETAIL_SECTIONS.map(([key,label])=>`<button type="button" class="pill ${projectSection===key?'active':''}" id="project-tab-${key}" role="tab" aria-controls="project-panel-${key}" aria-selected="${projectSection===key}" tabindex="${projectSection===key?'0':'-1'}" data-project-section="${key}">${label}</button>`).join('')+'</div>';
 panels.delivery+=`<div class="section-h"><h3>投入与评估</h3><span class="badge ${costBadge(cst.status)}">${cst.status==='超支'?'超出评估':cst.status}</span><button class="btn btn-sm" data-action="new-ts" data-pid="${p.id}">填报工时</button></div><div class="detail-block"><p>${costComment(p,cst)}</p><div class="project-facts"><span>关联开发 ${(p.developerIds||[]).map(x=>esc(memberById(x).name)).join('、')||'未关联'}</span><span>关联销售 ${(p.salesIds||[]).map(x=>esc(memberById(x).name)).join('、')||'未关联'}</span></div>${budgetHistory(p)}</div>`;
 const amountLabel=value=>value==null?'待补录':'¥'+Number(value).toLocaleString();
 panels.business+=summaryStrip([{label:'合同金额',value:amountLabel(p.amount)},{label:'产品金额',value:amountLabel(p.prodAmt)},{label:'开发服务包',value:amountLabel(p.devAmt)}],'business-metrics');
  panels.business+=paymentRows(p.id);
  // 回款进度
  const pays=paysByProject(p.id);
  if(pays.length){
    const con=pays.reduce((s,x)=>s+(+x.receivable||0),0), col=pays.reduce((s,x)=>s+(+x.received||0),0);
    const incomplete=pays.some(x=>x.receivable==null||x.received==null);
    const segs=pays.map(x=>{const paid=num(x.receivable)>0&&num(x.received)>=num(x.receivable);const w=con?((+x.receivable)/con*100):33;return `<div class="seg ${paid?'paid':'unpaid'}" style="width:${w}%">${esc(x.stage.slice(0,2))} ${paid?'':''}</div>`;}).join('');
    const labs=pays.map(x=>`<span>${esc(x.stage)} ¥${(+x.receivable).toLocaleString()}</span>`).join('');
    panels.business+=`<div class="section-h"><h3>回款进度</h3><span class="tag">${incomplete?'回款金额待核实':`已回 ¥${col.toLocaleString()} / 应收 ¥${con.toLocaleString()}（${con?Math.round(col/con*100):0}%）`}</span></div><div class="detail-block">
      <div class="segbar">${segs}</div><div class="seg-lab">${labs}</div></div>`;
  }
  // 运维状态
  const opl=opsByProject(p.id);
  if(opl.length){const o=opl[0];const l=o.expiry?daysBetween(todayStr(),o.expiry):null;
    panels.business+=`<div class="section-h"><h3>运维状态</h3></div><div class="detail-block"><div class="detail-grid">
      <div class="dg-i"><div class="dg-l">运维到期</div><div class="dg-v">${fmt(o.expiry)}</div></div>
      <div class="dg-i"><div class="dg-l">剩余天数</div><div class="dg-v" style="color:${l==null?'var(--text-body)':l<0?'var(--danger-text)':l<=30?'var(--warning-text)':'var(--ink)'}">${l==null?'日期待补':l<0?'超期'+(-l)+'天':l+'天'}</div></div>
      <div class="dg-i"><div class="dg-l">年运维费</div><div class="dg-v">${money(o.fee)}</div></div>
      <div class="dg-i"><div class="dg-l">年服务器费</div><div class="dg-v">¥${o.server==null?'待补录':o.server.toLocaleString()}</div></div>
      <div class="dg-i"><div class="dg-l">负责人</div><div class="dg-v">${esc(memberById(o.ownerId).name)}</div></div>
    </div>${o.note?`<div class="muted" style="margin-top:10px;font-size:13px">${esc(o.note)}</div>`:''}</div>`;
  }

  // 客户问题与责任确认
  const ci=p.customerIssue;
  panels.customer+=`<div class="section-h"><h3>客户问题与责任确认</h3><div style="flex:1"></div>${ci?'':`<button class="btn btn-sm" data-action="new-cissue" data-id="${p.id}">+ 登记客户问题</button>`}</div><div class="detail-block">`;
  if(!ci) panels.customer+=`<div class="muted" style="font-size:13px">暂无客户问题登记。若项目问题由客户引起（未提供资料 / 验收争议 / 频繁变更 / 付款拖延等），请登记并<b>附客户确认文件</b>以界定责任，避免超期或回款问题误记到交付团队。</div>`;
  else panels.customer+=`<div class="detail-grid">
      <div class="dg-i"><div class="dg-l">问题类型</div><div class="dg-v">${esc(ci.type||'')}</div></div>
      <div class="dg-i"><div class="dg-l">确认状态</div><div class="dg-v">${ci.file?'<span class="badge b-green">已确认</span>':'<span class="badge b-red">缺确认文件</span>'}</div></div>
      <div class="dg-i"><div class="dg-l">确认文件</div><div class="dg-v">${ci.file?esc(ci.file):'—'}</div></div>
      <div class="dg-i"><div class="dg-l">确认日期</div><div class="dg-v">${ci.fileDate?fmt(ci.fileDate):'—'}</div></div>
    </div>
    ${ci.desc?`<div style="color:var(--ink2);font-size:13px;margin-top:10px">${esc(ci.desc)}</div>`:''}
    ${ci.file?'':`<div class="insight warn" style="margin-top:12px"><div class="it"> 需补客户确认文件</div><div class="id">客户问题须有客户签字函 / 确认邮件 / 会议纪要等文件佐证，才能界定为客户责任。请尽快补充，否则该超期/回款风险仍会记在交付侧。</div></div>`}
    <div style="margin-top:12px;display:flex;gap:8px"><button class="btn btn-sm" data-action="edit-cissue" data-id="${p.id}">编辑 / 补文件</button><button class="btn btn-sm btn-danger" data-action="del-cissue" data-id="${p.id}">清除</button></div>`;
  panels.customer+=`</div>`;

  // 里程碑甘特图
  panels.delivery+=`<div class="section-h"><h3>项目计划与阶段</h3><div class="spacer"></div><button class="btn btn-sm" data-action="export-plan" data-id="${p.id}">导出 Excel</button><button class="btn btn-sm btn-primary" data-action="edit-plan" data-id="${p.id}">编辑计划 / 导入 Excel</button></div><div class="detail-block">${renderGanttProject(p)}</div>`;

  // ===== 规则分析（项目级 · 多维度） =====
  const hcol=healthColor(h.level);
  panels.analysis+=`<div class="section-h"><h3>规则分析</h3><span class="tag">基于已录数据和固定规则</span></div><div class="detail-block">`;
  panels.analysis+=`<div style="display:flex;align-items:center;gap:14px;margin-bottom:6px">
      <div style="font-size:34px;font-weight:700;color:${hcol}">${h.score??'—'}</div>
      <div><div style="font-weight:700;color:${hcol}">${h.level}</div><div class="muted" style="font-size:12px">综合健康度 / 100</div></div>
      <div style="flex:1"></div>${healthBadge(h)}</div>`;
  panels.analysis+= h.factors.length? `<div style="margin:6px 0 10px">`+h.factors.map(f=>`<div style="color:var(--ink2);font-size:13px;padding:2px 0">· ${esc(f)}</div>`).join('')+`</div>` : `<div class="muted" style="margin-bottom:10px">已录维度暂无扣分；未录维度仍待补充</div>`;
  panels.analysis+=`<div style="display:flex;gap:18px;flex-wrap:wrap;margin:10px 0 12px;padding:10px 12px;background:var(--surface2);border-radius:4px">`+
    h.dims.map(dm=>`<div style="min-width:80px"><div class="muted" style="font-size:11px">${dm.name} · 权重${dm.weight}</div>
      <div style="font-size:17px;font-weight:700;color:${dm.active?healthColor(dm.score>=80?'健康':dm.score>=60?'关注':'风险'):'var(--ink3)'}">${dm.active?dm.score:'—'}</div>
      <div class="muted" style="font-size:10px;max-width:130px;line-height:1.4">${esc(dm.detail||'资料待补·不计')}</div></div>`).join('')+`</div>`;
  panels.analysis+=`<div class="insight"><div class="it"> 处置建议</div><div class="id">${healthAdvice(p,h)}</div></div>`;

  // 进度与里程碑偏差
  const oMs = ms.filter(m=>m.status!=='已完成'&&m.planDate&&m.planDate<todayStr());
  const uMs = ms.filter(m=>m.status!=='已完成'&&m.planDate>=todayStr()&&daysBetween(todayStr(),m.planDate)<=14);
  const planOver = !projectDeliveryEnded(p)&&p.planEnd&&p.planEnd<todayStr();
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">进度与里程碑偏差</h3></div>`;
  if(planOver) panels.analysis+=`<div class="insight risk"><div class="it"> 项目整体超期</div><div class="id">计划完成 ${fmt(p.planEnd)}，已超期 ${daysBetween(p.planEnd,todayStr())} 天，需重新排期或加速验收。</div></div>`;
  if(oMs.length) panels.analysis+=`<div class="insight warn"><div class="it"> ${oMs.length} 个里程碑延期</div><div class="id">${oMs.map(m=>`${esc(m.name)}（计划 ${fmt(m.planDate)}，延 ${daysBetween(m.planDate,todayStr())} 天）`).join('；')}</div></div>`;
  if(uMs.length) panels.analysis+=`<div class="insight"><div class="it">⏰ 14 天内到期</div><div class="id">${uMs.map(m=>`${esc(m.name)}（${fmt(m.planDate)}）`).join('；')}</div></div>`;
  if(!ms.length) panels.analysis+=`<div class="insight"><div class="it">里程碑资料待补</div><div class="id">尚未登记里程碑，暂无法判断实际进度；计划完成日期仅用于到期检查。</div></div>`;
  else if(!planOver&&!oMs.length) panels.analysis+=`<div class="insight"><div class="it">暂无已登记延期</div><div class="id">按当前已录计划检查，暂无到期未完成的里程碑。</div></div>`;

  // 风险预警
  const oRisks = rs.filter(r=>r.status==='开放');
  const hiR = oRisks.filter(r=>riskLevel(r).lv==='高');
  const miR = oRisks.filter(r=>riskLevel(r).lv==='中');
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">风险预警</h3></div>`;
  if(hiR.length) panels.analysis+=`<div class="insight risk"><div class="it"> ${hiR.length} 项高危风险</div><div class="id">${hiR.map(r=>esc(r.desc)).join('；')}</div></div>`;
  else if(miR.length) panels.analysis+=`<div class="insight warn"><div class="it"> ${miR.length} 项中危风险</div><div class="id">建议明确缓解责任人与时限，避免升级。</div></div>`;
  else if(oRisks.length) panels.analysis+=`<div class="insight"><div class="it"> ${oRisks.length} 项低危风险</div><div class="id">保持跟踪即可。</div></div>`;
  else panels.analysis+=`<div class="insight"><div class="it">暂无已登记风险信号</div><div class="id">当前无未关闭的风险登记，请按实际情况持续补充。</div></div>`;

  // 工时与人力投入
  const since14=fmt(addDays(TODAY,-14));
  const pTs=ts.filter(t=>t.date>=since14);
  const pTsTotal=pTs.reduce((s,t)=>s+(+t.hours||0),0);
  const byM={}; pTs.forEach(t=>{byM[t.memberId]=(byM[t.memberId]||0)+(+t.hours||0);});
  const contributors=Object.keys(byM);
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">工时与人力投入</h3><span class="tag">近14天</span></div>`;
  panels.analysis+=`<div class="insight ${contributors.length===0&&p.status!=='已结项'?'warn':''}"><div class="it">累计 ${pd(totalH)} 人天（${totalH}h）· 近14天 ${pd(pTsTotal)} 人天</div><div class="id">${contributors.length? contributors.map(mid=>`${esc(memberById(mid).name)} ${pd(byM[mid])}人天`).join('、') : '近14天无工时投入'}${contributors.length===1&&p.status!=='已结项'?'（单人投入，注意人力备份风险）':''}</div></div>`;

  // 人天投入与评估
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">人天投入与评估</h3><span class="tag">评估 vs 实际</span></div>`;
  panels.analysis+=`<div class="insight ${cst.status==='超支'?'risk':cst.status==='预警'?'warn':''}"><div class="it">${cst.status==='超支'?'':cst.status==='预警'?'':cst.status==='未评估'?'':''} 人天${cst.status} · 评估 ${cst.estDays||'—'} 人天 / 实际 ${cst.actualDays} 人天${cst.estDays?` · 消耗 ${Math.round(cst.burn*100)}%`:''}</div><div class="id">${costComment(p,cst)}</div></div>`;

  // 客户沟通洞察
  const since30=fmt(addDays(TODAY,-30));
  const rComms=cs.filter(c=>c.date>=since30&&c.date<=todayStr());
  const judgedC=rComms.filter(c=>MOOD.includes(c.mood));
  const negC=rComms.filter(c=>c.mood==='消极');
  const todoC=rComms.filter(c=>c.todos&&c.todos.trim());
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">客户沟通洞察</h3><span class="tag">近30天</span></div>`;
  if(!rComms.length&&p.status!=='已结项') panels.analysis+=`<div class="insight warn"><div class="it"> 沟通断档</div><div class="id">近30天无客户沟通记录，建议主动跟进，避免关系冷却或需求脱节。</div></div>`;
  else{
    if(negC.length) panels.analysis+=`<div class="insight risk"><div class="it"> ${negC.length} 次消极沟通</div><div class="id">${negC.map(c=>`${fmt(c.date)} ${esc(c.contact)}：${esc((c.summary||'').slice(0,30))}`).join('；')}。建议负责人亲自安抚。</div></div>`;
    if(todoC.length) panels.analysis+=`<div class="insight"><div class="it"> ${todoC.length} 条沟通待办</div><div class="id">${todoC.map(c=>esc(c.todos)).join('；')}</div></div>`;
    if(!negC.length&&rComms.length) panels.analysis+=`<div class="insight"><div class="it">${judgedC.length?'暂无已登记负面情绪':'客户情绪待判断'}</div><div class="id">近30天 ${rComms.length} 条沟通记录，${judgedC.length?`${judgedC.length} 条已人工判断情绪，${rComms.length-judgedC.length} 条待判断。`:'尚未人工判断客户情绪，请补充判断后再评估客户反馈。'}</div></div>`;
    if(!rComms.length) panels.analysis+=`<div class="insight"><div class="it">近30天无沟通</div><div class="id">该项目已结项或近期无客户互动。</div></div>`;
  }

  // 商机识别
  const pOpps=cs.map(c=>({c,hits:scanOpportunity(c)})).filter(x=>x.hits.length);
  panels.analysis+=`<div class="section-h" style="margin:18px 0 8px"><h3 style="font-size:14px">新商机 / 项目机会</h3></div>`;
  if(pOpps.length) pOpps.forEach(({c,hits})=>{
    panels.analysis+=`<div class="insight opp"><div class="it"> 潜在机会 ${hits.map(x=>`<span class="badge b-purple" style="margin-left:4px">${esc(x)}</span>`).join('')}</div><div class="id">${esc(c.opportunity||c.summary)}<br><span class="muted">${fmt(c.date)} · ${esc(c.contact)} · ${esc(memberById(c.memberId).name)}</span></div></div>`;});
  else panels.analysis+=`<div class="insight"><div class="it">暂无明显商机</div><div class="id">未在沟通记录中识别到扩容/增购/续签信号，可提醒 PM 主动挖掘并标注商机线索。</div></div>`;
  panels.analysis+=`</div>`;

  // 里程碑
  panels.delivery+=`<div class="section-h"><h3>阶段与里程碑明细</h3><div class="spacer"></div><button class="btn btn-sm" data-action="new-milestone" data-pid="${p.id}">添加阶段 / 里程碑</button></div><div class="detail-block">`;
  if(!ms.length) panels.delivery+=`<div class="empty">暂无里程碑</div>`;
  else ms.forEach(m=>{
    const mcls={'已完成':'b-green','进行中':'b-blue','延期':'b-red','未开始':'b-gray'}[m.status];
    const late = m.status!=='已完成'&&m.planDate&&m.planDate<todayStr();
    panels.delivery+=`<div class="li"><span class="badge ${mcls}">${m.status}</span><div class="li-body">
      <div class="li-title">${esc(m.name)} ${late?'<span class="badge b-red" style="margin-left:6px">延期'+daysBetween(m.planDate,todayStr())+'天</span>':''}</div>
      <div class="li-meta"><span>计划 ${fmt(m.planStart)} → ${fmt(m.planDate)}</span><span>实际 ${fmt(m.actualDate)}</span><span>${m.ownerId?esc(memberById(m.ownerId).name):'未分配负责人'}</span></div>${m.deliverable?`<p class="milestone-deliverable">${esc(m.deliverable)}</p>`:''}</div>
      <div class="row-actions"><button class="btn btn-sm btn-ghost" data-action="edit-milestone" data-id="${m.id}">编辑</button></div></div>`;});
  panels.delivery+=`</div>`;

  // 风险
  panels.analysis+=`<div class="section-h"><h3>风险登记</h3><div class="spacer"></div><button class="btn btn-sm" data-action="new-risk" data-pid="${p.id}">+ 添加</button></div><div class="detail-block">`;
  if(!rs.length) panels.analysis+=`<div class="empty">暂无风险</div>`;
  else rs.forEach(r=>{const lv=riskLevel(r);const cls=lv.lv==='高'?'b-red':lv.lv==='中'?'b-amber':'b-gray';
    panels.analysis+=`<div class="li"><span class="badge ${cls}">${lv.lv}</span><div class="li-body">
      <div class="li-title">${esc(r.desc)}</div>
      <div class="li-meta"><span>${esc(r.category)}</span><span>概率${r.prob}/影响${r.impact}</span><span class="badge ${r.status==='开放'?'b-amber':'b-gray'}">${r.status}</span></div>
      ${r.action?`<div class="id" style="color:var(--ink2);margin-top:4px">应对：${esc(r.action)}</div>`:''}</div>
      <div class="row-actions"><button class="btn btn-sm btn-ghost" data-action="edit-risk" data-id="${r.id}">编辑</button></div></div>`;});
  panels.analysis+=`</div>`;

  // 客户沟通
  panels.customer+=`<div class="section-h"><h3>客户沟通记录</h3><div class="spacer"></div><button class="btn btn-sm" data-action="new-comm" data-pid="${p.id}">+ 添加</button></div><div class="detail-block">`;
  if(!cs.length) panels.customer+=`<div class="empty">暂无沟通记录</div>`;
  else panels.customer+=cs.slice(0,8).map(c=>communicationCard(c,{compact:true})).join('');
  panels.customer+=`</div>`;

  // 工时
  const recentTs=ts.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,10);
  panels.delivery+=`<div class="section-h"><h3>近期工时</h3><span class="tag">累计 ${pd(totalH)} 人天（${totalH}h）</span></div><div class="detail-block">`;
  if(!recentTs.length) panels.delivery+=`<div class="empty">暂无工时记录</div>`;
  else panels.delivery+=`<div class="tbl-scroll"><table class="tbl"><thead><tr><th>日期</th><th>成员</th><th>工时</th><th>类型</th></tr></thead><tbody>`+
    recentTs.map(t=>`<tr><td>${fmt(t.date)}</td><td>${esc(memberById(t.memberId).name)}<div class="muted">录入：${esc(t.enteredBy||'历史未记录')}</div></td><td class="num">${t.hours}h</td><td class="muted">${esc(t.workType)}</td></tr>`).join('')+`</tbody></table></div>`;
  panels.delivery+=`</div>`;
  html+=PROJECT_DETAIL_SECTIONS.map(([key,label])=>`<section class="project-detail-panel" id="project-panel-${key}" role="tabpanel" aria-labelledby="project-tab-${key}" ${projectSection===key?'':'hidden'}>${panels[key]}</section>`).join('');
 return html;
}

/* ---------------- View: Timesheet ---------------- */
let dailyDate=todayStr(),dailyDetailId=null,dailyWorkScope='personal',dailyManagerContext=null;
let heatFrom=fmt(addDays(TODAY,-59)),heatTo=todayStr(),heatScope='personal';
function analysisManagerId(){
 const actor=state.members.find(m=>m.id===(currentUser?.unionId||currentUser?.userId)||m.userId&&m.userId===currentUser?.userId);
 return currentUser?.role==='pm'?(actor?.id||currentUser.unionId||currentUser.userId):viewPM;
}
function dailyAnalysis(){
 const managerId=analysisManagerId(),context=dailyManagerContext;
 const allowedContext=context&&(currentUser?.role==='owner'||context.id===managerId)&&state.timesheets.some(t=>t.memberId===context.id&&['项目经理','PM'].includes(t.contributionRole)&&state.projects.some(p=>p.id===t.projectId&&!p.closed));
 const needsContext=allowedContext&&!state.members.some(m=>m.id===context.id&&['项目经理','PM'].includes(m.role))&&!state.projects.some(p=>!p.closed&&p.pmId===context.id);
 const members=needsContext?[...state.members.filter(m=>m.id!==context.id),{...(state.members.find(m=>m.id===context.id)||{}),id:context.id,name:context.name,role:'项目经理'}]:state.members;
 return DailyWorkload.summarize({...state,members,date:dailyDate,managerId});
}
function managerHeatModel(){
 return WorkloadCharts.managerModel({...state,from:heatFrom,to:heatTo,managerId:analysisManagerId(),scope:heatScope});
}
function dailyManagerRoster(){
 const roster=new Map(dailyAnalysis().managers.map(m=>[m.id,m]));
 if(currentUser?.role==='owner')for(const m of WorkloadCharts.managerModel({...state,from:heatFrom,to:heatTo}).rows)if(!roster.has(m.id))roster.set(m.id,m);
 return [...roster.values()];
}
function viewManagerWorkload(){
 const model=managerHeatModel();
 let html='<section id="daily-workload" class="daily-heat-section manager-heat-card" aria-labelledby="daily-heat-title"><div class="heat-heading"><h3 id="daily-heat-title">项目经理工作量热力图</h3><div class="daily-work-switch" role="group" aria-label="热力图投入范围"><button type="button" class="pm-option" data-heat-scope="personal" aria-pressed="'+(heatScope==='personal')+'">经理本人</button><button type="button" class="pm-option" data-heat-scope="team" aria-pressed="'+(heatScope==='team')+'">负责项目的团队</button></div></div>';
 html+=`<div class="heat-toolbar"><div class="filter-field filter-dates"><label for="heat-from">热力图日期</label><input type="date" id="heat-from" aria-label="热力图开始日期" value="${heatFrom}"><span class="muted">至</span><input type="date" id="heat-to" aria-label="热力图结束日期" value="${heatTo}"></div><div class="daily-work-switch" role="group" aria-label="工作量日期范围">${[7,30,60].map(n=>`<button type="button" class="pm-option" data-heat-range="${n}" aria-pressed="${heatTo===todayStr()&&heatFrom===fmt(addDays(TODAY,1-n))}">近 ${n} 天</button>`).join('')}</div></div>`;
 return html+WorkloadCharts.renderManager(model,{selectedDate:dailyDate,selectedManagerId:dailyDetailId})+'</section>';
}
function openHeatDay(date,managerId,scope){
 const manager=managerHeatModel().rows.find(row=>row.id===managerId);
 if(!manager||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<heatFrom||date>heatTo)return;
 dailyManagerContext={id:manager.id,name:manager.name};
 dailyDate=date;dailyDetailId=managerId;dailyWorkScope=scope==='team'?'team':'personal';
 activeTab='dash';dashSection='daily';render();document.getElementById('daily-work-detail')?.focus();
}
function setDailyDate(date){
 dailyDate=date;
 if(currentUser?.role==='owner'&&viewPM!=='all'&&!dailyAnalysis().managers.some(m=>m.id===viewPM)){viewPM='all';dailyDetailId=null;}
}
function dailyProjectAllocation(projects){
 if(!projects.length)return '<span class="daily-project-none">暂无已录项目</span>';
 return '<span class="daily-project-allocation">'+projects.map(p=>`<span class="daily-project-split" data-daily-project="${esc(p.id)}"><span>${esc(p.name)}</span><b>${p.hours} 小时</b></span>`).join('')+'</span>';
}
function viewTimesheet(){
 return pageHead('工时填报','按项目记录实际投入，同一天可分别填报多个项目。','<button class="btn btn-primary" data-action="new-ts">填报工时</button>')+viewTimesheetRecords();
}
function viewDailyTimesheet(){
 const model=dailyAnalysis(),totals=model.totals,team=totals.team;
 const selected=model.rows.find(row=>row.id===dailyDetailId)||model.rows.find(row=>row.hasEntries)||model.rows[0];
 let html=`<div class="filter-bar daily-filter"><div class="daily-date-controls"><label for="daily-date">工作日期</label><button type="button" class="btn btn-sm" data-action="daily-prev" aria-label="前一天">‹</button><input type="date" id="daily-date" value="${esc(dailyDate)}"><button type="button" class="btn btn-sm" data-action="daily-next" aria-label="后一天">›</button><button type="button" class="btn btn-sm" data-action="daily-today">今天</button></div>`;
 if(currentUser?.role==='owner')html+='<div class="pm-switch" role="group" aria-label="分析项目经理"><span class="pm-switch-label">项目经理</span><div class="pm-switch-buttons">'+[{id:'all',name:'全部'},...dailyManagerRoster()].map(m=>`<button type="button" class="pm-option" data-daily-pm="${esc(m.id)}" aria-pressed="${viewPM===m.id}">${esc(m.name)}</button>`).join('')+'</div></div>';
 html+='</div>';
 html+=summaryStrip([{label:'经理本人合计工时',value:totals.entryCount?totals.hours:'未填报',unit:totals.entryCount?'小时':'',tone:'daily-metric-personal',note:totals.entryCount?totals.days+' 人天 · '+totals.entryCount+' 条工时记录':'所选日期暂无记录'},{label:'负责项目的团队工时',value:team.hasEntries?team.hours:'未填报',unit:team.hasEntries?'小时':'',tone:'daily-metric-team',note:team.hasEntries?team.days+' 人天 · 包含经理与开发':'所选日期暂无团队记录'},{label:'有本人记录的经理',value:totals.reportedCount+' / '+totals.managerCount,unit:'人',note:'无记录表示未填报，不代表空闲'},{label:'当天团队参与',value:team.personCount,unit:'人',note:team.projectCount+' 个项目 · '+team.entryCount+' 条工时记录'}],'daily-summary');
 html+=viewManagerWorkload();
 html+='<details class="daily-method"><summary>统计口径</summary><p class="daily-scope">本人按实际投入人员统计；团队按当前负责项目汇总，包含经理与开发。已关闭项目不参与统计，1 人天 = 8 小时。'+(currentUser?.role==='pm'?' 当前仅含你有权查看的项目。':'')+'</p></details>';
 html+='<div class="section-h"><h3>项目经理每日投入</h3><span class="tag">'+esc(dailyDate)+' · 工时按项目分别汇总</span></div>';
 if(!model.rows.length)return html+'<div class="card"><div class="empty">当前视角暂无项目经理</div></div>';
 html+='<div class="daily-manager-list" role="group" aria-label="经理工时对比"><div class="daily-manager-head" aria-hidden="true"><span>项目经理</span><span>本人工时 / 人天</span><span>团队工时 / 人天</span><span>团队参与</span><span>本人填报</span></div>';
 html+=model.rows.map(row=>`<button type="button" class="daily-manager-row" data-daily-detail="${esc(row.id)}" aria-pressed="${selected?.id===row.id}" aria-controls="daily-work-detail"><span class="daily-person"><strong>${esc(row.name)}</strong><small>${row.hasEntries?'本人当天参与 '+row.projectCount+' 个项目':'本人尚未填报'}</small></span><span class="daily-hours"><b>${row.hasEntries?row.hours:'—'}</b><small>${row.hasEntries?' 小时 / '+row.days+' 人天':'未填报'}</small>${dailyProjectAllocation(row.projects)}</span><span class="daily-team-hours"><b>${row.team.hasEntries?row.team.hours:'—'}</b><small>${row.team.hasEntries?' 小时 / '+row.team.days+' 人天':'未填报'}</small>${dailyProjectAllocation(row.team.projects)}</span><span class="daily-team-people">${row.team.hasEntries?row.team.personCount:'—'}<small> 人 · ${row.team.hasEntries?row.team.projectCount:'—'} 个项目</small></span><span class="badge ${row.hasEntries?'b-blue':'b-gray'} daily-state">${row.hasEntries?'已有记录':'未填报'}</span></button>`).join('')+'</div>';
 const detail=dailyWorkScope==='team'?selected.team:selected;
 html+=`<section id="daily-work-detail" class="daily-work-detail" tabindex="-1" aria-label="${esc(selected.name)}当天工作内容"><div class="section-h"><h3>${esc(selected.name)} · 当天工作内容</h3><span class="tag">${detail.hasEntries?detail.hours+' 小时 · '+detail.days+' 人天':'未填报'}</span></div><div class="daily-work-switch" role="group" aria-label="工作内容范围"><button type="button" class="pm-option" data-daily-scope="personal" aria-pressed="${dailyWorkScope==='personal'}">本人工作</button><button type="button" class="pm-option" data-daily-scope="team" aria-pressed="${dailyWorkScope==='team'}">负责项目的团队工作</button></div>`;
 html+='<p class="daily-scope">'+(dailyWorkScope==='team'?'团队包含当前负责项目的经理与开发投入；与本人工时可能重叠，不重复相加。':'按经理本人实际投入查看项目和工作内容；工时记录条数不等于完成任务数。')+'</p>';
 if(!detail.hasEntries)return html+'<div class="card"><div class="empty">所选日期暂无'+(dailyWorkScope==='team'?'当前负责项目的团队':'本人投入')+'记录。<p class="daily-entry-help">同一天做多个项目时，每个项目分别填写小时与工作内容，系统自动合计。</p><button class="btn btn-primary" data-action="new-ts">按项目填报工时</button></div></div></section>';
 html+='<div class="daily-types">'+detail.types.map(type=>`<span class="badge b-gray">${esc(type.name)} <b>${type.hours} 小时</b></span>`).join('')+'</div>';
 html+=detail.projects.map(project=>`<article class="daily-project card"><div class="daily-project-title"><h4><button type="button" class="daily-project-link" data-open-project="${esc(project.id)}" aria-label="查看项目：${esc(project.name)}">${esc(project.name)}</button></h4><span>${project.hours} 小时 <small> / ${project.days} 人天</small></span><button class="btn btn-sm" data-action="new-ts" data-pid="${esc(project.id)}">填写该项目工时</button></div><ul class="daily-work-items">${project.entries.map(entry=>`<li><div class="daily-entry-heading"><strong>${esc(memberById(entry.memberId).name)}</strong><span class="badge b-blue">${esc(entry.workType||'其他')}</span><strong>${entry.hours} 小时</strong></div><p>${esc(entry.note||'未填写工作内容')}</p><span class="muted">录入：${esc(entry.enteredBy||'历史未记录')}</span></li>`).join('')}</ul></article>`).join('');
 return html+'</section>';
}
function viewTimesheetRecords(){
  let list=state.timesheets.filter(t=>visibleIds().has(t.projectId)&&countsAsDelivery(t));
  
  const D=pageDates.wf;
  list=list.filter(t=>(!D.from||t.date>=D.from)&&(!D.to||t.date<=D.to));
  if(searchQ){const q=searchQ.toLowerCase();list=list.filter(t=>{const pr=projectById(t.projectId);return (memberById(t.memberId).name||'').toLowerCase().includes(q)||(t.workType||'').toLowerCase().includes(q)||(t.note||'').toLowerCase().includes(q)||(pr&&((pr.name||'').toLowerCase().includes(q)||(pr.client||'').toLowerCase().includes(q)));});}
  list=list.sort((a,b)=>b.date.localeCompare(a.date));
  const totalH=list.reduce((s,t)=>s+(+t.hours||0),0);
  const byType={}; list.forEach(t=>byType[t.workType]=(byType[t.workType]||0)+(+t.hours||0));
  const byProj={}; list.forEach(t=>{const p=projectById(t.projectId);const k=p?p.name:'?';byProj[k]=(byProj[k]||0)+(+t.hours||0);});

  let html='<p class="daily-scope">按项目当前负责经理筛选，包含项目经理与开发人员的实际投入。</p>';
  html+=filterBar({page:'wf',pmButtons:true,ph:'搜索成员 / 项目 / 内容',count:list.length+' 条'});
  html+=summaryStrip([{label:'筛选内累计投入',value:list.length?pd(totalH):'暂无记录',unit:list.length?'人天':'',note:list.length?totalH+' 小时':'未填报不代表零投入'},{label:'投入人员',value:new Set(list.map(t=>t.memberId)).size,unit:'人'},{label:'关联项目',value:Object.keys(byProj).length,unit:'个'},{label:'工时记录',value:list.length,unit:'条'}]);
  html+=`<div class="grid two">
    <div class="card"><div class="section-h" style="margin-top:0"><h3>按工作类型</h3></div>${
      Object.keys(byType).length? Object.entries(byType).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="breakdown-row"><span class="breakdown-label">${esc(k)}</span><div class="prog"><i style="width:${v/Math.max(totalH,1)*100}%"></i></div><span class="num breakdown-value">${pd(v)} 人天</span></div>`).join('') : '<div class="empty">暂无数据</div>'}
    </div>
    <div class="card"><div class="section-h" style="margin-top:0"><h3>按项目投入</h3></div>${
      Object.keys(byProj).length? Object.entries(byProj).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="breakdown-row"><span class="breakdown-label" title="${esc(k)}">${esc(k)}</span><div class="prog"><i style="width:${v/Math.max(totalH,1)*100}%;background:var(--chart-2)"></i></div><span class="num breakdown-value">${pd(v)} 人天</span></div>`).join('') : '<div class="empty">暂无数据</div>'}
    </div>
  </div>`;
  html+=`<div class="section-h"><h3>填报明细</h3><span class="tag">最近 ${Math.min(list.length,30)} 条</span></div><div class="card tbl-scroll">
    <table class="tbl"><thead><tr><th>日期</th><th>实际投入人员 / 录入人</th><th>项目</th><th>工时</th><th>人天</th><th>类型</th><th>说明</th><th></th></tr></thead><tbody>`;
  if(!list.length) html+=`<tr><td colspan="8"><div class="empty">暂无工时记录，点击上方填报</div></td></tr>`;
  list.slice(0,30).forEach(t=>{const p=projectById(t.projectId);
    html+=`<tr><td>${fmt(t.date)}</td><td>${esc(memberById(t.memberId).name)}<div class="muted">录入：${esc(t.enteredBy||'历史未记录')}</div></td><td>${esc(p?p.name:'')}</td><td class="num">${t.hours}h</td><td class="num">${pd(t.hours)}</td><td class="muted">${esc(t.workType)}</td><td class="muted">${esc(t.note||'')}</td>
    <td><div class="row-actions"><button class="btn btn-sm btn-ghost" data-action="edit-ts" data-id="${t.id}">编辑</button><button class="btn btn-sm btn-ghost" data-action="del-ts" data-id="${t.id}">删除</button></div></td></tr>`;});
  html+=`</tbody></table></div>`;
  return html;
}

/* ---------------- View: Communications ---------------- */
function communicationSignal(value,kind){
 const text=String(value||'').trim();
 if(!text)return {text:'尚未分析 / 待补充',kind:'pending'};
 if(/^(?:待确认|待判断|待分析|生成中|分析中)$/.test(text))return {text,kind:'pending'};
 if(/^(?:无|暂无|未提及|无明确(?:待办|商机|风险)|暂无(?:待办|商机|风险)(?:线索|提示)?|未识别到明确(?:待办|商机|风险)(?:线索|提示)?)[。.!！]?$/.test(text))return {text:({todo:'未识别到明确待办',risk:'未识别到明确风险',opportunity:'未识别到明确商机'})[kind]||'未识别到明确信息',kind:'empty'};
 return {text,kind:'recorded'};
}
function communicationPlainBrief(value){
 // Only the brief is normalized; the stored full source remains unchanged.
 return String(value||'').replace(/```[a-z]*\s*|```/gi,'').replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g,'$1').replace(/^\s*(?:#{1,6}\s*|[-+•]\s+|\d+[.、]\s*)/gm,'').replace(/[*_`]/g,'').replace(/\s+/g,' ').trim();
}
function communicationPreview(value,limit=104){const text=String(value||'').replace(/\s+/g,' ').trim();return text.length>limit?text.slice(0,limit)+'…':text;}
function communicationTitle(c){return String(c.title||'').trim()||'客户沟通记录';}
function communicationMood(c){return {label:MOOD.includes(c.mood)?c.mood:c.mood==='待确认'?'待确认':'待判断',cls:({'积极':'b-green','中性':'b-gray','消极':'b-red'})[c.mood]||'b-gray'};}
function communicationKeywords(value,limit=6){const tags=[...new Set(String(value||'').split(/[,，;；\n]+/).map(x=>x.trim()).filter(x=>x&&!['无','暂无','未提及','待确认'].includes(x)))];return tags.slice(0,limit);}
function communicationRisk(c){return state.risks.find(r=>r.sourceCommId===c.id&&r.projectId===c.projectId);}
function communicationRiskButton(c){
 const existing=communicationRisk(c);
 if(existing)return `<span class="badge b-red">已转为项目风险</span>`;
 if(communicationSignal(c.riskHint,'risk').kind!=='recorded')return '';
 if(!c.projectId)return '<span class="muted">关联项目后可转为风险</span>';
 if(projectById(c.projectId)?.closed)return '<span class="muted">项目已关闭，风险仅供查看</span>';
 return `<button type="button" class="btn btn-sm comm-risk-button" data-action="convert-comm-risk" data-id="${esc(c.id)}" aria-haspopup="dialog">转为项目风险${READ_ONLY_UI?'（预览）':''}</button>`;
}
function communicationCard(c,{compact=false}={}){
 const p=projectById(c.projectId),mood=communicationMood(c),todo=communicationSignal(c.todos,'todo'),risk=communicationSignal(c.riskHint,'risk'),opportunity=communicationSignal(c.opportunity,'opportunity'),tags=communicationKeywords(c.keywords),brief=communicationPlainBrief(c.brief);
 const detail=`data-action="view-comm" data-id="${esc(c.id)}" aria-haspopup="dialog"`;
 const fact=(label,value,tone,extra='')=>`<section class="comm-fact ${value.kind==='recorded'?'comm-signal-'+tone:'comm-fact-pending'}"><div class="comm-fact-heading"><h4>${label}</h4>${extra}</div><p>${esc(communicationPreview(value.text,180))}</p></section>`;
 return `<article class="${compact?'comm-card comm-card-compact':'card comm-card'}"><div class="comm-card-heading"><h3><button type="button" class="comm-title" ${detail}>${esc(communicationTitle(c))}</button></h3><span class="comm-date">${esc(fmt(c.date))}</span></div>
 <div class="comm-context"><strong>${esc(p?.name||'待关联项目')}</strong>${p?.client?`<span>${esc(p.client)}</span>`:''}<span class="badge ${mood.cls}">情绪 · ${esc(mood.label)}</span><span class="badge b-blue">${esc(c.source||'未记录来源')}</span></div>
 <div class="comm-keywords"><span class="muted">关键词</span>${tags.length?tags.map(tag=>`<span class="badge b-gray">${esc(communicationPreview(tag,28))}</span>`).join(''):'<span class="muted">待补充</span>'}</div>
 <section class="comm-brief"><h4>简要总结</h4><p>${esc(brief?communicationPreview(brief,220):'尚未生成简要总结；可在详情中查看已保存的纪要。')}</p></section>
 <div class="comm-facts">${fact('跟进待办',todo,'todo')}${fact('风险提示',risk,'risk',communicationRiskButton(c))}${fact('商机线索',opportunity,'opportunity')}</div>
 <div class="comm-card-footer"><span class="muted">${c.memberId?'沟通人 '+esc(memberById(c.memberId).name):'沟通人待补充'}${c.contact?' · '+esc(communicationPreview(c.contact,32)):''}</span><div class="comm-card-actions"><button type="button" class="btn btn-sm" ${detail}>查看详情 <span aria-hidden="true">→</span></button></div></div></article>`;
}
function communicationDetailHTML(c){
 const p=projectById(c.projectId),mood=communicationMood(c),url=safeURL(c.link),todo=communicationSignal(c.todos,'todo'),risk=communicationSignal(c.riskHint,'risk'),opportunity=communicationSignal(c.opportunity,'opportunity');
 const meta=(label,value)=>`<div><dt>${label}</dt><dd>${esc(value||'待补充')}</dd></div>`;
 const signal=(label,value,tone)=>`<section class="comm-detail-section comm-fact ${value.kind==='recorded'?'comm-signal-'+tone:'comm-fact-pending'}"><h4>${label}</h4><div class="comm-detail-text">${esc(value.text)}</div></section>`;
 return `<dl class="comm-detail-meta">${meta('项目',p?.name||'待关联项目')}${meta('客户',p?.client)}${meta('沟通日期',c.date?fmt(c.date):'')}${meta('沟通人',c.memberId?memberById(c.memberId).name:'')}${meta('客户联系人',c.contact)}${meta('客户情绪',mood.label)}${meta('来源',c.source)}${meta('关键词',c.keywords)}</dl>
 <section class="comm-detail-section"><h4>简要总结</h4><p class="comm-detail-text">${esc(communicationPlainBrief(c.brief)||'尚未生成简要总结。')}</p></section>
 ${signal('跟进待办',todo,'todo')}${signal('风险提示',risk,'risk')}${signal('商机线索',opportunity,'opportunity')}
 <section class="comm-detail-section"><h4>纪要全文</h4><p class="muted">以下为系统已保存的纪要内容。</p><div class="comm-detail-text comm-transcript">${esc(c.summary||'暂无已保存的纪要内容。')}</div></section>
 <section class="comm-detail-section"><h4>原始听记</h4>${url?`<a class="btn btn-sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开听记原文 <span aria-hidden="true">↗</span></a><p class="muted">录音及完整听记内容以来源为准。</p>`:'<p class="muted">未提供有效的原文链接。</p>'}</section>`;
}
function openCommunicationRisk(id){
 const c=state.comms.find(x=>x.id===id),p=c&&projectById(c.projectId);
 const actor=state.members.find(m=>m.id===(currentUser?.unionId||currentUser?.userId)||m.userId&&m.userId===currentUser?.userId);
 const allowed=currentUser&&(currentUser.role==='owner'||[currentUser.unionId,currentUser.userId,actor?.id,actor?.userId].filter(Boolean).includes(p?.pmId));
 if(!c||!p||!allowed){toast('请先将沟通关联到自己负责的项目。');return;}
 if(p.closed){toast('项目已关闭留档，不能转为项目风险。');return;}
 if(communicationRisk(c)){toast('这条沟通已转为项目风险，请到风险登记册查看。');return;}
 if(communicationSignal(c.riskHint,'risk').kind!=='recorded'){toast('尚无可转换的明确风险提示。');return;}
 if(saving||syncBlocked){toast('请先完成当前保存或核对服务器数据。');return;}
 const hint=c.riskHint;
 const fields=[field('projectId','所属项目','select',{required:true,value:p.id,options:[{value:p.id,label:p.name}]}),field('desc','风险说明（请核实 AI 提示）','textarea',{required:true,value:hint,help:'来源沟通：'+communicationTitle(c)+'。分类、概率和影响需人工选择；确认保存后才进入风险登记册。'}),field('category','风险类别','select',{required:true,options:[{value:'',label:'请选择风险类别'},...RISK_CAT]}),field('prob','发生概率','select',{required:true,options:[{value:'',label:'请选择发生概率'},...RISK_LV]}),field('impact','影响程度','select',{required:true,options:[{value:'',label:'请选择影响程度'},...RISK_LV]}),field('action','应对措施','textarea'),field('ownerId','责任人','select',{required:true,value:p.pmId,options:memberOptions()})];
 openModal({title:READ_ONLY_UI?'转为项目风险 · 只读预览':'确认转为项目风险',fields,onReady:()=>{if(READ_ONLY_UI){const save=document.getElementById('msave');save.disabled=true;save.textContent='只读环境不可保存';}},onSubmit:async d=>{
  if(READ_ONLY_UI||!canDo('new-risk',undefined,p.id))throw new Error('当前环境或身份不能保存项目风险。');
  if(c.projectId!==p.id||c.riskHint!==hint)throw new Error('来源沟通已变化，请关闭并重新核对。');
  if(d.projectId!==p.id)throw new Error('风险必须关联来源沟通的项目。');
  if(communicationRisk(c))throw new Error('该沟通已转为风险，请勿重复保存。');
  if(!d.desc?.trim()||!RISK_CAT.includes(d.category)||!RISK_LV.includes(d.prob)||!RISK_LV.includes(d.impact)||!memberOptions().some(x=>x.value===d.ownerId))throw new Error('请填写风险说明，并确认类别、概率、影响和责任人。');
  state.risks.push({id:uid(),...d,desc:d.desc.trim(),logDate:todayStr(),status:'开放',sourceCommId:c.id});
  return persist();
 }});
}
function openCommunicationDetail(id){
 const c=state.comms.find(x=>x.id===id);if(!c||!currentUser){toast('未找到可查看的沟通记录。');return;}
 const p=projectById(c.projectId),actor=state.members.find(m=>m.id===(currentUser.unionId||currentUser.userId)||m.userId&&m.userId===currentUser.userId);
 const actorIds=[currentUser.unionId,currentUser.userId,actor?.id,actor?.userId].filter(Boolean);
 if(c.projectId&&(!p||currentUser.role!=='owner'&&!actorIds.includes(p.pmId))){toast('当前身份无法查看这条沟通记录。');return;}
 const root=document.getElementById('modalRoot'),opener=document.activeElement;
 root.onkeydown=null; // Native dialog owns Escape/Tab, including its source link.
 root.innerHTML=`<dialog id="commDetailDialog" class="modal comm-detail-dialog" aria-modal="true" aria-labelledby="commDetailTitle"><div class="modal-h"><h3 id="commDetailTitle" tabindex="-1">${esc(communicationTitle(c))}</h3><button type="button" class="x" data-comm-close aria-label="关闭沟通详情">×</button></div><div class="modal-b">${communicationDetailHTML(c)}</div><div class="modal-f"><button type="button" class="btn" data-comm-close>关闭</button>${c.projectId?`<button type="button" class="btn" data-comm-delete ${canDo('del-comm',id)?'':'disabled'}>删除记录</button><button type="button" class="btn btn-primary" data-comm-edit ${canDo('edit-comm',id)?'':'disabled'}>编辑沟通</button>`:''}</div></dialog>`;
 const dialog=document.getElementById('commDetailDialog');
 if(typeof dialog.showModal!=='function'){root.innerHTML='';toast('当前浏览器不支持详情弹窗，请使用新版浏览器。');return;}
 let closed=false;
 function finish(restoreFocus=true){if(closed)return;closed=true;if(dialog.open)dialog.close();if(root.contains(dialog))root.innerHTML='';if(restoreFocus&&opener?.isConnected)opener.focus({preventScroll:true});}
 root.querySelectorAll('[data-comm-close]').forEach(button=>button.onclick=()=>finish());
 for(const [selector,action] of [['[data-comm-edit]','edit-comm'],['[data-comm-delete]','del-comm']]){const button=root.querySelector(selector);if(button)button.onclick=()=>{if(!canDo(action,id))return;finish(false);handleAction(action,id);};}
 dialog.addEventListener('cancel',e=>{e.preventDefault();finish();});
 dialog.addEventListener('close',()=>finish());
 dialog.addEventListener('click',e=>{if(e.target===dialog)finish();});
 dialog.showModal();document.getElementById('commDetailTitle').focus({preventScroll:true});
}
function viewComms(){
  let list=state.comms.filter(c=>visibleIds().has(c.projectId));
  
  const D=pageDates.cf;
  list=list.filter(c=>(!D.from||c.date>=D.from)&&(!D.to||c.date<=D.to));
  if(searchQ){const q=searchQ.toLowerCase();list=list.filter(c=>{const pr=projectById(c.projectId);return [c.title,c.summary,c.brief,c.riskHint,c.contact,c.keywords,c.todos,c.opportunity,pr?.name,pr?.client].some(value=>String(value||'').toLowerCase().includes(q));});}
  list=list.sort((a,b)=>b.date.localeCompare(a.date));
  let html=pageHead('客户沟通记录',`先看关键信息，点击详情查看完整纪要 · 当前 ${list.length} 条`,'<button class="btn btn-primary" data-action="new-comm">新增沟通记录</button>');
  html+=filterBar({page:'cf',ph:'搜索纪要 / 客户 / 关键词',count:list.length+' 条'});
  html+=`<details class="context-note"><summary>听记同步说明</summary><p>已关联项目的听记在这里展示；项目经理也可以手工补充沟通记录。尚未关联项目的听记保留在数据中，当前页面暂不展示。</p></details>`;
  
  if(!list.length) html+=`<div class="card"><div class="empty">暂无沟通记录</div></div>`;
  else html+=`<div class="comm-list">${list.map(c=>communicationCard(c)).join('')}</div>`;
  return html;
}

/* ---------------- View: Risks ---------------- */
let riskFilter='开放';
function viewRisks(){
  let list=state.risks.filter(r=>visibleIds().has(r.projectId));
  
  if(searchQ){const q=searchQ.toLowerCase();list=list.filter(r=>{const pr=projectById(r.projectId);return (r.desc||'').toLowerCase().includes(q)||(r.action||'').toLowerCase().includes(q)||(pr&&((pr.name||'').toLowerCase().includes(q)||(pr.client||'').toLowerCase().includes(q)));});}
  const counts={'全部':list.length}; RISK_STATUS.forEach(s=>counts[s]=list.filter(r=>r.status===s).length);
  let html=pageHead('风险登记册',`按概率与影响分级 · ${counts['开放']||0} 项开放风险`,'<button class="btn btn-primary" data-action="new-risk">登记风险</button>');
  html+=filterBar({ph:'搜索风险描述 / 应对 / 项目',count:list.length+' 条'});
  html+=`<div class="pill-tabs">`+['全部',...RISK_STATUS].map(s=>`<button class="pill ${riskFilter===s?'active':''}" data-rfilter="${s}">${s} ${counts[s]||0}</button>`).join('')+`</div>`;
  
  const shown = riskFilter==='全部'? list : list.filter(r=>r.status===riskFilter);
  const sorted = shown.map(r=>({r,lv:riskLevel(r),p:projectById(r.projectId)})).sort((a,b)=>b.lv.score-a.lv.score);
  html+=`<div class="card tbl-scroll"><table class="tbl"><thead><tr><th>等级</th><th>风险</th><th>项目</th><th>类别</th><th>概率/影响</th><th>责任人</th><th>状态</th><th></th></tr></thead><tbody>`;
  if(!sorted.length) html+=`<tr><td colspan="8"><div class="empty">暂无风险</div></td></tr>`;
  sorted.forEach(({r,lv,p})=>{const cls=lv.lv==='高'?'b-red':lv.lv==='中'?'b-amber':'b-gray';
    html+=`<tr><td><span class="badge ${cls}">${lv.lv}</span></td><td style="min-width:200px"><b>${esc(r.desc)}</b>${r.sourceCommId?`<div class="comm-risk-source">${state.comms.some(c=>c.id===r.sourceCommId)?`<button type="button" class="btn btn-sm btn-ghost" data-action="view-comm" data-id="${esc(r.sourceCommId)}">查看来源沟通</button>`:'<span class="muted">来源沟通已移除，风险记录保留</span>'}</div>`:''}${r.action?`<div class="muted" style="font-size:12px;margin-top:2px">应对：${esc(r.action)}</div>`:''}</td>
      <td class="muted">${esc(p?p.name:'')}</td><td class="muted">${esc(r.category)}</td><td class="muted">${r.prob}/${r.impact}</td>
      <td>${esc(memberById(r.ownerId).name)}</td><td><span class="badge ${r.status==='开放'?'b-amber':r.status==='已缓解'?'b-blue':'b-gray'}">${r.status}</span></td>
      <td><div class="row-actions"><button class="btn btn-sm btn-ghost" data-action="edit-risk" data-id="${r.id}">编辑</button><button class="btn btn-sm btn-ghost" data-action="del-risk" data-id="${r.id}">删除</button></div></td></tr>`;});
  html+=`</tbody></table></div>`;
  return html;
}

function healthAdvice(p,h){
  const ms=msByProject(p.id).filter(m=>m.status!=='已完成'&&m.planDate&&m.planDate<todayStr());
  const hi=risksByProject(p.id).filter(r=>r.status==='开放'&&riskLevel(r).lv==='高');
  const neg=commsByProject(p.id).filter(c=>c.mood==='消极'&&daysBetween(c.date,todayStr())<=30);
  if(hi.length) return `优先处理 ${hi.length} 项高危风险，明确责任人与缓解时限。`;
  if(ms.length) return `聚焦 ${ms.length} 个延期里程碑，重排关键路径并同步客户预期。`;
  if(neg.length) return `近期客户情绪偏负面，建议负责人亲自沟通安抚并给出改进承诺。`;
  if(!projectDeliveryEnded(p)&&p.planEnd&&p.planEnd<todayStr()) return '项目已超计划周期，尽快确认验收或重新排期。';
  return '综合关注，保持沟通频率与进度跟踪。';
}

/* ---------------- View: 回款 ---------------- */
let payFilter='全部';
function payAggList(){
  return visibleProjects().map(p=>{
    const ps=paysByProject(p.id);
    const prod=+p.prodAmt||0, dev=+p.devAmt||0;
    const recvTotal=ps.reduce((s,x)=>s+(+x.receivable||0),0);
    const contract=(prod+dev)||recvTotal; // 产品+开发服务包 读不到时用回款表应收加总兜底
    const collected=ps.reduce((s,x)=>s+(+x.received||0),0);
    const stages=ps.map(x=>({stage:x.stage,amt:+x.receivable||0,paid:num(x.receivable)>0&&num(x.received)>=num(x.receivable)}));
    const cs=p.contractStatus||'已签';
    const noPlan=!ps.length,unverified=noPlan||ps.some(x=>x.receivable==null||x.received==null),overdue=ps.filter(x=>x.receivable!=null&&x.received!=null&&x.receivableDate&&x.receivableDate<todayStr()&&num(x.received)<num(x.receivable)).reduce((n,x)=>n+num(x.receivable)-num(x.received),0);
    const risk=overdue>0?'逾期':noPlan&&contract>0?'待补计划':unverified?'待核实':'';
    return {p,prod,dev,contract,collected,due:contract-collected,rate:contract?collected/contract:0,stages,cs,risk,noPlan,unverified,overdue};
  });
}
function donutChart(data,size){
  size=size||160;const total=data.reduce((s,d)=>s+d.v,0)||1,th=18,r=(size-th)/2,cir=2*Math.PI*r;let acc=0;
  const n=data.filter(d=>d.v).length,gap=n>1?4:0;
  let s=`<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="font-family:inherit">`;
  s+=`<circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="var(--chart-grid)" stroke-width="${th}"/>`;
  data.forEach(d=>{if(!d.v)return;const f=d.v/total,dash=Math.max(f*cir-gap,1);
    s+=`<circle cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${d.c}" stroke-width="${th}" stroke-linecap="round" stroke-dasharray="${dash} ${cir-dash}" stroke-dashoffset="${-acc*cir}" transform="rotate(-90 ${size/2} ${size/2})"><title>${d.v}</title></circle>`;acc+=f;});
  s+=`<text x="${size/2}" y="${size/2+1}" text-anchor="middle" font-size="30" font-weight="700" fill="var(--ink)" style="font-variant-numeric:tabular-nums">${total}</text>`;
  s+=`<text x="${size/2}" y="${size/2+18}" text-anchor="middle" font-size="12" font-weight="500" fill="var(--text-muted)">个项目</text>`;
  s+=`</svg>`;return s;
}
function viewPayments(){
  const agg=payAggList();
  const tc=agg.reduce((s,a)=>s+a.contract,0), tk=agg.reduce((s,a)=>s+a.collected,0);
  const missingCount=agg.filter(a=>a.unverified).length,knownAgg=agg.filter(a=>!a.unverified),knownContract=knownAgg.reduce((n,a)=>n+a.contract,0),knownCollected=knownAgg.reduce((n,a)=>n+a.collected,0);
  const due=tc-tk, rate=knownContract?knownCollected/knownContract:0;
  const overdueTotal=agg.reduce((s,a)=>s+a.overdue,0),overdueCount=agg.filter(a=>a.overdue>0).length;
  let html=pageHead('回款管理','合同与分期回款，由项目经理跟进','<button class="btn btn-primary" data-action="new-payment">添加回款记录</button>');
  html+=filterBar({ph:'搜索客户 / 项目',count:agg.length+' 个项目'});
  html+=`<div class="grid kpis">
    <div class="kpi"><div class="k-label">合同总额</div><div class="k-val">¥${tc.toLocaleString()}</div><div class="k-sub">${agg.length} 个项目</div></div>
    <div class="kpi"><div class="k-label">已录回款</div><div class="k-val" style="color:${knownAgg.length?'var(--accent-light)':'var(--text-body)'}">${knownAgg.length?'¥'+tk.toLocaleString():'待核实'}</div><div class="k-sub">${knownAgg.length?'已录项目回款率 '+Math.round(rate*100)+'%':'回款资料待核实'} · ${missingCount} 个项目资料待补</div></div>
    <div class="kpi"><div class="k-label">合同余额（含待核实）</div><div class="k-val" style="color:var(--accent-light)">¥${due.toLocaleString()}</div><div class="k-sub">合同金额减已录回款，包含 ${missingCount} 个资料待补项目</div></div>
    <div class="kpi"><div class="k-label">已到期未回款</div><div class="k-val" style="color:${overdueTotal>0?'var(--danger-text)':'var(--ink)'}">¥${overdueTotal.toLocaleString()}</div><div class="k-sub">已录分期中已核实的逾期差额 · ${overdueCount} 个项目</div></div>
  </div>`;
  let list=agg.slice();
  if(payFilter==='未回款')list=list.filter(a=>!a.unverified&&a.due>0);
  else if(payFilter==='资料待补')list=list.filter(a=>a.unverified);
  else if(payFilter==='已全额')list=list.filter(a=>!a.unverified&&a.due<=0&&a.contract>0);
  list.sort((a,b)=>b.due-a.due);
  const counts={'全部':agg.length,'未回款':agg.filter(a=>!a.unverified&&a.due>0).length,'资料待补':missingCount,'已全额':agg.filter(a=>!a.unverified&&a.due<=0&&a.contract>0).length};
  html+=`<div class="section-h"><h3>合同与回款台账</h3><span class="tag">按合同余额倒序 · 点击行进项目</span></div>`;
  html+=`<div class="pill-tabs">`+['全部','资料待补','未回款','已全额'].map(f=>`<button class="pill ${payFilter===f?'active':''}" data-payfilter="${f}">${f} ${counts[f]}</button>`).join('')+`</div>`;
  html+=`<div class="card tbl-scroll"><table class="tbl"><thead><tr><th>客户 / 项目</th><th>负责PM</th><th>合同额</th><th>产品金额</th><th>开发&服务包</th><th>已录回款</th><th>合同余额（待核实）</th><th>回款率</th><th>风险</th></tr></thead><tbody>`;
  if(!list.length)html+=`<tr><td colspan="9"><div class="empty">暂无数据</div></td></tr>`;
  list.forEach(a=>{const p=a.p;const rc=CHART_PALETTE[0];
    const dots=a.stages.map(s=>`<span class="sd" style="background:${s.paid?'var(--success-bg)':'var(--surface2)'};color:${s.paid?'var(--success-text)':'var(--text-muted)'};border:1px solid ${s.paid?'var(--success-border)':'var(--line)'}" title="${s.stage} ¥${s.amt.toLocaleString()} ${s.paid?'已回':'未回'}">${s.paid?'':s.stage[0]}</span>`).join('');
    const rk=a.risk==='逾期'?'<span class="badge b-red">逾期</span>':a.risk==='待补计划'?'<span class="badge b-gray">待补计划</span>':a.risk==='待核实'?'<span class="badge b-gray">待核实</span>':'<span class="muted">—</span>';
    html+=`<tr class="clickable" data-open-project="${p.id}"><td><b>${esc(p.client)}</b><div class="muted" style="font-size:12px">${esc(p.name)}</div></td>
      <td>${esc(memberById(p.pmId).name)}</td>
      <td class="num">¥${a.contract.toLocaleString()}</td>
      <td class="num muted">¥${a.prod.toLocaleString()}</td>
      <td class="num muted">¥${a.dev.toLocaleString()}</td>
      <td class="num" style="color:${a.unverified?'var(--text-body)':'var(--accent-light)'}">${a.unverified?'待核实':'¥'+a.collected.toLocaleString()}</td>
      <td class="num" style="color:${a.due>0?'var(--text-body)':'var(--ink3)'}">${a.due>0?'¥'+a.due.toLocaleString():'—'}</td>
      <td>${a.unverified?'待核实':`<span class="hbar"><i style="width:${a.rate*100}%;background:${rc}"></i></span> <b style="color:var(--accent-light)">${Math.round(a.rate*100)}%</b>`}</td>
      <td>${rk}</td></tr>`;});
  html+=`</tbody></table></div>`;
  const pms=[...new Set(agg.map(a=>a.p.pmId))];
  const denom=id=>agg.filter(a=>a.p.pmId===id).reduce((s,a)=>s+a.contract,0);
  const prow=pms.map(id=>{const as=agg.filter(a=>a.p.pmId===id);return{id,name:memberById(id).name,n:as.length,unverified:as.filter(a=>a.unverified).length,overdue:as.reduce((n,a)=>n+a.overdue,0),due:as.reduce((s,a)=>s+a.due,0),rate:denom(id)?as.reduce((s,a)=>s+a.collected,0)/denom(id):0};}).sort((a,b)=>b.due-a.due);
  const mx=Math.max(...prow.map(r=>r.due),1);
  html+=`<div class="section-h"><h3>按负责人汇总合同余额</h3><span class="tag">催收以到期分期差额为准</span></div><div class="card tbl-scroll"><table class="tbl"><thead><tr><th>负责PM</th><th>项目数</th><th>合同余额（含待核实）</th><th style="width:30%">占比</th><th>回款率</th></tr></thead><tbody>`;
  prow.forEach(r=>{html+=`<tr><td><b>${esc(r.name)}</b></td><td class="num">${r.n}</td><td class="num" style="color:${r.due>0?'var(--text-body)':'var(--ink3)'}">¥${r.due.toLocaleString()}<div class="muted"><span style="color:${r.overdue>0?'var(--danger-text)':'inherit'}">逾期 ¥${r.overdue.toLocaleString()}</span> · ${r.unverified} 个待核实</div></td><td><div class="prog"><i style="width:${r.due/mx*100}%;background:${CHART_PALETTE[0]}"></i></div></td><td class="num">${r.unverified?'待核实':Math.round(r.rate*100)+'%'}</td></tr>`;});
  html+=`</tbody></table></div>`;
  const full=agg.filter(a=>!a.unverified&&a.rate>=1&&a.contract>0).length,most=agg.filter(a=>!a.unverified&&a.rate>=0.6&&a.rate<1).length,part=agg.filter(a=>!a.unverified&&a.rate>0&&a.rate<0.6).length,none=agg.filter(a=>!a.unverified&&a.rate<=0&&a.contract>0).length,unknown=agg.filter(a=>a.unverified).length;
  const top=agg.filter(a=>a.due>0).sort((a,b)=>b.due-a.due).slice(0,8);const mxd=Math.max(...top.map(a=>a.due),1);
  html+=`<div class="section-h"><h3>回款分析</h3></div><div class="grid two">
    <div class="card"><div class="section-h" style="margin-top:0"><h3>回款率分布</h3></div><div class="donut-wrap">${donutChart([full,most,part,none,unknown].map((v,i)=>({v,c:CHART_PALETTE[i]})))}
      <div class="donut-legend">${[[CHART_PALETTE[0],'已全额',full],[CHART_PALETTE[1],'大部分',most],[CHART_PALETTE[2],'部分',part],[CHART_PALETTE[3],'未回款',none],[CHART_PALETTE[4],'资料待补',unknown]].map(x=>`<div class="donut-legend-item"><span style="display:inline-flex;align-items:center;gap:8px"><span class="dl-dot" style="background:${x[0]}"></span>${x[1]}</span><span class="dl-val">${x[2]}</span></div>`).join('')}</div></div></div>
    <div class="card"><div class="section-h" style="margin-top:0"><h3>合同余额 TOP8</h3><span class="tag">紫条=合同余额 · 逾期另行标注</span></div>${top.map(a=>`<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px"><span style="width:110px;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(a.p.client)}·${esc(a.p.name)}">${esc(a.p.client)}</span><div class="prog"><i style="width:${a.due/mxd*100}%;background:${CHART_PALETTE[1]}"></i></div><b class="num" style="width:82px;text-align:right;font-size:12px" title="合同余额 ¥${a.due.toLocaleString()}${a.overdue>0?' · 其中逾期 ¥'+a.overdue.toLocaleString():''}">¥${a.due.toLocaleString()}${a.overdue>0?'<small style="display:block;color:var(--danger-text);font-size:11px;font-weight:400">含逾期</small>':''}</b></div>`).join('')}</div>
  </div>`;
  html+=`<div class="section-h"><h3>回款规则提醒</h3></div><div class="card">`;
  const neg=agg.filter(a=>a.risk==='逾期'),missing=agg.filter(a=>a.unverified&&a.contract>0);
  if(neg.length)html+=`<div class="insight warn"><div class="it"> ${neg.length} 个项目存在到期未收齐款项</div><div class="id">${neg.map(a=>`${esc(a.p.client)}·${esc(a.p.name)}（${esc(memberById(a.p.pmId).name)}，到期未收 ¥${a.overdue.toLocaleString()}）`).join('；')}</div></div>`;
  if(missing.length)html+=`<div class="insight warn"><div class="it">${missing.length} 个项目回款资料待补</div><div class="id">合同金额不代表已经到期的应收。请补充分期、应收日与实收情况后再判断。</div></div>`;
  if(!neg.length&&!missing.length)html+=`<div class="insight"><div class="it">已录回款计划暂无逾期提醒</div><div class="id">未到期款项按计划跟进。</div></div>`;
  html+=`</div>`;
  html+=paymentRows();
  return html;
}

/* ---------------- View: 运维 ---------------- */
let opsCalMonth='',opsCalDay='';
function renderOpsCalendar(list){
  const byDay={};
  list.forEach(o=>{if(!o.expiry)return;const k=o.expiry.slice(0,10);(byDay[k]=byDay[k]||[]).push(o);});
  const monthSet=[...new Set(Object.keys(byDay).map(d=>d.slice(0,7)))].sort();
  if(!opsCalMonth) opsCalMonth=todayStr().slice(0,7);
  if(opsCalDay&&(!opsCalDay.startsWith(opsCalMonth+'-')||!byDay[opsCalDay]))opsCalDay='';
  const y=+opsCalMonth.slice(0,4), mo=+opsCalMonth.slice(5,7);
  const prevM = mo===1 ? (y-1)+'-12' : y+'-'+String(mo-1).padStart(2,'0');
  const nextM = mo===12 ? (y+1)+'-01' : y+'-'+String(mo+1).padStart(2,'0');
  let out=`<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap">
    <button class="btn btn-sm" data-calnav="${prevM}">‹ 上月</button>
    <b style="font-size:15px;min-width:90px;text-align:center">${y}年${mo}月</b>
    <button class="btn btn-sm" data-calnav="${nextM}">下月 ›</button>
    <div style="flex:1"></div>
    <span class="muted" style="font-size:12px">有到期的月份：</span>
    ${monthSet.map(m=>`<button class="pill ${opsCalMonth===m?'active':''}" data-calnav="${m}" style="padding:3px 10px;font-size:11px">${m}</button>`).join('')||'<span class="muted">无</span>'}
  </div>`;
  const lead=(new Date(y,mo-1,1).getDay()+6)%7;
  const dim=new Date(y,mo,0).getDate();
  const WD=['一','二','三','四','五','六','日'];
  out+=`<div class="cal" style="max-width:620px">${WD.map(w=>`<div class="cal-h">${w}</div>`).join('')}`;
  for(let i=0;i<lead;i++)out+='<div class="cal-d empty"></div>';
  for(let d=1;d<=dim;d++){
    const key=opsCalMonth+'-'+String(d).padStart(2,'0');
    const ops=byDay[key];
    if(ops){
      const left=daysBetween(todayStr(),key);
      const cls=left<0?'over':left<=30?'soon':'later';
      out+=`<button type="button" class="cal-d has-expiry ${cls}" title="${esc(ops.map(o=>o.client+'·'+o.name).join('、'))}" data-ops-day="${key}" aria-pressed="${opsCalDay===key}" aria-controls="ops-day-details" aria-label="${key}，${ops.length} 项服务到期，查看当日项目"><span class="num">${d}</span><span class="cnt">${ops.length}</span></button>`;
    }else{
      out+=`<div class="cal-d${key===todayStr()?' today':''}"><span class="num">${d}</span></div>`;
    }
  }
  out+='</div>';
  out+=`<div class="gt-legend" style="margin-top:10px"><span><span class="dot" style="background:var(--danger-text)"></span>已超期</span><span><span class="dot" style="background:var(--warning-text)"></span>30天内到期</span><span><span class="dot" style="background:var(--brand)"></span>更晚</span><span><span style="display:inline-block;width:10px;height:10px;border:2px solid var(--brand);border-radius:3px"></span> 今天</span><span class="muted">格内数字=当日到期运维数，点击日期选择项目</span></div>`;
  const selected=byDay[opsCalDay]||[];
  out+=`<section id="ops-day-details" class="ops-day-details" tabindex="-1" aria-label="当日到期服务" ${selected.length?'':'hidden'}>`;
  if(selected.length){out+=`<h4>${esc(opsCalDay)} · ${selected.length} 项服务到期</h4><div class="ops-day-list">`+selected.map(o=>{
   const p=projectById(o.projectId),name=[o.client,p?.name,o.name].filter(Boolean).join(' · ');
   return `<div class="ops-day-row"><span>${esc(name)}</span>${p?`<button class="btn btn-sm" type="button" data-open-project="${esc(p.id)}" aria-label="查看项目：${esc(p.name)}">查看项目</button>`:'<span class="muted">尚未关联项目</span>'}</div>`;
  }).join('')+'</div>';}
  out+='</section>';
  return out;
}
function viewOps(){
  let list=(state.ops||[]).filter(o=>!o.projectId||visibleIds().has(o.projectId));
  if(viewPM!=='all') list=list.filter(o=>o.projectId && visibleIds().has(o.projectId));
  const D=pageDates.of;
  if(D.from||D.to) list=list.filter(o=>o.expiry&&(!D.from||o.expiry>=D.from)&&(!D.to||o.expiry<=D.to));
  if(searchQ){const q=searchQ.toLowerCase();list=list.filter(o=>(o.client||'').toLowerCase().includes(q)||(o.name||'').toLowerCase().includes(q));}
  const left=o=>o.expiry?daysBetween(todayStr(),o.expiry):null;
  const d30=list.filter(o=>left(o)!=null&&left(o)>=0&&left(o)<=30);
  const overAll=list.filter(o=>left(o)!=null&&left(o)<0);
  const knownFee=list.filter(o=>o.fee!=null),knownSrv=list.filter(o=>o.server!=null);const yearFee=knownFee.reduce((s,o)=>s+o.fee,0),yearSrv=knownSrv.reduce((s,o)=>s+o.server,0);
  let html=pageHead('运维台账','服务期限、续费跟进与已录费用','<button class="btn btn-primary" data-action="new-ops">添加运维记录</button>');
  html+=filterBar({page:'of',ph:'搜索客户 / 运维项',count:list.length+' 条'});
  html+='<p class="panel-note">费用未知与明确免费分别展示；未录到期日不判为正常在保。</p>';
  html+=`<div class="grid kpis">
    <div class="kpi"><div class="k-label">运维记录</div><div class="k-val">${list.length}</div><div class="k-sub">运维台账</div></div>
    <div class="kpi"><div class="k-label">30天内到期</div><div class="k-val" style="color:var(--warning-text)">${d30.length}</div><div class="k-sub">续费/补签窗口</div></div>
    <div class="kpi" style="background:var(--danger-bg);border-color:var(--danger-border)"><div class="k-label"> 已超期</div><div class="k-val" style="color:var(--danger-text)">${overAll.length}</div><div class="k-sub">需补签或停服</div></div>
    <div class="kpi"><div class="k-label">已录年运维费</div><div class="k-val">${knownFee.length?'¥'+yearFee.toLocaleString():'待补录'}</div><div class="k-sub">${list.length-knownFee.length} 条费用待补 · 已录服务器费 ${knownSrv.length?'¥'+yearSrv.toLocaleString():'待补录'}</div></div>
  </div>`;
  const bucket=o=>{const l=left(o);if(l==null)return 'unknown';if(l<0)return 'over';if(o.fee===0)return 'free';if(l<=30)return 'd30';if(l<=60)return 'd60';return 'normal';};
  const cols=[['unknown','待补日期','var(--ink3)'],['over',' 已超期','var(--danger-text)'],['d30',' 30天内','var(--warning-text)'],['d60',' 60天内','var(--warning-text)'],['normal',' 正常在保','var(--success-text)'],['free',' 免费运维','var(--ink3)']];
  html+=`<div class="section-h"><h3>到期看板</h3><span class="tag">点击卡片进项目</span></div><div class="kanban">`;
  cols.forEach(([k,t,c])=>{
    const items=list.filter(o=>bucket(o)===k).sort((a,b)=>left(a)-left(b));
    html+=`<div class="kb-col"><div class="kb-h" style="color:${c}">${t} <span class="badge b-gray">${items.length}</span></div>`;
    if(!items.length)html+=`<div class="muted" style="font-size:12px;text-align:center;padding:12px 0">无</div>`;
    items.forEach(o=>{const p=projectById(o.projectId);const l=left(o);const lt=l==null?'日期待补':l<0?`超期${-l}天`:`剩${l}天`;
      html+=`<div class="kb-card" data-open-project="${o.projectId}"><div class="kt">${esc(o.client)}</div><div class="muted" style="font-size:11px;margin-bottom:5px">${esc(p?p.name:'')}</div>
        <div class="km"><span>${fmt(o.expiry)}</span><b style="color:${l==null?'var(--text-body)':l<0?'var(--danger-text)':l<=30?'var(--warning-text)':'var(--ink2)'}">${lt}</b></div>
        <div class="km" style="margin-top:3px"><span>${money(o.fee)}</span><span>${esc(memberById(o.ownerId).name)}</span></div><button class="btn btn-sm" data-action="edit-ops" data-id="${o.id}">编辑运维</button></div>`;});
    html+=`</div>`;});
  html+=`</div>`;
  html+=`<div class="section-h"><h3>到期日历</h3><span class="tag">按月日历 · 点击到期日进项目</span></div><div class="card">${renderOpsCalendar(list)}</div>`;
  const loss=list.filter(o=>o.fee===0);
  html+=`<div class="section-h"><h3>运维规则提醒</h3></div><div class="card">`;
  if(overAll.length)html+=`<div class="insight risk"><div class="it"> ${overAll.length} 个已超运维期</div><div class="id">${overAll.map(o=>`${esc(o.client)}（超期${-left(o)}天）`).join('；')}。仍在服务却已过保，建议补签运维合同或停止支持。</div></div>`;
  if(d30.length)html+=`<div class="insight opp"><div class="it"> ${d30.length} 个 30 天内到期 = 续费商机</div><div class="id">${d30.map(o=>`${esc(o.client)}（${fmt(o.expiry)}）`).join('；')}。到期即续费/增购窗口，可由项目经理核对续费意向。</div></div>`;
  if(loss.length)html+=`<div class="insight warn"><div class="it"> 免费运维 ${loss.length} 个（需核对投入）</div><div class="id">${loss.map(o=>`${esc(o.client)}·服务器费 ¥${o.server==null?'待补录':o.server.toLocaleString()}/年`).join('；')}。费用为 0 表示免费服务；是否亏损还需核对合同权益、服务器费用和实际人工投入。</div></div>`;
  if(!overAll.length&&!d30.length&&!loss.length)html+=`<div class="insight"><div class="it">运维记录检查</div><div class="id">未发现已录入日期下的超期或临期事项；缺失费用和日期仍需补录。</div></div>`;
  html+=`</div>`;
  return html;
}

function legacyWriteDetails(item){
 const value=v=>v===null?'null（空值）':v===''?'""（空字符串）':typeof v==='object'?JSON.stringify(v,null,2):String(v);
 const fields=Object.entries(item.fields||{}).map(([key,v])=>'<dt>'+esc(key)+'</dt><dd><pre style="white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0 10px">'+esc(value(v))+'</pre></dd>').join('');
 return '<details><summary>查看写入字段</summary><p class="muted" style="overflow-wrap:anywhere">新系统记录：'+esc(item.sourceId||'未提供')+'<br>旧表记录：'+esc(item.targetId||item.id||'新建，尚无记录 ID')+'</p><dl>'+fields+'</dl></details>';
}
function legacyPanel(){
 if(currentUser?.role!=='owner')return '';
 if(legacyStatus===null){legacyStatus={loading:true};queueMicrotask(()=>apiJSON('/api/legacy-sync/status').then(x=>{legacyStatus=x;render();}).catch(e=>{legacyStatus={error:e.message};render();}));}
 const status=legacyStatus||{},counts=legacyPlan?.counts||{},labels={create:'新建',created:'新建',update:'更新',updated:'更新',unchanged:'无需更新',conflicts:'冲突',projects:'项目',ops:'运维',pending:'待同步'};
 let h='<div class="section-h"><h3>写回旧表</h3></div><div class="card"><p>新系统是业务录入入口。首次预览确认并成功写回后，后续变更会自动同步；存在冲突或待核对结果时先处理。新表保存成功不代表旧表已同步。</p>';
 if(status.loading)h+='<p class="muted">正在读取同步状态…</p>';else if(status.error)h+='<p class="form-error">'+esc(status.error)+'</p>';else h+='<p class="muted">'+esc(status.enabled===false?'尚未启用旧表写回':status.message||(status.lastError?'上次失败：'+status.lastError:status.uncertain?'有 '+status.uncertain+' 笔结果待核对':status.pending?'新表存在待写回变更':status.initialized?'已完成初始化，暂无待同步变更':'首次写回需要预览确认'))+'</p>';
 h+=`<button class="btn" data-action="legacy-preview" ${legacyBusy?'disabled':''}>预览旧表变更</button>`;
 if(legacyPlan){h+='<p>'+Object.entries(counts).map(([k,v])=>esc(labels[k]||k)+'：'+esc(typeof v==='object'?JSON.stringify(v):v)).join(' · ')+'</p>';const conflicts=legacyPlan.conflicts||[];if(conflicts.length)h+='<div class="form-error">'+conflicts.map(x=>esc(x.reason||x.message||JSON.stringify(x))).join('<br>')+'</div>';const items=legacyPlan.items||[];h+='<div class="tbl-scroll"><table class="tbl"><thead><tr><th>操作</th><th>记录</th><th>说明</th></tr></thead><tbody>'+items.slice(0,100).map(x=>'<tr><td>'+esc(x.deleted?'标记源记录已删除':x.id?'更新':'新建')+'</td><td>'+esc(x.name||x.title||x.projectName||x.fields?.['项目名称']||x.fields?.['客户名称']||x.sourceId||x.id||'')+'</td><td>'+esc(x.reason||x.message||x.summary||(x.kind==='projects'?'项目记录':'运维记录'))+legacyWriteDetails(x)+'</td></tr>').join('')+'</tbody></table></div>';h+=`<button class="btn btn-primary" data-action="legacy-run" ${!legacyPlan.planId||conflicts.length||legacyBusy?'disabled':''}>确认执行本次预览</button>`;}
 return h+'</div>';
}
/* ---------------- 设置与编辑表单 ---------------- */
function viewSettings(){
 const owner=currentUser?.role==='owner';let h=pageHead('设置','成员与统一评分规则 · 销售、开发仅作业务关联')+'<div class="section-h"><h3>成员</h3><div class="spacer"></div><button class="btn" data-action="new-member">添加成员</button></div><div class="card">';
 for(const m of state.members)h+=`<div class="li"><div class="li-body"><b>${esc(m.name)}</b><div class="muted">${esc(m.role)} · ${esc(m.status||'关联人员')}${m._virtual?' · 来自项目关联，尚未登记成员表':''}</div></div>${!m._virtual?`<button class="btn btn-sm" data-action="edit-member" data-id="${m.id}">编辑</button>`:''}</div>`;
 h+='</div><div class="section-h"><h3>健康度权重</h3></div><div class="card"><p class="muted">全员使用同一套权重，由负责人维护，五项合计需为 100。缺失维度标为待补录，完全无数据时显示暂无法评估。</p>';
 for(const [k,v] of Object.entries(state.weights))h+=`<div class="weight-row"><label for="weight-${k}">${DIM_NAME[k]}</label><input id="weight-${k}" type="range" min="0" max="50" step="5" data-w="${k}" value="${v}" ${owner?'':'disabled'}><b data-wv="${k}">${v}</b></div>`;
 h+='<button class="btn btn-primary" data-action="save-weights">保存统一权重</button> <button class="btn" data-action="reset-weights">恢复默认权重</button></div><div class="section-h"><h3>数据状态</h3></div><div class="card"><p>业务数据从服务器读取，保存后回读核对。当前浏览器不持久缓存业务资料。</p><button class="btn" data-action="reload-data">刷新数据</button> <button class="btn" data-action="export-draft">下载当前数据供人工核对</button></div>';
 return h+legacyPanel();
}
const projectOptions=()=>{
 const actor=state.members.find(m=>m.id===(currentUser?.unionId||currentUser?.userId)||m.userId&&m.userId===currentUser?.userId);
 const actorId=actor?.id||currentUser?.unionId||currentUser?.userId;
 // A list's text/manager filter must never remove an editable record's project.
 return state.projects.filter(p=>!p.closed&&(currentUser?.role==='owner'||currentUser?.role==='pm'&&p.pmId===actorId)).map(p=>({value:p.id,label:p.client+' · '+p.name}));
};
const memberOptions=(role)=>state.members.filter(m=>!['停用','离职'].includes(m.status)&&(!role||role.test(m.role))).map(m=>({value:m.id,label:m.name+' · '+m.role}));
const actualPeople=pid=>{const p=projectById(pid);const ids=new Set(p?[p.pmId,...(p.developerIds||[])]:[]);return state.members.filter(m=>ids.has(m.id)).map(m=>({value:m.id,label:m.name}));};
function openModal({title,fields,onSubmit,wide,onReady,onSaved}){
 const root=document.getElementById('modalRoot');const body=fields.map(f=>{const value=f.value??'',id='field-'+f.key;const req=f.required?'required':'';let control;
 if(f.type==='textarea')control=`<textarea id="${id}" name="${f.key}" ${req} ${f.readonly?'readonly':''} placeholder="${esc(f.ph||'')}">${esc(value)}</textarea>`;
 else if(f.type==='select'||f.type==='multiple'){const vals=f.type==='multiple'?(Array.isArray(value)?value:[]):[String(value)];control=`<select id="${id}" name="${f.key}" ${req} ${f.type==='multiple'?'multiple size="4"':''}>${(f.type!=='multiple'&&!f.required?'<option value="">未设置</option>':'')}${(f.options||[]).map(o=>{const v=typeof o==='object'?o.value:o,l=typeof o==='object'?o.label:o;return `<option value="${esc(v)}" ${vals.includes(String(v))?'selected':''}>${esc(l)}</option>`;}).join('')}</select>`;}
 else control=`<input id="${id}" type="${f.type||'text'}" name="${f.key}" value="${esc(value)}" ${req} ${f.readonly?'readonly':''} ${f.min!=null?`min="${f.min}"`:''} ${f.max!=null?`max="${f.max}"`:''} ${f.step?`step="${f.step}"`:''} placeholder="${esc(f.ph||'')}">`;
 return `<div class="field"><label for="${id}">${esc(f.label)}${f.required?' *':''}</label>${control}${f.help?`<small class="muted">${esc(f.help)}</small>`:''}</div>`;}).join('');
 root.innerHTML=`<div class="overlay"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" ${wide?'style="max-width:680px"':''}><div class="modal-h"><h3 id="modalTitle">${esc(title)}</h3><button class="x" type="button" data-close="1" aria-label="关闭">×</button></div><div class="modal-b"><form id="mform">${body}<p id="formError" class="form-error" role="alert"></p></form></div><div class="modal-f"><button class="btn" type="button" data-close="1">取消</button><button class="btn btn-primary" id="msave" type="submit" form="mform">保存并核对</button></div></div></div>`;
 root.querySelectorAll('[data-close]').forEach(el=>el.onclick=()=>{if(!saving)closeModal();});
 const form=document.getElementById('mform');form.onsubmit=async e=>{e.preventDefault();if(saving||syncBlocked){document.getElementById('formError').textContent=syncBlocked?'请先下载草稿，核对服务器记录后重新编辑。':'正在保存，请稍候';return;}form.prepareValidation?.();if(!form.reportValidity())return;const d={};for(const f of fields){const el=form.elements[f.key];d[f.key]=f.type==='multiple'?[...el.selectedOptions].map(o=>o.value):f.type==='number'?(el.value===''?null:Number(el.value)):el.value.trim();}try{const result=await onSubmit(d);if(result!==false){closeModal(true);onSaved?.(d,e.submitter);}else document.getElementById('formError').textContent=saveNotice.text;}catch(err){const error=document.getElementById('formError');error.textContent=err.message;error.scrollIntoView({block:'nearest'});}};
 if(onReady)onReady(form);
 if(window.FormGuard)form._closeGuard=window.FormGuard.attach(form,{root,onDiscard:finishModalClose,canClose:()=>!saving});
 [...form.querySelectorAll('input,select,textarea')].find(el=>!el.closest('[hidden]')&&el.getClientRects().length)?.focus();
 root.onkeydown=e=>{if(e.key==='Escape'&&!saving)closeModal();if(e.key==='Tab'){const els=[...root.querySelectorAll('button,input,select,textarea')].filter(x=>!x.disabled&&!x.hidden&&!x.closest('[hidden]')&&x.getClientRects().length);if(!els.length)return;const first=els[0],last=els[els.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}};
}
function finishModalClose(){document.getElementById('modalRoot').innerHTML='';if(rejectedSyncDraft&&!syncBlocked){rejectedSyncDraft=null;setNotice('success','已放弃本次未保存的修改。');}}
function closeModal(saved=false){if(saving)return false;const form=document.getElementById('mform');if(form?._closeGuard)return form._closeGuard.requestClose({force:saved});if(!saved&&form?.beforeClose&&!form.beforeClose())return false;finishModalClose();return true;}
function toast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._t);t._t=setTimeout(()=>t.classList.remove('show'),3500);}
const field=(key,label,type='text',options={})=>({key,label,type,...options});
function entityForm(k,id,title,fields,defaults={},validate,onReady){const old=state[k].find(r=>r.id===id);openModal({title,wide:true,fields:fields.map(f=>({...f,value:old?.[f.key]??defaults[f.key]??f.value})),onReady,onSubmit:async d=>{if(validate)validate(d,old);if(old)Object.assign(old,d);else state[k].push({id:uid(),...defaults,...d});return persist();}});}
function openTimesheetEntry(id,pid,context={}){
 const old=state.timesheets.find(t=>t.id===id);
 if(old&&old.contributionRole&&!actualPeople(old.projectId).some(p=>p.value===old.memberId)){
  entityForm('timesheets',id,'维护历史工时备注',[field('note','工作说明（人员已移出项目，其他投入信息保留）','textarea')]);return;
 }
 const actor=state.members.find(m=>m.id===(currentUser?.unionId||currentUser?.userId)||m.userId&&m.userId===currentUser?.userId);
 const actorId=actor?.id||currentUser?.unionId||currentUser?.userId;
 const projects=state.projects.filter(p=>!p.closed&&(currentUser?.role==='owner'||p.pmId===actorId));
 if(!projects.length){toast('暂无可填报的项目，请先创建或关联项目。');return;}
 if((old?.projectId||pid)&&!projects.some(p=>p.id===(old?.projectId||pid))){toast('该项目当前不可填报工时。');return;}
 const daily=activeTab==='dash'&&dashSection==='daily',model=daily?dailyAnalysis():null;
 const manager=model&&(model.rows.find(r=>r.id===dailyDetailId)||model.rows.find(r=>r.hasEntries)||model.rows[0]);
 const preferred=old?.memberId||context.memberId||manager?.id||(viewPM!=='all'?viewPM:actorId);
 const chosen=old?.projectId||pid||(context.next?'':projects.find(p=>p.pmId===preferred)?.id||projects[0].id);
 const people=actualPeople(chosen),person=people.some(p=>p.value===preferred)?preferred:chosen?projectById(chosen).pmId:preferred;
 const date=old?.date||context.date||(daily?dailyDate:todayStr());
 const fields=[field('projectId','本条工时所属项目','select',{required:true,value:chosen,options:[{value:'',label:'请选择本条工时所属项目'},...projects.map(p=>({value:p.id,label:(p.client?p.client+' · ':'')+p.name}))],help:'一天参与多个项目时，按项目分别记录实际投入小时。'}),field('memberId','实际投入人员','select',{required:true,value:person,options:[{value:'',label:'请选择实际投入人员'},...people,...(!chosen&&person?[{value:person,label:memberById(person).name}]:[])],help:'本人投入选择项目经理；代录开发投入时选择实际开发人员。'}),field('date','工作日期','date',{required:true,value:date}),field('hours','本项目投入小时','number',{required:true,value:old?.hours??null,min:0.01,max:24,step:'0.01',help:'只填在这个项目上花费的小时，其他项目另录。'}),field('workType','工作类型','select',{options:WORK_TYPE,value:old?.workType||'交付实施'}),field('note','本项目工作内容','textarea',{value:old?.note||'',ph:'填写本次在该项目完成或推进的工作'})];
 openModal({title:old?'编辑项目工时':'按项目填报工时',wide:true,fields,onReady:form=>{
  const modal=form.closest('.modal');modal.classList.add('timesheet-entry-modal');
  const intro=document.createElement('p');intro.className='timesheet-entry-note';intro.textContent=context.next?'上一条工时已保存并核对。日期和人员已保留，请选择下一个项目并填写对应工时。':'每条工时对应一个项目。同一经理同一天可记录多个项目，系统分别汇总并计算当天合计。';form.prepend(intro);
  const total=document.createElement('p');total.className='timesheet-entry-total';total.id='timesheetDayTotal';total.setAttribute('role','status');form.insertBefore(total,document.getElementById('formError'));
  const updateTotal=()=>{const memberId=form.elements.memberId.value,date=form.elements.date.value,hours=Number(form.elements.hours.value)||0;const recorded=state.timesheets.filter(t=>t.id!==old?.id&&t.memberId===memberId&&t.date===date).reduce((n,t)=>n+t.hours,0);total.textContent=memberId&&date?'该人员当天当前可见已录 '+Number(recorded.toFixed(2))+' 小时；加本条后 '+Number((recorded+hours).toFixed(2))+' 小时。跨项目累计不超过 24 小时。':'选择项目、人员和日期后查看当天已录工时。';};
  form.elements.projectId.onchange=()=>{const el=form.elements.memberId,previous=el.value,options=actualPeople(form.elements.projectId.value);el.innerHTML='<option value="">请选择实际投入人员</option>'+options.map(p=>`<option value="${esc(p.value)}">${esc(p.label)}</option>`).join('');el.value=options.some(p=>p.value===previous)?previous:'';updateTotal();};
  for(const key of ['memberId','date','hours'])form.elements[key].addEventListener('input',updateTotal);updateTotal();
  if(!old){const next=document.createElement('button');next.type='submit';next.setAttribute('form','mform');next.className='btn';next.dataset.continueEntry='true';next.textContent='保存并继续填下一项目';modal.querySelector('.modal-f').insertBefore(next,document.getElementById('msave'));}
 },onSubmit:async d=>{
  if(!projects.some(p=>p.id===d.projectId))throw new Error('请选择可维护的项目。');
  if(!actualPeople(d.projectId).some(p=>p.value===d.memberId))throw new Error('实际投入人员必须为该项目 PM 或关联开发，请重新选择。');
  if(!Number.isFinite(d.hours)||d.hours<=0||d.hours>24)throw new Error('请填写大于 0 且不超过 24 的项目投入小时。');
  const total=state.timesheets.filter(t=>t.id!==old?.id&&t.memberId===d.memberId&&t.date===d.date).reduce((n,t)=>n+t.hours,0)+d.hours;
  if(total>24)throw new Error('同一人员当日跨项目累计工时不能超过 24 小时。');
  if(old)Object.assign(old,d);else state.timesheets.push({id:uid(),...d});
  return persist();
 },onSaved:(d,submitter)=>{
  if(daily){dailyDate=d.date;dailyDetailId=d.memberId;render();}
  if(!old&&submitter?.dataset?.continueEntry==='true')openTimesheetEntry(undefined,undefined,{date:d.date,memberId:d.memberId,next:true});
 }});
}
function paymentRows(pid){const rows=pid?paysByProject(pid):state.payments.filter(x=>visibleIds().has(x.projectId));let h=`<div class="section-h"><h3>分期回款记录</h3><div class="spacer"></div><button class="btn btn-sm" data-action="new-payment" data-pid="${pid||''}">添加回款记录</button></div><div class="card tbl-scroll"><table class="tbl"><thead><tr><th>项目 / 期次</th><th>应收</th><th>已回</th><th>应收日期</th><th>实际回款日</th><th>状态</th><th></th></tr></thead><tbody>`;for(const r of rows){const due=Math.max(0,num(r.receivable)-num(r.received));h+=`<tr><td>${esc(projectById(r.projectId)?.name||'')} · ${esc(r.stage)}</td><td>${r.receivable==null?'待补录':'¥'+r.receivable.toLocaleString()}</td><td>${r.received==null?'待核实':'¥'+r.received.toLocaleString()}</td><td>${fmt(r.receivableDate)}</td><td>${fmt(r.receivedDate)}</td><td>${r.receivable==null?'待补录':r.received==null?'待核实':due===0?'已收齐':r.receivableDate&&r.receivableDate<todayStr()?'<span class="badge b-red">逾期未收齐</span>':num(r.received)>0?'部分回款':'未回款'}</td><td><button class="btn btn-sm" data-action="edit-payment" data-id="${r.id}">编辑</button></td></tr>`;}return h+(!rows.length?'<tr><td colspan="7" class="muted">暂无回款记录</td></tr>':'')+'</tbody></table></div>';}
function viewArchives(){const rows=archivedProjects();return pageHead('已关闭项目','留档只读，不参与日常统计；需要修改时由负责人先重新打开。')+`${filterBar({ph:'搜索已关闭项目 / 客户'})}<div class="card tbl-scroll"><table class="tbl"><thead><tr><th>项目</th><th>客户</th><th>关闭类型</th><th>原因</th><th>关闭日期</th></tr></thead><tbody>${rows.map(p=>`<tr class="clickable" data-open-project="${p.id}"><td>${esc(p.name)}</td><td>${esc(p.client)}</td><td>${esc(p.closed.type)}</td><td>${esc(p.closed.reason)}</td><td>${fmt(p.closed.date)}</td></tr>`).join('')||'<tr><td colspan="5" class="muted">暂无已关闭项目</td></tr>'}</tbody></table></div>`;}
function budgetHistory(p){const h=projectHistory[p.id];if(!h){projectHistory[p.id]={loading:true};queueMicrotask(()=>loadProjectHistory(p.id));return '<div class="muted">正在读取评估记录…</div>';}if(h.error)return '<div class="muted">评估记录读取失败：'+esc(h.error)+'</div>';if(h.loading)return '<div class="muted">正在读取评估记录…</div>';return `<div class="section-h"><h3>评估调整记录</h3><span class="tag">首次受保护记录的评估：${h.originalEstDays??'未评估'} 人天</span></div><p class="muted">历史导入项目以系统首次留存值为基线，不推断此前调整。</p>${(h.entries||[]).map(x=>`<div class="li"><div class="li-body"><b>${x.from??'未评估'} → ${x.to??'未评估'} 人天</b><div>${esc(x.reason||'')}</div><div class="muted">${esc(x.date||'')} · ${esc(x.actor?.name||'')}</div></div></div>`).join('')||'<div class="muted">暂无评估调整记录</div>'}`;}
function handleAction(action,id,pid){
 if(action==='dismiss-save-notice'){dismissSaveNotice();return;}
 if(action==='view-comm'){openCommunicationDetail(id);return;}
 if(action==='convert-comm-risk'){openCommunicationRisk(id);return;}
 if(isWriteAction(action)&&!canDo(action,id,pid)){toast(saving?'正在保存，请稍候':syncBlocked?'请先核对服务器数据，当前草稿已保留':closedActionProject(action,id,pid)?'项目已关闭留档，请由负责人重新打开后修改':READ_ONLY_UI?'系统处于只读模式':'此操作由负责人处理');return;}
 if(handleWorkloadAction(action,id,pid))return;
 const now=todayStr(),pm=currentUser?.unionId||currentUser?.userId||'',project=field('projectId','所属项目','select',{options:projectOptions(),required:true}),person=(key,label)=>field(key,label,'select',{options:memberOptions()}),text=(k,l,required=false)=>field(k,l,'textarea',{required}),date=(k,l)=>field(k,l,'date'),nonnegative=(k,l)=>field(k,l,'number',{min:0,step:'0.01'});
 if(action==='logout'){if(saving){toast('正在保存，请保存结束后退出');return;}if(syncBlocked&&!confirm('当前有尚未核对的草稿，请先下载。确定退出并清除当前视图？'))return;apiJSON('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(()=>{authToken=null;currentUser=null;invalidateWorkloads();state=emptyState();lastSync=null;lastWeights=null;settingsVersion=null;projectHistory={};entryAudit={};legacyPlan=null;legacyStatus=null;syncBlocked=false;setNotice('','');showLoginLanding();}).catch(e=>setNotice('error','退出未完成：'+e.message));return;}
 if(action==='legacy-preview'||action==='legacy-run'){if(currentUser?.role!=='owner'||READ_ONLY_UI||legacyBusy||saving||syncBlocked)return;if(action==='legacy-run'&&!legacyPlan?.planId)return;legacyBusy=true;const endpoint=action==='legacy-preview'?'preview':'run';apiJSON('/api/legacy-sync/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(endpoint==='run'?{planId:legacyPlan.planId}:{})}).then(x=>{if(endpoint==='preview')legacyPlan=x;else{legacyPlan=null;legacyStatus=x.status||x;setNotice('success','本次旧表写回已执行，请核对同步结果。');}}).catch(e=>setNotice('error','旧表写回：'+e.message)).finally(()=>{legacyBusy=false;render();});render();return;}
 if(action==='export-draft'||action==='export'){downloadDraft();return;}
 if(action==='reload-data'){if(saving)return;if(syncBlocked&&!confirm('请先下载草稿。重新读取会用服务器数据替换当前草稿，是否继续？'))return;refreshFromAPI().then(()=>{syncBlocked=false;closeModal(true);setNotice('info','已重新读取服务器数据，请人工合并需要保留的改动。');}).catch(e=>setNotice('error',e.message));return;}
 if(action==='new-project'||action==='edit-project'||action==='edit-plan'){openProjectEditor(id,action==='edit-plan'?'plan':'basic');return;}
 if(action==='export-plan'){exportProjectPlan(id);return;}
 if(action==='plan-template'){try{downloadPlanWorkbook(null,true);}catch(e){toast(e.message);}return;}
 if(action==='new-ts'||action==='edit-ts'){openTimesheetEntry(id,pid);return;}
 if(action==='new-comm'||action==='edit-comm'){entityForm('comms',id,id?'编辑沟通':'新增沟通',[project,date('date','沟通日期'),person('memberId','沟通人'),field('contact','客户联系人'),field('source','来源','select',{options:COMM_SOURCE}),text('summary','纪要摘要',true),field('keywords','关键词'),field('mood','客户情绪（人工判断）','select',{options:MOOD}),text('brief','简要总结（纯文本）'),text('todos','待办事项'),text('riskHint','风险提示（需人工确认）'),text('opportunity','商机线索（需人工确认）'),field('link','原文链接','url')],{projectId:pid||projectOptions()[0]?.value||'',date:now,memberId:pm,source:'手工',mood:''});return;}
 if(action==='new-milestone'||action==='edit-milestone'){entityForm('milestones',id,id?'编辑里程碑':'添加里程碑',[project,field('name','里程碑名称','text',{required:true}),field('planStart','计划开始','date',{required:!id}),field('planDate','计划完成','date',{required:!id}),date('actualDate','实际完成'),field('status','状态','select',{options:MILESTONE_STATUS}),person('ownerId','负责人'),text('deliverable','交付物')],{projectId:pid||projectOptions()[0]?.value||'',ownerId:pm,status:'未开始'},validateMilestoneEntry);return;}
 if(action==='new-risk'||action==='edit-risk'){entityForm('risks',id,id?'编辑风险':'登记风险',[project,text('desc','风险说明',true),field('category','类别','select',{options:RISK_CAT}),field('prob','概率','select',{options:RISK_LV}),field('impact','影响','select',{options:RISK_LV}),text('action','应对措施'),person('ownerId','责任人'),field('status','状态','select',{options:RISK_STATUS})],{projectId:pid||projectOptions()[0]?.value||'',logDate:now,ownerId:pm,category:'进度',prob:'中',impact:'中',status:'开放'});return;}
 if(action==='new-payment'||action==='edit-payment'){entityForm('payments',id,id?'编辑回款':'添加回款',[project,field('stage','回款期次','select',{options:['首付款','上线款','尾款','产品款']}),{...nonnegative('receivable','应收金额'),required:true},nonnegative('received','已回金额（未知请留空）'),date('receivableDate','应收日期'),date('receivedDate','实际回款日期')],{projectId:pid||projectOptions()[0]?.value||'',stage:'首付款',received:null},d=>{if(d.received!=null&&d.received>d.receivable)throw new Error('已回金额不能大于该笔应收金额，请检查期次或金额。');});return;}
 if(action==='new-ops'||action==='edit-ops'){const target=projectById(pid),options=projectOptions();entityForm('ops',id,id?'维护服务期限与运维信息':'登记服务期限与运维信息',[{...project,options},field('client','客户名称','text',{required:true}),field('name','服务名称','text',{required:true}),field('expiry','运维 / 服务到期日','date',{help:'用于项目看板续签提醒，提前 30 天开始；未知请留空。完成续签后更新为新的服务到期日。'}),nonnegative('fee','年运维费（0为免费，空为未知）'),nonnegative('server','年服务器费（未知请留空）'),person('ownerId','运维负责人'),text('note','服务范围及备注')],{projectId:pid||options[0]?.value||'',client:target?.client||'',name:target?target.name+'运维服务':'',ownerId:target?.pmId||pm});return;}
 if(action==='new-member'||action==='edit-member'){entityForm('members',id,id?'编辑成员':'登记成员',[field('name','姓名','text',{required:true}),field('role','角色','select',{options:['项目经理',{value:'交付工程师',label:'开发人员（交付工程师）'},'销售']}),field('userId','钉钉 UserId','text',{help:'已有身份标识请准确填写，变更前先核对项目关联。'}),field('unionId','钉钉 UnionId'),field('status','状态','select',{options:['在职','停用']})],{role:'交付工程师',status:'在职',color:PM_COLORS[state.members.length%PM_COLORS.length]},d=>{if(!d.userId&&!d.unionId)throw new Error('请至少填写一个已核实的钉钉身份标识。');});return;}
 if(action==='new-cissue'||action==='edit-cissue'){const p=projectById(id),c=p.customerIssue||{};openModal({title:'客户问题与确认材料',wide:true,fields:[field('type','问题类型','select',{options:['客户未提供资料','客户验收争议','客户频繁变更','客户付款拖延','客户内部协调','其他'],value:c.type||'其他'}),text('desc','问题说明',true),field('link','客户确认材料链接','url',{value:c.link||'',help:'填写可访问的 http/https 链接。已有钉钉附件会保留；此处不代替文件上传。'}),date('fileDate','确认日期')].map(f=>({...f,value:f.value??c[f.key]})),onSubmit:d=>{p.customerIssue={...c,...d,file:attName(c.attachments)||d.link};return persist();}});return;}
 if(action==='del-cissue'){if(confirm('清除客户问题分类和确认链接？已有附件会保留。')){projectById(id).customerIssue=null;persist();}return;}
 if(action==='close-project'){const p=projectById(id);openModal({title:'关闭项目并留档',fields:[field('type','关闭类型','select',{options:['客户问题无法验收','项目烂尾','客户终止合作','商务原因','其他']}),text('reason','关闭原因',true),field('date','关闭日期','date',{value:now,required:true})],onSubmit:d=>{p.closed=d;return persist();}});return;}
 if(action==='reopen-project'){if(confirm('重新打开后，项目及关联记录将重新参与日常统计。')){projectById(id).closed=null;persist();}return;}
 if(action==='save-weights'||action==='reset-weights'){const w=action==='reset-weights'?{...DEFAULT_WEIGHTS}:Object.fromEntries([...document.querySelectorAll('input[data-w]')].map(el=>[el.dataset.w,+el.value]));if(Object.values(w).reduce((n,x)=>n+x,0)!==100){toast('五项权重合计需为 100，请调整后保存');return;}state.weights=w;persist();return;}
 if(/^del-/.test(action)){const map={ts:'timesheets',risk:'risks',comm:'comms',milestone:'milestones',payment:'payments',ops:'ops'};const k=map[action.slice(4)];if(k&&confirm('确认删除这条记录？')){state[k]=state[k].filter(r=>r.id!==id);persist();}return;}
 if(action==='reset-dashboard-filters'){dashboardFilters={from:'',to:'',projectId:'all'};searchQ='';viewPM=currentUser?.role==='owner'?'all':analysisManagerId();render();document.getElementById('dashboard-from')?.focus({preventScroll:true});return;}
 if(action==='toggle-cost'){costExpanded=!costExpanded;render();}else if(action==='clear-search'){searchQ='';if(activeTab==='projects'){projectDetailId=null;projectOrigin=null;}render();}else if(action==='back-dash'){drill=null;activeTab='dash';render();}else if(action==='back-projects'){projectDetailId=null;projectOrigin=null;activeTab='projects';render();}else if(action==='back-project-source'){returnFromProject();}
}

/* ---------------- Global events ---------------- */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-action],[data-open-project],[data-tab],[data-pfilter],[data-rfilter],[data-payfilter],[data-calnav],[data-ops-day],[data-drill],[data-dash-tab],[data-project-section],[data-project-pm],[data-heat-date],[data-heat-range],[data-heat-scope],[data-chart-tooltip],[data-daily-pm],[data-daily-detail],[data-daily-scope]');
  if(!t) return;
  if(t.dataset.heatDate){openHeatDay(t.dataset.heatDate,t.dataset.heatManager,t.dataset.heatScope);return;}
  if(t.dataset.chartTooltip)return;
  if(t.dataset.heatRange&&[7,30,60].includes(Number(t.dataset.heatRange))){heatTo=todayStr();heatFrom=fmt(addDays(TODAY,1-Number(t.dataset.heatRange)));render();document.querySelector('[data-heat-range][aria-pressed="true"]')?.focus({preventScroll:true});return;}
  if(t.dataset.heatScope&&['personal','team'].includes(t.dataset.heatScope)){heatScope=t.dataset.heatScope;render();document.querySelector('[data-heat-scope][aria-pressed="true"]')?.focus({preventScroll:true});return;}
  if(t.dataset.action==='toggle-gantt'){ganttExpanded=!ganttExpanded;render();document.querySelector('[data-action="toggle-gantt"]')?.focus({preventScroll:true});return;}
  if(t.dataset.dailyPm){
   const manager=dailyManagerRoster().find(m=>m.id===t.dataset.dailyPm);
   if(currentUser?.role!=='owner'||!(t.dataset.dailyPm==='all'||manager))return;
   const inDay=DailyWorkload.summarize({...state,date:dailyDate}).managers.some(m=>m.id===t.dataset.dailyPm);
   viewPM=t.dataset.dailyPm;dailyDetailId=null;dailyManagerContext=manager&&!inDay?{id:manager.id,name:manager.name}:null;render();document.querySelector('[data-daily-pm][aria-pressed="true"]')?.focus({preventScroll:true});return;
  }
  if(t.dataset.dailyScope&&['personal','team'].includes(t.dataset.dailyScope)){dailyWorkScope=t.dataset.dailyScope;render();document.querySelector('[data-daily-scope][aria-pressed="true"]')?.focus({preventScroll:true});return;}
  if(t.dataset.dailyDetail){
   if(!dailyAnalysis().rows.some(row=>row.id===t.dataset.dailyDetail))return;
   dailyDetailId=t.dataset.dailyDetail;render();document.querySelector('[data-daily-detail][aria-pressed="true"]')?.focus({preventScroll:true});return;
  }
  if(['daily-prev','daily-next','daily-today'].includes(t.dataset.action)){
   setDailyDate(t.dataset.action==='daily-today'?todayStr():fmt(addDays(dailyDate+'T00:00:00',t.dataset.action==='daily-prev'?-1:1)));
   render();document.querySelector('[data-action="'+t.dataset.action+'"]')?.focus({preventScroll:true});return;
  }
  if(t.dataset.projectPm){
   const id=t.dataset.projectPm;
   if(currentUser?.role!=='owner'||!(id==='all'||state.members.some(m=>m.id===id&&/经理/.test(m.role||''))))return;
   viewPM=id;projectDetailId=null;projectOrigin=null;render();
   document.querySelector('[data-project-pm][aria-pressed="true"]')?.focus({preventScroll:true});return;
  }
  if(t.dataset.dashTab){selectDashSection(t.dataset.dashTab);return;}
  if(t.dataset.projectSection){selectProjectSection(t.dataset.projectSection);return;}
  if(t.dataset.tab){ go(t.dataset.tab); return; }
  if(t.dataset.drill){ drill=t.dataset.drill; activeTab='drill'; render(); window.scrollTo(0,0); return; }
  if(t.dataset.action){ handleAction(t.dataset.action,t.dataset.id,t.dataset.pid); return; }
  if(t.dataset.openProject){openProject(t.dataset.openProject);return;}
  if(t.dataset.pfilter){projFilter=t.dataset.pfilter;projectDetailId=null;projectOrigin=null;render();return;}
  if(t.dataset.rfilter){ riskFilter=t.dataset.rfilter; render(); return; }
  if(t.dataset.payfilter){ payFilter=t.dataset.payfilter; render(); return; }
  if(t.dataset.opsDay){opsCalDay=t.dataset.opsDay;render();document.getElementById('ops-day-details')?.focus({preventScroll:true});return;}
  if(t.dataset.calnav){ opsCalMonth=t.dataset.calnav;opsCalDay='';render();return; }
  if(t.dataset.action){ handleAction(t.dataset.action,t.dataset.id,t.dataset.pid); }
});
document.addEventListener('keydown',e=>{
  const projectTab=e.target.closest?.('[data-project-section]');
  if(projectTab&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){const index=PROJECT_DETAIL_SECTIONS.findIndex(([id])=>id===projectTab.dataset.projectSection),next=e.key==='Home'?0:e.key==='End'?PROJECT_DETAIL_SECTIONS.length-1:(index+(e.key==='ArrowRight'?1:-1)+PROJECT_DETAIL_SECTIONS.length)%PROJECT_DETAIL_SECTIONS.length;e.preventDefault();selectProjectSection(PROJECT_DETAIL_SECTIONS[next][0]);return;}
  const tab=e.target.closest?.('[data-dash-tab]');
  if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  const index=DASH_SECTIONS.findIndex(([id])=>id===tab.dataset.dashTab);
  const next=e.key==='Home'?0:e.key==='End'?DASH_SECTIONS.length-1:(index+(e.key==='ArrowRight'?1:-1)+DASH_SECTIONS.length)%DASH_SECTIONS.length;
  e.preventDefault();selectDashSection(DASH_SECTIONS[next][0]);
});
document.getElementById('pmView').addEventListener('change',e=>{viewPM=e.target.value;if(activeTab==='projects'){projectDetailId=null;projectOrigin=null;}render();});
document.addEventListener('input',e=>{const k=e.target&&e.target.dataset&&e.target.dataset.w;if(!k)return;const b=document.querySelector('[data-wv="'+k+'"]');if(b)b.textContent=e.target.value;});
document.addEventListener('change',e=>{
  if(e.target.id==='daily-date'){if(/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)&&fmt(new Date(e.target.value+'T00:00:00'))===e.target.value)setDailyDate(e.target.value);else toast('请选择有效的工作日期');render();document.getElementById('daily-date')?.focus({preventScroll:true});}
  else if(['heat-from','heat-to'].includes(e.target.id)){
   const value=e.target.value,from=e.target.id==='heat-from'?value:heatFrom,to=e.target.id==='heat-to'?value:heatTo;
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||fmt(new Date(value+'T00:00:00'))!==value||from>to||daysBetween(from,to)>61)toast('请选择有效日期，开始不晚于结束，最多查看 62 天。');
   else {heatFrom=from;heatTo=to;}
   render();document.getElementById(e.target.id)?.focus({preventScroll:true});
  }
  else if(e.target.id==='dashboard-from'||e.target.id==='dashboard-to'){
   const edge=e.target.id==='dashboard-from'?'from':'to',value=e.target.value,next={...dashboardFilters,[edge]:value};
   if(value&&!validFilterDate(value)||next.from&&next.to&&next.from>next.to){e.target.value=dashboardFilters[edge];toast(value&&!validFilterDate(value)?'请选择有效的项目周期日期。':'开始日期不能晚于结束日期，已保留原筛选。');}
   else dashboardFilters=next;
   render();document.getElementById(e.target.id)?.focus({preventScroll:true});
  }
  else if(e.target.id==='dashboard-project'){
   const value=e.target.value;if(value==='all'||dashboardProjectChoices().some(p=>p.value===value))dashboardFilters.projectId=value;else toast('请选择当前视角下可见的项目。');
   render();document.getElementById('dashboard-project')?.focus({preventScroll:true});
  }
  else if(e.target.id==='dashFrom'){if(e.target.value&&e.target.value<=dashTo)dashFrom=e.target.value;else toast('开始日期不能晚于结束日期');render();}
  else if(e.target.id==='dashTo'){if(e.target.value&&e.target.value>=dashFrom)dashTo=e.target.value;else toast('结束日期不能早于开始日期');render();}
  else if(e.target.id==='dashPM'){viewPM=e.target.value;render();}
  else if(e.target.id==='barPM'){viewPM=e.target.value;if(activeTab==='projects'){projectDetailId=null;projectOrigin=null;}render();}
  else if(/^(wf|cf|of)-(from|to)$/.test(e.target.id||'')){
   const [page,edge]=e.target.id.split('-'),previous=pageDates[page];if(!previous)return;
   const value=e.target.value,next={...previous,[edge]:value};
   const valid=!value||/^\d{4}-\d{2}-\d{2}$/.test(value)&&fmt(new Date(value+'T00:00:00'))===value;
   if(!valid||next.from&&next.to&&next.from>next.to){e.target.value=previous[edge];toast(!valid?'请选择有效的日期':'开始日期不能晚于结束日期，已保留原筛选。');}
   else pageDates[page]=next;
   render();document.getElementById(e.target.id)?.focus({preventScroll:true});
  }
});
document.addEventListener('input',e=>{
  if(e.target.id==='dashSearch'||(e.target.dataset&&e.target.dataset.search)){searchQ=e.target.value;if(activeTab==='projects'){projectDetailId=null;projectOrigin=null;}render();const el=document.getElementById(e.target.id);if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}}
});

showMask('正在连接并验证身份…');
WorkloadCharts.installTooltips(document);
ensureLogin().then(()=>refreshFromAPI()).then(()=>{hideMask();afterLogin();}).catch(e=>{state=emptyState();showMask('无法加载系统：'+esc(e.message||String(e))+'<br>请确认服务状态后刷新页面重试。');});
