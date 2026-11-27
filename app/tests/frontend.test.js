'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
function harness(fetchImpl=async()=>{throw new Error('unexpected network request');}){
 const nodes=new Map(),listeners=new Map();
 const node=()=>({innerHTML:'',textContent:'',className:'',value:'',hidden:false,style:{},dataset:{},setAttribute(){},removeAttribute(){},addEventListener(){},focus(){},setSelectionRange(){},classList:{add(){},remove(){}},querySelectorAll(){return[];},querySelector(){return null;}});
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},querySelectorAll(){return[];},querySelector(){return null;},addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},createElement:node};
 const ctx={console,document,fetch:fetchImpl,navigator:{userAgent:'test'},localStorage:{removeItem(){}},URL,URLSearchParams,Blob,queueMicrotask(){},setTimeout,clearTimeout,confirm:()=>true,window:{scrollTo(){}}};
 vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/daily-workload.js'),'utf8'),ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/workload.js'),'utf8'),ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/workload-charts.js'),'utf8'),ctx);vm.runInContext(source.slice(0,source.indexOf('/* ---------------- Global events')),ctx);
 vm.runInContext(`render=()=>{};globalThis.H={renderGanttProject,mapState,toFields,todayStr,projectRenewals,projectRenewalPanel,projectRenewalHint,legacyWriteDetails,changedFields,syncJobs,projectHealth,projectCost,projectIssues,projectDeadline,projectOutstanding,payAggList,payMini,countsAsDelivery,apiRecords,doSync,pd,viewOps,viewDash,viewProjects,viewPayments,viewComms,communicationDetailHTML,viewTimesheet,viewTimesheetRecords,viewDailyTimesheet,managerHeatModel,dailyAnalysis,viewRisks,viewArchives,viewProjectDetail,viewSettings,emptyState,
 set(s){state=s;currentUser={role:'owner',unionId:'pm'};READ_ONLY_UI=false;lastSync=snapshot();lastWeights={...state.weights};settingsVersion='settings-v1';syncBlocked=false;saving=false;saveNotice={kind:'',text:''};viewPM='all';searchQ='';activeTab='dash';dashSection='daily';dailyDate=todayStr();dailyDetailId=null;dailyWorkScope='personal';dailyManagerContext=null;},
 state:()=>state,baseline:()=>lastSync,notice:()=>saveNotice,blocked:()=>syncBlocked,
 async load(token,user){authToken=token;currentUser=user;READ_ONLY_UI=false;return refreshFromAPI();},detail(id){projectDetailId=id;projectHistory[id]={originalEstDays:10,entries:[]};},role(role){currentUser={role,unionId:'pm'};},patch(fn){fn(state);},
 savedForm(spec,d,submitter){let result;const original=openModal;openModal=next=>{result=next;};try{spec.onSaved?.(d,submitter);}finally{openModal=original;}return result;},
 modalFor(action,id,pid){let result;const original=openModal;openModal=spec=>{result=spec;};try{handleAction(action,id,pid);}finally{openModal=original;}return result;}
 };`,ctx);
 const globalStart=source.indexOf('/* ---------------- Global events');
 const bootstrapStart=source.indexOf("showMask('正在连接并验证身份",globalStart);
 vm.runInContext(source.slice(globalStart,bootstrapStart),ctx);
 ctx.H.event=(type,values={})=>{const target={...node(),...values};target.closest=selector=>selector.split(',').some(s=>{const match=s.match(/^\[data-([\w-]+)\]$/);return match&&Object.hasOwn(target.dataset,match[1].replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase()));})?target:null;const event={target,key:values.key,preventDefault(){this.defaultPrevented=true;}};for(const fn of listeners.get(type)||[])fn(event);return event;};
 ctx.H.navigation=()=>vm.runInContext('({tab:activeTab,selected:projectDetailId,section:projectSection,origin:projectOrigin,drill,dashSection})',ctx);
 return ctx.H;
}
const clone=v=>JSON.parse(JSON.stringify(v));
function raw(){return {members:[{id:'mr',_version:'m1',fields:{'姓名':'经理','角色':'项目经理','钉钉UnionId':'pm','状态':'在职'}},{id:'dr',_version:'d1',fields:{'姓名':'开发','角色':'开发','钉钉UnionId':'dev','状态':'在职'}},{id:'sr',_version:'s1',fields:{'姓名':'销售','角色':'销售','钉钉UnionId':'sale','状态':'在职'}}],projects:[{id:'p',_version:'p1',fields:{'项目名称':'虚构项目','客户名称':'虚构公司','项目阶段':'执行交付','负责PM':[{unionId:'pm'}],'开发人员':[{unionId:'dev'}],'销售':[{unionId:'sale'}],'合同状态':'已签','评估人天':10,'产品金额':0,'开发服务包金额':100,'客户问题类型':'客户验收争议','客户问题说明':'需确认','客户确认文件':[{name:'确认.pdf',id:'attachment-1'}],'客户确认链接':'https://example.com/confirm'}}],milestones:[],timesheets:[],risks:[],comms:[],payments:[],ops:[]};}
function setup(h,r=raw()){const s=h.mapState(r);h.set(s);return s;}

test('仅修改变化字段，并保留原生附件和记录版本',()=>{const h=harness(),s=setup(h);s.projects[0].name='新名称';const jobs=clone(h.syncJobs());assert.equal(jobs.length,1);assert.deepEqual(jobs[0].fields,{'项目名称':'新名称'});assert.equal(jobs[0].version,'p1');assert.equal(s.projects[0].customerIssue.attachments[0].id,'attachment-1');assert.ok(!('客户确认文件' in h.toFields('projects',s.projects[0])));});
test('重新打开与清空日期发送显式清空值',()=>{const h=harness(),r=raw();Object.assign(r.projects[0].fields,{'关闭类型':'其他','关闭说明':'旧原因','关闭日期':'2026-01-01','计划完成':'2026-01-01'});const s=setup(h,r);s.projects[0].closed=null;s.projects[0].planEnd='';const patch=clone(h.syncJobs()[0].fields);assert.equal(patch['关闭类型'],null);assert.equal(patch['关闭说明'],'');assert.equal(patch['关闭日期'],null);assert.equal(patch['计划完成'],null);});
test('未关联沟通后续补项目时保留原有字段，只提交关联变化',()=>{const h=harness(),r=raw();r.comms=[{id:'c',_version:'c1',fields:{'主题':'待关联','纪要摘要':'摘要','关键词':'扩容','客户情绪':'消极','待办事项':'确认','商机线索':'待沟通','沟通日期':'2026-10-16'}}];const s=setup(h,r);s.comms[0].projectId='p';assert.deepEqual(clone(h.syncJobs()[0].fields),{'项目':{linkedRecordIds:['p']}});const f=h.toFields('comms',s.comms[0]);assert.equal(f['关键词'],'扩容');assert.equal(f['客户情绪'],'消极');assert.equal(f['待办事项'],'确认');assert.equal(f['商机线索'],'待沟通');});
test('401/403读取失败不伪装为空记录',async()=>{const h=harness(async()=>({ok:false,status:403,json:async()=>({error:'无权访问'})}));await assert.rejects(h.apiRecords('x'),/无权访问/);});
test('409保存冲突保留草稿与旧版本，不显示成功',async()=>{let calls=0;const h=harness(async()=>{calls++;return {ok:false,status:409,json:async()=>({error:'冲突',code:'VERSION_CONFLICT'})};});const s=setup(h);s.projects[0].name='未保存草稿';assert.equal(await h.doSync(),false);assert.equal(calls,1);assert.equal(h.state().projects[0].name,'未保存草稿');assert.equal(h.baseline().projects.p.name,'虚构项目');assert.equal(h.blocked(),true);assert.match(h.notice().text,/人工合并/);});
test('网络未知结果不重建记录，串行保存阻止重复请求',async()=>{let rejectRequest,calls=0;const h=harness(()=>{calls++;return new Promise((_,reject)=>{rejectRequest=reject;});});const s=setup(h);s.projects[0].name='草稿';const a=h.doSync(),b=h.doSync();assert.equal(calls,1);rejectRequest(new Error('断开'));await Promise.all([a,b]);assert.equal(calls,1);assert.equal(h.state().projects[0].name,'草稿');assert.match(h.notice().text,/写入结果未知/);});
test('更新成功必须独立回读并保留新版本',async()=>{const r=raw();let writes=0,reads=0;const tableMap={'EXAMPLE_REF_103':'members','EXAMPLE_REF_024':'projects','EXAMPLE_REF_091':'milestones','EXAMPLE_REF_030':'timesheets','EXAMPLE_REF_077':'risks','EXAMPLE_REF_002':'comms','EXAMPLE_REF_051':'payments','EXAMPLE_REF_038':'ops'};const h=harness(async(url,o={})=>{if(o.method==='PUT'){writes++;const body=JSON.parse(o.body);assert.deepEqual(body.records[0].fields,{'项目名称':'更新名称'});assert.equal(body.records[0].version,'p1');r.projects[0].fields['项目名称']='更新名称';r.projects[0]._version='p2';return {ok:true,json:async()=>({records:r.projects})};}reads++;if(url==='/api/settings')return {ok:true,json:async()=>({settings:{weights:{progress:30,cost:20,risk:20,customer:15,business:15}},version:'settings-v1'})};const k=tableMap[url.match(/tables\/([^/]+)/)[1]];return {ok:true,json:async()=>({records:r[k]||[]})};});const s=setup(h,r);s.projects[0].name='更新名称';assert.equal(await h.doSync(),true);assert.equal(writes,1);assert.equal(reads,9);assert.equal(h.state().projects[0]._version,'p2');assert.equal(h.notice().kind,'success');});
test('暂无数据不会评为健康100；未填工时不进入人天评分',()=>{const h=harness();h.set(h.emptyState());const p={id:'x',status:'立项',contractStatus:'已签'};assert.equal(h.projectHealth(p).score,null);assert.equal(h.projectHealth(p).level,'待完善');const s=setup(h);s.projects[0].customerIssue=null;assert.equal(h.projectCost(s.projects[0]).status,'待填报');assert.equal(h.projectHealth(s.projects[0]).dims.find(x=>x.key==='cost').active,false);});
test('部分回款仍识别逾期',()=>{const h=harness(),r=raw();r.payments=[{id:'pay',fields:{'项目':{linkedRecordIds:['p']},'期次':'尾款','应收金额':100,'实际回款金额':50,'应收日期':'2000-01-01'}}];const s=setup(h,r);assert.ok(h.projectIssues(s.projects[0]).some(x=>x.tag==='应收逾期'));assert.match(h.viewPayments(),/逾期未收齐/);});
test('人天按原始小时换算；历史开发角色保留，销售不计入',()=>{const h=harness(),s=setup(h);s.timesheets=[{id:'t1',projectId:'p',memberId:'former-dev',hours:.5,contributionRole:'开发'},{id:'t2',projectId:'p',memberId:'sale',hours:8,contributionRole:'销售'}];assert.equal(h.projectCost(s.projects[0]).actualDays,.0625);assert.equal(h.pd(.5),.0625);});
test('空费用不等于免费；关闭项目从运维与工时统计排除',()=>{const h=harness(),r=raw();r.ops=[{id:'o',fields:{'项目':{linkedRecordIds:['p']},'运维标题':'关闭服务','客户名称':'关闭客户','运维费':null,'服务器费':null}}];const s=setup(h,r);assert.equal(s.ops[0].fee,null);assert.match(h.viewOps(),/待补日期/);assert.doesNotMatch(h.viewOps(),/亏损运维/);s.projects[0].closed={type:'其他',reason:'关闭',date:'2026-01-01'};assert.doesNotMatch(h.viewOps(),/关闭客户/);assert.equal(h.syncJobs()[0].fields['关闭类型'],'其他');});
test('各页面可渲染虚构数据，已关联沟通不按记录人隐藏，全文仅在详情展示',()=>{const h=harness(),r=raw();r.comms=[{id:'c',fields:{'项目':{linkedRecordIds:['p']},'主题':'测试','纪要摘要':'其他人记录的内容','沟通日期':'2026-10-16'}}];const s=setup(h,r);h.detail('p');for(const name of ['viewDash','viewProjects','viewPayments','viewComms','viewTimesheet','viewRisks','viewArchives','viewProjectDetail'])assert.equal(typeof h[name](),'string',name);h.role('pm');assert.match(h.viewComms(),/data-action="view-comm" data-id="c"/);assert.doesNotMatch(h.viewComms(),/其他人记录的内容/);assert.match(h.communicationDetailHTML(s.comms[0]),/其他人记录的内容/);assert.equal(typeof h.viewSettings(),'string');});

test('前后端演示契约：创建、修改、认领、共享设置与独立回读',async t=>{
 const os=require('node:os'),{Readable}=require('node:stream'),{createApp}=require('../server');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-frontend-contract-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
 async function inProcess(url,o={}){const req=Readable.from(o.body?[o.body]:[]);Object.assign(req,{url,method:o.method||'GET',headers:{host:'localhost',...Object.fromEntries(Object.entries(o.headers||{}).map(([k,v])=>[k.toLowerCase(),v]))},socket:{remoteAddress:'127.0.0.1'}});let status,body;await app.handler(req,{writeHead(s){status=s;},end(v){body=JSON.parse(String(v));}});return {ok:status>=200&&status<300,status,json:async()=>body};}
 const owner=await (await inProcess('/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-owner'})})).json();
 const h=harness(inProcess);await h.load(owner.token,owner.user);
 let s=h.state();const p=s.projects.find(x=>x.id==='demo-project-1');p.estDays=25;p.budgetReason='新增测试范围';assert.equal(await h.doSync(),true,h.notice().text);
 s=h.state();s.timesheets.push({id:'temp-ts',projectId:'demo-project-1',memberId:'demo-dev-1',date:'2026-10-16',hours:1.5,workType:'开发',note:'演示代录',status:'已提交'});assert.equal(await h.doSync(),true,h.notice().text);assert.equal(h.state().timesheets[0].enteredBy,'演示负责人');assert.equal(h.state().timesheets[0].contributionRole,'开发');
 s=h.state();s.payments.push({id:'temp-pay',projectId:'demo-project-1',stage:'尾款',receivable:100,received:50,receivableDate:'2026-01-01',receivedDate:'2026-10-16'});assert.equal(await h.doSync(),true,h.notice().text);
 s=h.state();s.ops.push({id:'temp-ops',projectId:'demo-project-1',name:'演示运维',client:'虚构客户',fee:null,server:null,expiry:'',ownerId:'demo-pm-1',note:''});assert.equal(await h.doSync(),true,h.notice().text);
 s=h.state();s.comms.push({id:'temp-comm',projectId:'demo-project-1',date:'2026-10-16',memberId:'demo-pm-1',summary:'人工纪要',keywords:'扩容',todos:'确认报价',opportunity:'待确认需求',mood:'消极',source:'手工',link:'https://example.com'});assert.equal(await h.doSync(),true,h.notice().text);
 s=h.state();s.members.push({id:'temp-member',name:'虚构开发乙',userId:'virtual-developer-user',unionId:'virtual-developer-union',role:'交付工程师',status:'在职'});assert.equal(await h.doSync(),true,h.notice().text);
 h.state().weights.cost=25;h.state().weights.progress=25;assert.equal(await h.doSync(),true,h.notice().text);
 const pm=await (await inProcess('/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-pm-1'})})).json();await h.load(pm.token,pm.user);h.state().comms.find(x=>!x.projectId).projectId='demo-project-1';assert.equal(await h.doSync(),true,h.notice().text);assert.equal(h.state().comms.filter(x=>!x.projectId).length,0);
});

test('未录回款计划与实际工时的演示项目统一标为待完善',()=>{const h=harness(),r=raw();delete r.projects[0].fields['客户问题类型'];r.projects[0].fields['计划完成']='2099-12-31';const s=setup(h,r);assert.equal(h.payAggList()[0].risk,'待补计划');assert.equal(h.projectHealth(s.projects[0]).level,'待完善');assert.equal(h.projectHealth(s.projects[0]).score,null);assert.ok(h.projectIssues(s.projects[0]).some(x=>x.tag==='待完善'));assert.match(h.payMini(),/待补回款计划/);assert.doesNotMatch(h.payMini(),/零回款|欠 ¥/);});

test('催收金额取到期分期差额，不使用整个合同余额',()=>{const h=harness(),r=raw();r.projects[0].fields['开发服务包金额']=36000;r.payments=[{id:'pay',fields:{'项目':{linkedRecordIds:['p']},'期次':'首付款','应收金额':10000,'实际回款金额':3000,'应收日期':'2000-01-01'}}];setup(h,r);assert.equal(h.payAggList()[0].due,33000);assert.equal(h.payAggList()[0].overdue,7000);assert.match(h.viewPayments(),/到期未收 ¥7,000/);assert.doesNotMatch(h.viewPayments(),/到期未收 ¥33,000/);});

test('缺里程碑和未人工判断情绪不显示正面结论',()=>{const h=harness(),s=setup(h);const p=s.projects[0];p.customerIssue=null;p.planEnd='2099-12-31';s.comms=[{id:'c',projectId:p.id,date:h.todayStr(),mood:'待判断',summary:'待认领后补充判断',todos:''}];const dims=h.projectHealth(p).dims;assert.equal(dims.find(x=>x.key==='progress').score,null);assert.equal(dims.find(x=>x.key==='customer').active,false);h.detail(p.id);const html=h.viewProjectDetail();assert.match(html,/里程碑资料待补/);assert.match(html,/客户情绪待判断/);assert.doesNotMatch(html,/✅ 进度正常|✅ 沟通良好/);p.planEnd='2000-01-01';assert.ok(h.projectHealth(p).dims.find(x=>x.key==='progress').score<100);s.comms[0].mood='消极';assert.ok(h.projectHealth(p).dims.find(x=>x.key==='customer').score<100);});

test('空实收金额保持待核实，不计零回款或逾期',()=>{const h=harness(),r=raw();r.payments=[{id:'pay',fields:{'项目':{linkedRecordIds:['p']},'期次':'首付款','应收金额':10000,'实际回款金额':null,'应收日期':'2000-01-01'}}];const s=setup(h,r);assert.equal(h.payAggList()[0].overdue,0);assert.equal(h.payAggList()[0].unverified,true);assert.equal(h.payAggList()[0].risk,'待核实');assert.ok(!h.projectIssues(s.projects[0]).some(x=>['应收逾期','零回款'].includes(x.tag)));assert.match(h.viewPayments(),/待核实/);assert.doesNotMatch(h.viewPayments(),/逾期未收齐|存在到期未收齐款项/);assert.equal(h.projectHealth(s.projects[0]).dims.find(x=>x.key==='business').active,false);const details=h.legacyWriteDetails({sourceId:'new-id',id:'old-id',fields:{金额:0,空值:null,人员:[{unionId:'person-id'}],说明:'<script>'}});assert.match(details,/查看写入字段/);assert.match(details,/new-id.*old-id/s);assert.match(details,/null（空值）/);assert.match(details,/person-id/);assert.match(details,/&lt;script&gt;/);assert.doesNotMatch(details,/<script>/);});

function workspaceRaw(){
 const r=raw();
 r.members.push({id:'other-manager-record',fields:{'姓名':'另一位经理','角色':'项目经理','钉钉UnionId':'pm-2','状态':'在职'}});
 r.projects.push({id:'p2',_version:'p2-v1',fields:{...clone(r.projects[0].fields),'项目名称':'第二虚构项目','客户名称':'另一家虚构公司','项目阶段':'需求方案','负责PM':[{unionId:'pm-2'}]}});
 r.projects.push({id:'archived',_version:'archived-v1',fields:{...clone(r.projects[0].fields),'项目名称':'已留档虚构项目','客户名称':'已留档虚构客户','关闭类型':'其他','关闭说明':'虚构归档原因','关闭日期':'2026-10-01'}});
 return r;
}
function panelVisibility(html){return Object.fromEntries([...html.matchAll(/<section\b[^>]*\bid="project-panel-([^"]+)"[^>]*>/g)].map(match=>[match[1],!/\bhidden\b/.test(match[0])]));}

test('项目工作台默认首项与点击选择同步，保存回读保留当前项目和详情分组',async t=>{
 const os=require('node:os'),{Readable}=require('node:stream'),{createApp}=require('../server');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-workspace-regression-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
 async function request(url,options={}){const req=Readable.from(options.body?[options.body]:[]);Object.assign(req,{url,method:options.method||'GET',headers:{host:'localhost',...Object.fromEntries(Object.entries(options.headers||{}).map(([k,v])=>[k.toLowerCase(),v]))},socket:{remoteAddress:'127.0.0.1'}});let status,body;await app.handler(req,{writeHead(value){status=value;},end(value){body=JSON.parse(String(value));}});return {ok:status>=200&&status<300,status,json:async()=>body};}
 const login=await(await request('/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-owner'})})).json();
 const h=harness(request);await h.load(login.token,login.user);h.event('click',{dataset:{tab:'projects'}});
 assert.equal(h.navigation().selected,null);
 const initial=h.viewProjects(),firstId=initial.match(/data-open-project="([^"]+)"/)[1];
 const firstName=h.state().projects.find(p=>p.id===firstId).name;
 assert.equal(initial.match(/id="project-reader-title"[^>]*>([^<]+)</)[1],firstName);
 assert.match(initial,new RegExp('data-action="new-ts" data-pid="'+firstId+'"'));
 const defaults=h.modalFor('new-ts',undefined,firstId);assert.equal(defaults.fields.find(f=>f.key==='projectId').value,firstId);
 assert.equal(h.navigation().selected,null,'默认展示不得改为用户显式选中');
 h.event('click',{dataset:{openProject:'demo-project-1'}});h.event('click',{dataset:{openProject:'demo-project-2'}});h.event('click',{dataset:{projectSection:'business'}});
 assert.match(h.viewProjects(),/id="project-reader-title"[^>]*>虚构青禾数据项目</);
 h.state().projects.find(p=>p.id==='demo-project-2').name='第二项目已更新';
 assert.equal(await h.doSync(),true,h.notice().text);
 assert.equal(h.navigation().selected,'demo-project-2');assert.equal(h.navigation().section,'business');
 assert.match(h.viewProjects(),/id="project-reader-title"[^>]*>第二项目已更新</);
 assert.deepEqual(panelVisibility(h.viewProjects()),{workload:false,delivery:false,business:true,customer:false,analysis:false});
});

test('项目详情五个分组点击和键盘切换仅显示当前面板，切换项目回到交付分组',()=>{
 const h=harness();setup(h,workspaceRaw());h.event('click',{dataset:{tab:'projects'}});h.event('click',{dataset:{openProject:'p'}});
 for(const selected of ['workload','delivery','business','customer','analysis']){
  h.event('click',{dataset:{projectSection:selected}});const html=h.viewProjects();
  assert.deepEqual(panelVisibility(html),Object.fromEntries(['workload','delivery','business','customer','analysis'].map(key=>[key,key===selected])));
  const tab=html.match(new RegExp('<button\\b[^>]*id="project-tab-'+selected+'"[^>]*>'))[0];
  assert.match(tab,/aria-selected="true"/);assert.match(tab,new RegExp('aria-controls="project-panel-'+selected+'"'));assert.match(tab,/tabindex="0"/);assert.equal(h.navigation().selected,'p');
 }
 const event=h.event('keydown',{dataset:{projectSection:'analysis'},key:'Home'});assert.equal(event.defaultPrevented,true);assert.equal(h.navigation().section,'workload');
 h.event('keydown',{dataset:{projectSection:'delivery'},key:'ArrowRight'});assert.equal(h.navigation().section,'business');
 h.event('click',{dataset:{openProject:'p2'}});assert.equal(h.navigation().section,'delivery');assert.equal(h.navigation().selected,'p2');
});

test('外部入口允许查看筛选外留档项目，返回保留归档或问题清单来源',()=>{
 const h=harness();setup(h,workspaceRaw());h.event('click',{dataset:{tab:'projects'}});h.event('click',{dataset:{pfilter:'需求方案'}});
 h.event('click',{dataset:{tab:'archives'}});h.event('click',{dataset:{openProject:'archived'}});
 const html=h.viewProjects();assert.match(html,/当前查看 · 筛选外/);assert.match(html,/返回已关闭项目/);assert.match(html,/data-action="reopen-project" data-id="archived"/);assert.match(html,/虚构归档原因/);
 h.event('click',{dataset:{action:'back-project-source'}});assert.equal(h.navigation().tab,'archives');assert.equal(h.navigation().selected,null);
 h.event('click',{dataset:{drill:'overrun'}});h.event('click',{dataset:{openProject:'p'}});assert.match(h.viewProjects(),/返回问题清单/);
 h.event('click',{dataset:{action:'back-project-source'}});assert.equal(h.navigation().tab,'drill');assert.equal(h.navigation().drill,'overrun');
});

test('主动搜索或筛选清理旧选择，零结果不残留项目详情和编辑入口',()=>{
 const h=harness();setup(h,workspaceRaw());h.event('click',{dataset:{tab:'projects'}});h.event('click',{dataset:{openProject:'p'}});
 h.event('click',{dataset:{pfilter:'需求方案'}});assert.equal(h.navigation().selected,null);assert.match(h.viewProjects(),/id="project-reader-title"[^>]*>第二虚构项目</);
 h.event('click',{dataset:{openProject:'p2'}});h.event('input',{id:'barSearch',value:'完全不存在的项目',dataset:{search:'projects'}});
 const empty=h.viewProjects();assert.equal(h.navigation().selected,null);assert.match(empty,/当前筛选下暂无项目/);assert.doesNotMatch(empty,/id="project-reader-title"|data-action="edit-project"/);assert.match(empty,/data-action="clear-search"/);
 h.event('click',{dataset:{action:'clear-search'}});assert.match(h.viewProjects(),/id="project-reader-title"[^>]*>第二虚构项目</);
 h.event('click',{dataset:{pfilter:'全部'}});h.event('click',{dataset:{openProject:'p'}});h.event('change',{id:'barPM',value:'pm-2'});assert.equal(h.navigation().selected,null);assert.match(h.viewProjects(),/id="project-reader-title"[^>]*>第二虚构项目</);assert.doesNotMatch(h.viewProjects(),/data-open-project="p"/);
});

test('总览日期控件仅属于交付分区，切换分区后保留所选区间',()=>{
 const h=harness();setup(h);h.event('click',{dataset:{tab:'dash'}});
 for(const section of ['g1','g3','g4']){
  h.event('click',{dataset:{dashTab:section}});
  assert.doesNotMatch(h.viewDash(),/id="dash(?:From|To)"|id="dash-range-scope"/,'无日期作用的分区不提供日期筛选');
 }
 h.event('click',{dataset:{dashTab:'g2'}});
 h.event('change',{id:'dashFrom',value:'2020-01-08'});h.event('change',{id:'dashTo',value:'2020-01-09'});
 const html=h.viewDash(),panel=html.match(/<section\b[^>]*\bid="g2"[^>]*>([\s\S]*?)<\/section>/)?.[1];
 assert.ok(panel,'交付分区必须存在');
 for(const id of ['dashFrom','dashTo']){
  assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1);
  assert.match(panel,new RegExp('<input\\b[^>]*id="'+id+'"[^>]*aria-describedby="dash-range-scope"'));
 }
 assert.match(panel,/<label for="dashFrom">预警与负载区间<\/label>/);
 assert.match(panel,/id="dash-range-scope"[^>]*>[^<]*里程碑按计划完成日筛选[^<]*成员工时按所选起止日汇总/);
 h.event('click',{dataset:{dashTab:'g3'}});assert.doesNotMatch(h.viewDash(),/id="dash(?:From|To)"/);
 h.event('click',{dataset:{dashTab:'g2'}});
 const restored=h.viewDash();assert.match(restored,/id="dashFrom"[^>]*value="2020-01-08"/);assert.match(restored,/id="dashTo"[^>]*value="2020-01-09"/);
});

test('交付分区明确区分所选日期、完整自然周和项目累计投入',()=>{
 const h=harness(),s=setup(h);s.projects[0].startDate='2019-12-01';s.projects[0].planEnd='2020-02-01';
 s.milestones=[{id:'inside',projectId:'p',name:'区间内里程碑',planDate:'2020-01-08',status:'未开始'},{id:'outside',projectId:'p',name:'区间外里程碑',planDate:'2020-01-06',status:'未开始'}];
 s.timesheets=[{id:'selected',projectId:'p',memberId:'pm',date:'2020-01-08',hours:8,contributionRole:'PM'},{id:'same-week',projectId:'p',memberId:'pm',date:'2020-01-06',hours:8,contributionRole:'PM'},{id:'previous-week',projectId:'p',memberId:'pm',date:'2019-12-30',hours:16,contributionRole:'PM'}];
 h.event('click',{dataset:{tab:'dash'}});h.event('click',{dataset:{dashTab:'g2'}});h.event('change',{id:'dashFrom',value:'2020-01-08'});h.event('change',{id:'dashTo',value:'2020-01-09'});
 const html=h.viewDash(),between=(text,from,to)=>text.split('<h3>'+from+'</h3>')[1].split('<h3>'+to+'</h3>')[0];
 const milestones=between(html,'里程碑预警','人天投入分布');
 assert.match(milestones,/计划完成日 2020-01-08 ~ 2020-01-09/);assert.match(milestones,/区间内里程碑/);assert.doesNotMatch(milestones,/区间外里程碑/);
 const weekly=between(html,'人力负载 · 每周投入','里程碑预警');
 assert.match(weekly,/整周 2020-01-06 ~ 2020-01-12/);assert.match(weekly,/2 人天/);assert.doesNotMatch(weekly,/12\/30周/);
 const cumulative=between(html,'人天投入分布','成员负载');assert.match(cumulative,/项目累计实际 \/ 当前评估/);assert.match(cumulative,/>4 \/ 10 人天<\/b>/);
 const member=html.split('<h3>成员负载</h3>')[1];assert.match(member,/工时 2020-01-08 ~ 2020-01-09/);assert.match(member,/>1人天<\/span>/);assert.match(member,/在管项目数为当前数量/);assert.doesNotMatch(member,/>[24]人天<\/span>/);
 assert.match(html,/项目完整周期 · 点击查看项目/);assert.match(html,/最多显示最近 26 周/);
 h.event('change',{id:'dashFrom',value:'2019-01-01'});
 const limited=between(h.viewDash(),'人力负载 · 每周投入','里程碑预警');
 assert.match(limited,/整周 2019-07-15 ~ 2020-01-12/,'标签必须展示实际保留的末 26 周，而非未经截断的所选开始日');
 assert.match(limited,/7\/15/);assert.match(limited,/1\/6/);assert.doesNotMatch(limited,/7\/8/);
});

test('项目商务详情将未填产品和开发金额标为待补录，真实零元仍显示零',()=>{
 const cases=[
  {product:undefined,development:null,expected:['待补录','待补录']},
  {product:'',development:0,expected:['待补录','¥0']},
  {product:0,development:undefined,expected:['¥0','待补录']},
  {product:1234,development:0,expected:['¥1,234','¥0']}
 ];
 for(const {product,development,expected} of cases){
  const h=harness(),r=raw(),fields=r.projects[0].fields;
  if(product===undefined)delete fields['产品金额'];else fields['产品金额']=product;
  if(development===undefined)delete fields['开发服务包金额'];else fields['开发服务包金额']=development;
  setup(h,r);h.detail('p');const html=h.viewProjectDetail();
  const value=label=>html.match(new RegExp('<div class="summary-label">'+label+'</div><div class="summary-value">([^<]*)</div>'))?.[1];
  assert.equal(value('产品金额'),expected[0],`产品金额 ${String(product)}`);
  assert.equal(value('开发服务包'),expected[1],`开发服务包金额 ${String(development)}`);
 }
});

function dateOffset(date,days){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
function amountValue(metric){assert.match(metric.value,/^¥[\d,]+(?:\.\d{1,2})?$/,'货币值最多保留两位小数');return Number(metric.value.slice(1).replaceAll(',',''));}
function paymentRecord(id,receivable,received,receivableDate='2099-12-31'){
 return {id,fields:{'项目':{linkedRecordIds:['p']},'期次':'首付款','应收金额':receivable,'实际回款金额':received,'应收日期':receivableDate}};
}

test('完成节点显示计划日期及剩余、今天到期、延期状态，缺计划不推算日期',()=>{
 const h=harness(),s=setup(h),p=s.projects[0],today=h.todayStr();
 for(const [days,note] of [[7,/(剩余|还有|距).*(7)/],[0,/今天|今日/],[-3,/(延期|超期|逾期).*(3)/]]){
  p.planEnd=dateOffset(today,days);const metric=h.projectDeadline(p);
  assert.equal(metric.label,'计划完成日期');assert.equal(metric.value,p.planEnd);assert.match(metric.note,note);
 }
 p.planEnd='';const unknown=h.projectDeadline(p);assert.match(unknown.value,/待补|未填/);assert.doesNotMatch(unknown.note,/剩余|延期\s*\d|超期\s*\d/);
});

test('实际完成日期优先于计划，延期与按期判断以两者对照而非今天',()=>{
 const h=harness(),p=setup(h).projects[0];p.planEnd='2020-01-10';
 p.actualEnd='2020-01-12';const late=h.projectDeadline(p);assert.equal(late.label,'实际完成日期');assert.equal(late.value,'2020-01-12');assert.match(late.note,/2020-01-10/);assert.match(late.note,/(延期|晚于|超期).*2/);assert.doesNotMatch(late.note,/剩余/);
 p.actualEnd='2020-01-10';const ontime=h.projectDeadline(p);assert.equal(ontime.value,'2020-01-10');assert.match(ontime.note,/按期|如期|准时/);
 p.actualEnd='2020-01-08';const early=h.projectDeadline(p);assert.equal(early.value,'2020-01-08');assert.match(early.note,/提前|按期|早于/);
 p.planEnd='';const noPlan=h.projectDeadline(p);assert.equal(noPlan.value,'2020-01-08');assert.doesNotMatch(noPlan.note,/剩余|延期\s*\d|超期\s*\d/);
 p.planEnd=h.todayStr();p.actualEnd=h.todayStr();assert.equal(h.projectDeadline(p).value,h.todayStr(),'今天的实际完成日可正常展示');
 p.actualEnd=dateOffset(h.todayStr(),1);const future=h.projectDeadline(p);assert.equal(future.value,'待核实');assert.match(future.note,new RegExp(p.actualEnd));assert.match(future.note,/晚于今天.*核对/);assert.doesNotMatch(future.note,/按期完成|提前\s*\d|晚于计划\s*\d/,'未来日期不能先被确认为已完成');
});

test('已结项、转运维、关闭项目缺少实际完成日时不继续倒计时',()=>{
 const h=harness(),p=setup(h).projects[0];p.planEnd='2000-01-01';p.actualEnd='';
 for(const state of [{status:'已结项',closed:null},{status:'运维中',closed:null},{status:'执行交付',closed:{type:'其他',reason:'虚构关闭',date:'2020-01-01'}}]){
  Object.assign(p,state);const metric=h.projectDeadline(p);
  if(state.closed)assert.match(metric.note,/关闭.*停止倒计时/);else assert.match(metric.value+' '+metric.note,/实际.*(待补|未填)|待补.*实际/);
  assert.doesNotMatch(metric.note,/(剩余|延期|超期|逾期)\s*\d/,'终态不能按今天持续累加延期天数');
 }
});

test('未回款采用明确合同总额，否则仅在两个金额组成完整时推算，零值不等于缺失',()=>{
 const cases=[
  {contract:36000,product:100,development:200,received:3000,want:33000},
  {contract:0,product:100,development:200,received:0,want:0},
  {contract:null,product:100,development:200,received:30,want:270},
  {contract:undefined,product:0,development:0,received:0,want:0},
  {contract:undefined,product:undefined,development:100,received:0,want:null},
  {contract:null,product:100,development:'',received:0,want:null}
 ];
 for(const item of cases){
  const h=harness(),r=raw(),f=r.projects[0].fields;
  for(const [key,value] of [['合同总额',item.contract],['产品金额',item.product],['开发服务包金额',item.development]]){if(value===undefined)delete f[key];else f[key]=value;}
  r.payments=[paymentRecord('pay',100,item.received)];const p=setup(h,r).projects[0];
  assert.equal(p.contractAmount,item.contract??null);const metric=h.projectOutstanding(p);assert.equal(metric.label,'未回款金额');
  if(item.want===null)assert.equal(metric.value,'待补录');else assert.equal(amountValue(metric),item.want);
 }
});

test('顶部未回款展示合同余额并另注逾期，保留分币精度且超收不显示负余额',()=>{
 const h=harness(),r=raw();r.projects[0].fields['合同总额']=36000;r.projects[0].fields['计划完成']='2099-12-31';r.payments=[paymentRecord('pay',10000,3000,'2000-01-01')];const s=setup(h,r),p=s.projects[0];
 let metric=h.projectOutstanding(p);assert.equal(amountValue(metric),33000);assert.match(metric.note,/其中逾期.*7,000/);
 h.detail('p');const top=h.viewProjectDetail().split('role="tablist"')[0];
 assert.match(top,/<div class="summary-label">计划完成日期<\/div><div class="summary-value">2099-12-31<\/div>/);assert.match(top,/<div class="summary-label">未回款金额<\/div><div class="summary-value">¥33,000(?:\.00)?<\/div>/);assert.match(top,/(逾期|到期未收).*7,000/);
 p.contractAmount=10000;metric=h.projectOutstanding(p);assert.equal(amountValue(metric),7000);assert.match(metric.note,/其中逾期.*7,000/);assert.doesNotMatch(metric.note,/不一致/,'逾期等于合同余额时不应报差异');
 for(const contract of [5000,3000,2000]){p.contractAmount=contract;metric=h.projectOutstanding(p);assert.equal(amountValue(metric),Math.max(0,contract-3000));assert.match(metric.note,/已登记分期逾期.*7,000/);assert.match(metric.note,/与合同余额不一致.*核对/);assert.doesNotMatch(metric.note,/其中逾期/,'逾期大于余额时不能称为余额的其中部分');}
 p.contractAmount=.3;s.payments=[{projectId:'p',receivable:.3,received:.1,receivableDate:'2099-12-31'}];assert.equal(amountValue(h.projectOutstanding(p)),.2);
 s.payments.push({projectId:'p',receivable:0,received:.2,receivableDate:'2099-12-31'});assert.equal(amountValue(h.projectOutstanding(p)),0);
 p.contractAmount=100;s.payments=[{projectId:'p',receivable:100,received:120,receivableDate:'2099-12-31'}];metric=h.projectOutstanding(p);assert.equal(amountValue(metric),0);assert.match(metric.note,/(超收|超合同).*20/);assert.match(metric.note,/核对|核实/);
});

test('回款资料不完整明确待核实，实收日期缺失不会丢失已录金额',()=>{
 const h=harness(),r=raw();r.projects[0].fields['合同总额']=36000;const s=setup(h,r),p=s.projects[0];
 let metric=h.projectOutstanding(p);assert.equal(metric.value,'待核实');assert.match(metric.note,/合同参考余额.*36,000/);assert.match(metric.note,/暂无回款记录/);
 h.detail('p');assert.match(h.viewProjectDetail().split('role="tablist"')[0],/<div class="summary-label">未回款金额<\/div><div class="summary-value">待核实<\/div>/,'未登记回款时顶部不能将参考余额显示为确定欠款');
 s.payments=[{projectId:'p',receivable:10000,received:3000,receivableDate:'2099-12-31',receivedDate:''},{projectId:'p',receivable:26000,received:null,receivableDate:'2099-12-31'}];
 metric=h.projectOutstanding(p);assert.equal(metric.value,'待核实');assert.match(metric.note,/3,000/);
 s.payments=[{projectId:'p',receivable:null,received:3000,receivableDate:'2099-12-31',receivedDate:''}];metric=h.projectOutstanding(p);assert.equal(amountValue(metric),33000);assert.match(metric.note,/分期资料待补.*待核实/);
 s.payments[0].receivable=10000;metric=h.projectOutstanding(p);assert.equal(amountValue(metric),33000);assert.doesNotMatch(metric.note,/待核实|待补/,'缺少实收日期不影响合同余额计算');
});

async function planHarness(t,intercept){
 const os=require('node:os'),{Readable}=require('node:stream'),{createApp}=require('../server'),{TABLES}=require('../lib/backend-adapter');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-plan-save-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}}),requests=[];
 async function request(url,options={}){
  const method=options.method||'GET',body=options.body?JSON.parse(options.body):undefined;requests.push({url,method,body});
  const send=async()=>{
   const req=Readable.from(options.body?[options.body]:[]);Object.assign(req,{url,method,headers:{host:'localhost',...Object.fromEntries(Object.entries(options.headers||{}).map(([k,v])=>[k.toLowerCase(),v]))},socket:{remoteAddress:'127.0.0.1'}});
   let status,result;await app.handler(req,{writeHead(value){status=value;},end(value){result=JSON.parse(String(value));}});return {ok:status>=200&&status<300,status,json:async()=>result};
  };
  return intercept?intercept({url,method,body,send,TABLES}):send();
 }
 const login=await(await request('/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-owner'})})).json();
 const h=harness(request);await h.load(login.token,login.user);requests.length=0;
 return {h,app,requests,TABLES};
}
function addProjectPlan(h){
 const project={id:'temp-plan-project',name:'虚构多阶段项目',client:'虚构阶段客户',pmId:'demo-pm-1',salesIds:[],developerIds:['demo-dev-1'],status:'执行交付',priority:'中',contractStatus:'已签',startDate:'2000-01-01',planEnd:'2000-02-29',actualEnd:'',estDays:10,prodAmt:0,devAmt:100,desc:'用于回归'};
 h.state().projects.push(project);
 h.state().milestones.push(...[
  {id:'temp-stage-1',name:'阶段一',planStart:'2000-01-01',planDate:'2000-01-20'},
  {id:'temp-stage-2',name:'阶段二',planStart:'2000-01-15',planDate:'2000-02-29'}
 ].map(row=>({...row,projectId:project.id,actualDate:'',status:'未开始',ownerId:'demo-pm-1',deliverable:row.name+'交付物'})));
 h.detail(project.id);return project;
}

test('新项目和两个阶段同次保存使用真实关联，独立回读后保持当前项目',async t=>{
 const {h,app,requests,TABLES}=await planHarness(t);addProjectPlan(h);
 assert.equal(await h.doSync(),true,h.notice().text);
 const project=h.state().projects.find(p=>p.name==='虚构多阶段项目');assert.ok(project);assert.notEqual(project.id,'temp-plan-project');assert.equal(h.navigation().selected,project.id);
 const stages=h.state().milestones.filter(m=>m.projectId===project.id);assert.equal(stages.length,2);assert.ok(stages.every(m=>m._version&&m.id===m._recordId&&!m.id.startsWith('temp-')));
 const writes=requests.filter(r=>r.method==='POST');assert.equal(writes.length,3);assert.match(writes[0].url,new RegExp(TABLES.projects));
 for(const req of writes.slice(1)){assert.match(req.url,new RegExp(TABLES.milestones));assert.deepEqual(req.body.records[0].fields['所属项目'],{linkedRecordIds:[project.id]});}
 const lastWrite=requests.findLastIndex(r=>r.method==='POST');assert.equal(requests.slice(lastWrite+1).filter(r=>r.method==='GET').length,9,'每张表与设置必须在所有写入后重新读取');
 assert.equal(h.syncJobs().length,0);assert.equal(h.notice().kind,'success');assert.equal(h.blocked(),false);
 assert.equal(app.store.get().history[project.id].originalEstDays,10,'新项目仍建立原始评估基线');
});

test('多阶段部分失败保留真实项目与未完成草稿，禁止重提和全部成功提示',async t=>{
 for(const mode of ['rejected','unknown'])await t.test(mode,async sub=>{
  let stageWrites=0;
  const {h,app,requests,TABLES}=await planHarness(sub,async({url,method,send,TABLES})=>{
   if(method==='POST'&&url.includes(TABLES.milestones)&&++stageWrites===2){
    if(mode==='unknown'){await send();throw new Error('模拟落库后响应丢失');}
    return {ok:false,status:400,json:async()=>({error:'模拟第二阶段被拒绝',code:'INVALID_INPUT'})};
   }
   return send();
  });
  addProjectPlan(h);assert.equal(await h.doSync(),false);
  const project=h.state().projects.find(p=>p.name==='虚构多阶段项目');assert.notEqual(project.id,'temp-plan-project');assert.equal(h.navigation().selected,project.id);
  const stages=h.state().milestones.filter(m=>m.projectId===project.id);assert.equal(stages.length,2);assert.notEqual(stages[0].id,'temp-stage-1');assert.equal(stages[1].id,'temp-stage-2');
  assert.equal(h.notice().kind,'error');assert.match(h.notice().text,/尚未全部保存|未全部/);assert.match(h.notice().text,/草稿已保留/);if(mode==='unknown')assert.match(h.notice().text,/写入结果未知/);
  assert.equal(h.blocked(),true);const calls=requests.length;await assert.rejects(h.doSync(),/不可保存|核对/);assert.equal(requests.length,calls,'被阻止后不得重提已保存项目或阶段');
  const saved=app.store.get().records[TABLES.milestones];assert.equal(saved.length,mode==='unknown'?2:1);assert.ok(saved.every(row=>row.fields['所属项目'].linkedRecordIds[0]===project.id));
  assert.equal(app.store.get().records[TABLES.projects].filter(row=>row.fields['项目名称']==='虚构多阶段项目').length,1);
 });
});

test('新增未返回真实编号时停止保存阶段，服务器已创建的项目不会自动重建',async t=>{
 const {h,app,requests,TABLES}=await planHarness(t,async({url,method,send,TABLES})=>{
  const response=await send();if(method==='POST'&&url.includes(TABLES.projects))return {ok:true,status:200,json:async()=>({records:[{_version:'missing-id'}]})};return response;
 });
 addProjectPlan(h);assert.equal(await h.doSync(),false);assert.match(h.notice().text,/真实记录编号/);assert.equal(h.blocked(),true);
 assert.equal(requests.filter(r=>r.method==='POST').length,1);assert.equal(app.store.get().records[TABLES.milestones].length,0);
 assert.equal(app.store.get().records[TABLES.projects].filter(row=>row.fields['项目名称']==='虚构多阶段项目').length,1);
 const calls=requests.length;await assert.rejects(h.doSync());assert.equal(requests.length,calls);
});

test('阶段独立回读不一致时保留全部本地计划，不因写入响应成功就清空草稿',async t=>{
 let writes=0;
 const {h,app,requests,TABLES}=await planHarness(t,async({url,method,send,TABLES})=>{
  if(method==='POST'&&url.startsWith('/api/tables/'))writes++;
  const response=await send();
  if(writes===3&&method==='GET'&&url.includes(TABLES.milestones)){
   const body=await response.json();body.records[1].fields['交付物']='模拟回读内容不同';return {...response,json:async()=>body};
  }
  return response;
 });
 addProjectPlan(h);assert.equal(await h.doSync(),false);assert.match(h.notice().text,/独立回读确认/);assert.equal(h.blocked(),true);
 assert.equal(h.state().milestones.find(m=>m.name==='阶段二').deliverable,'阶段二交付物');assert.equal(app.store.get().records[TABLES.milestones].length,2);
 assert.ok(h.state().milestones.every(m=>m._recordId&&m.projectId===h.navigation().selected));
 assert.equal(h.notice().kind,'error');const calls=requests.length;await assert.rejects(h.doSync());assert.equal(requests.length,calls);
});


test('阶段甘特图采用独立计划开始日，支持重叠且缺开始日才回退相邻节点',()=>{
 const h=harness(),s=setup(h);s.projects[0].startDate='2026-10-01';s.projects[0].planEnd='2026-11-30';
 s.milestones=[{id:'one',projectId:'p',name:'需求确认',planStart:'2026-10-01',planDate:'2026-10-20',status:'未开始'},{id:'two',projectId:'p',name:'并行实施',planStart:'2026-10-10',planDate:'2026-11-20',status:'进行中'},{id:'legacy',projectId:'p',name:'旧节点',planDate:'2026-11-30',status:'未开始'}];
 const html=h.renderGanttProject(s.projects[0]);
 assert.match(html,/title="并行实施 2026-10-10~2026-11-20"/);
 assert.match(html,/title="旧节点 2026-11-20~2026-11-30（开始按相邻节点推算）"/);
 assert.doesNotMatch(html,/title="并行实施 2026-10-20/);
});

test('每日分析按本人聚合，代录开发仍在团队明细，旧搜索不缩减日报',()=>{
 const h=harness(),s=setup(h);s.members.push({id:'pm2',name:'第二经理',role:'项目经理'});
 s.timesheets=[{id:'own',projectId:'p',memberId:'pm',date:'2026-10-16',hours:8,contributionRole:'PM',workType:'交付实施',note:'核对上线范围',enteredBy:'经理'},{id:'proxy',projectId:'p',memberId:'dev',date:'2026-10-16',hours:16,contributionRole:'开发',workType:'开发',note:'接口开发',enteredBy:'经理'}];
 h.event('input',{id:'barSearch',value:'不存在的内容',dataset:{search:'1'}});
 h.event('change',{id:'daily-date',value:'2026-10-16'});
 assert.equal(h.dailyAnalysis().totals.hours,8);assert.equal(h.dailyAnalysis().totals.days,1);
 let html=h.viewDash();assert.match(html,/id="dash-tab-daily"[^>]*aria-selected="true"/);assert.match(html,/核对上线范围/);assert.doesNotMatch(html,/接口开发/);assert.match(html,/第二经理/);assert.match(html,/未填报/);
 h.event('click',{dataset:{dailyDetail:'pm2'}});assert.match(h.viewDash(),/所选日期暂无本人投入记录/);
 h.event('click',{dataset:{dailyPm:'pm'}});assert.equal(h.dailyAnalysis().rows.length,1);assert.match(h.viewDash(),/核对上线范围/);
 h.event('click',{dataset:{tab:'timesheet'}});h.event('click',{dataset:{action:'clear-search'}});
 h.event('change',{id:'wf-from',value:'2026-10-16'});h.event('change',{id:'wf-to',value:'2026-10-16'});
 html=h.viewTimesheet();assert.doesNotMatch(html,/timesheet-tab|每日分析/);assert.match(html,/筛选内累计投入/);assert.match(html,/接口开发/);assert.match(html,/>3<small>人天/);
 h.event('click',{dataset:{tab:'dash'}});const key=h.event('keydown',{dataset:{dashTab:'g4'},key:'ArrowRight'});assert.equal(key.defaultPrevented,true);assert.match(h.viewDash(),/id="dash-tab-daily"[^>]*aria-selected="true"/);
});

test('每日分析切日期及经理保留正确归属，历史经理离开名单可恢复全部',()=>{
 const h=harness(),s=setup(h);s.timesheets=[{id:'old',projectId:'p',memberId:'former',date:'2026-10-16',hours:2,contributionRole:'PM',note:'历史工作'}];
 h.event('change',{id:'daily-date',value:'2026-10-16'});h.event('click',{dataset:{dailyPm:'former'}});assert.equal(h.dailyAnalysis().totals.hours,2);
 h.event('click',{dataset:{action:'daily-next'}});assert.equal(h.dailyAnalysis().date,'2026-10-17');assert.equal(h.dailyAnalysis().rows[0].id,'pm');assert.equal(h.dailyAnalysis().totals.entryCount,0);
 h.event('click',{dataset:{action:'daily-prev'}});assert.equal(h.dailyAnalysis().totals.hours,2);
 h.event('change',{id:'daily-date',value:'2026-02-30'});assert.equal(h.dailyAnalysis().date,'2026-10-16');
 h.event('click',{dataset:{action:'daily-today'}});assert.equal(h.dailyAnalysis().date,h.todayStr());
});

test('个人每日分析不会因当前项目经理筛选丢失转交前投入，PM 登录强制本人',()=>{
 const h=harness(),s=setup(h);s.members.push({id:'pm2',name:'第二经理',role:'项目经理'});s.projects[0].pmId='pm2';
 s.timesheets=[{id:'own',projectId:'p',memberId:'pm',date:'2026-10-16',hours:4,contributionRole:'PM',note:'转交前的投入'},{id:'other',projectId:'p',memberId:'pm2',date:'2026-10-16',hours:3,contributionRole:'PM',note:'另一位经理内容'}];
 h.event('change',{id:'daily-date',value:'2026-10-16'});h.event('click',{dataset:{dailyPm:'pm'}});assert.equal(h.dailyAnalysis().totals.hours,4);
 h.role('pm');h.event('change',{id:'barPM',value:'pm2'});h.event('click',{dataset:{dailyPm:'all'}});h.event('click',{dataset:{dailyDetail:'pm2'}});
 const html=h.viewDash();assert.equal(h.dailyAnalysis().rows.length,1);assert.match(html,/转交前的投入/);assert.doesNotMatch(html,/另一位经理内容|data-daily-pm=/);assert.match(html,/当前仅含你有权查看的项目/);
});

test('日报使用全部当日记录，工作内容和名称转义且不执行 HTML',()=>{
 const h=harness(),s=setup(h);s.timesheets=Array.from({length:35},(_,i)=>({id:'t'+i,projectId:'p',memberId:'pm',date:'2026-10-16',hours:0.5,contributionRole:'PM',note:i===34?'<script>最后一条</script>':'任务'+i,workType:'客户沟通'}));
 s.members[0].name='<img onerror="test">';h.event('change',{id:'daily-date',value:'2026-10-16'});
 assert.equal(h.dailyAnalysis().totals.entryCount,35);assert.equal(h.dailyAnalysis().totals.hours,17.5);
 const html=h.viewDash();assert.match(html,/&lt;script&gt;最后一条&lt;\/script&gt;/);assert.match(html,/&lt;img onerror=&quot;test&quot;&gt;/);assert.doesNotMatch(html,/<script>|<img onerror/);
});

test('日报映射统一上海日期与未登记双 ID 人员，日期字面量保持原值',()=>{
 const h=harness(),r=raw();r.projects[0].fields['负责PM']=[{userId:'external-user',name:'历史经理'}];
 r.timesheets=[{id:'utc',fields:{'项目':{linkedRecordIds:['p']},'填报人':[{unionId:'external-union',userId:'external-user',name:'历史经理'}],'日期':'2026-10-16T16:30:00Z','工时数':1,'投入角色':'PM'}},{id:'ms',fields:{'项目':{linkedRecordIds:['p']},'填报人':[{userId:'external-user'}],'日期':Date.parse('2026-10-16T16:30:00Z'),'工时数':2,'投入角色':'PM'}},{id:'literal',fields:{'项目':{linkedRecordIds:['p']},'填报人':[{unionId:'external-union'}],'日期':'2026-10-16','工时数':3,'投入角色':'PM'}}];
 const s=setup(h,r);assert.equal(s.projects[0].pmId,'external-union');assert.equal(s.members.filter(m=>m.name==='历史经理').length,1);assert.deepEqual(clone(s.timesheets.map(t=>t.memberId)),['external-union','external-union','external-union']);
 h.event('change',{id:'daily-date',value:'2026-10-17'});assert.equal(h.dailyAnalysis().totals.hours,3);
 h.event('change',{id:'daily-date',value:'2026-10-16'});assert.equal(h.dailyAnalysis().totals.hours,3);
});

test('每日分析并列团队投入，本人无记录时仍可查看代录开发明细',()=>{
 const h=harness(),s=setup(h);s.timesheets=[{id:'dev',projectId:'p',memberId:'dev',date:'2026-10-16',hours:8,contributionRole:'开发',workType:'开发',note:'团队接口联调',enteredBy:'经理'}];
 h.event('change',{id:'daily-date',value:'2026-10-16'});let model=h.dailyAnalysis();assert.equal(model.totals.entryCount,0);assert.equal(model.totals.team.hours,8);assert.equal(model.rows[0].team.personCount,1);
 let html=h.viewDash();assert.match(html,/负责项目的团队工时/);assert.match(html,/本人填报/);assert.match(html,/所选日期暂无本人投入记录/);
 h.event('click',{dataset:{dailyScope:'team'}});html=h.viewDash();assert.match(html,/团队接口联调/);assert.match(html,/开发<\/strong>/);assert.match(html,/录入：经理/);assert.match(html,/与本人工时可能重叠，不重复相加/);
 h.event('click',{dataset:{dailyScope:'personal'}});assert.doesNotMatch(h.viewDash(),/团队接口联调/);
});

test('每日经理行展示各项目分配，点击具体项目后能返回原日期和工作范围',()=>{
 const h=harness(),s=setup(h);s.projects.push({...s.projects[0],id:'p2',name:'第二项目'});
 s.timesheets=[{id:'a',projectId:'p',memberId:'pm',date:'2026-10-16',hours:3,contributionRole:'PM'},{id:'b',projectId:'p2',memberId:'pm',date:'2026-10-16',hours:5,contributionRole:'PM'}];
 h.event('click',{dataset:{tab:'dash'}});h.event('change',{id:'daily-date',value:'2026-10-16'});
 const html=h.viewDash(),row=html.match(/<button[^>]*data-daily-detail="pm"[\s\S]*?<\/button>/)?.[0];
 assert.match(row,/本人当天参与 2 个项目/);assert.match(row,/data-daily-project="p"[\s\S]*?3 小时/);assert.match(row,/data-daily-project="p2"[\s\S]*?5 小时/);assert.equal((row.match(/<button/g)||[]).length,1);
 assert.match(html,/data-open-project="p2" aria-label="查看项目：第二项目"/);
 h.event('click',{dataset:{dailyScope:'team'}});h.event('click',{dataset:{openProject:'p2'}});assert.equal(h.navigation().selected,'p2');
 h.event('click',{dataset:{action:'back-project-source'}});assert.equal(h.navigation().tab,'dash');assert.equal(h.navigation().dashSection,'daily');assert.equal(h.dailyAnalysis().date,'2026-10-16');assert.match(h.viewDash(),/data-daily-scope="team" aria-pressed="true"/);
});

test('按项目填报继承日报日期与经理，候选项目不被报表搜索截断',()=>{
 const h=harness(),s=setup(h);s.members.push({id:'pm2',name:'第二经理',role:'项目经理'});s.projects.push({...s.projects[0],id:'p2',name:'第二项目',pmId:'pm2'});
 h.event('click',{dataset:{tab:'dash'}});h.event('change',{id:'daily-date',value:'2026-10-12'});h.event('click',{dataset:{dailyDetail:'pm2'}});h.event('input',{id:'barSearch',value:'完全不匹配',dataset:{search:'1'}});
 const form=h.modalFor('new-ts'),get=k=>form.fields.find(f=>f.key===k);assert.equal(get('date').value,'2026-10-12');assert.equal(get('memberId').value,'pm2');assert.equal(get('projectId').value,'p2');assert.equal(get('hours').value,null);
 assert.deepEqual(clone(get('projectId').options.map(o=>o.value)),['','p','p2']);
 h.role('pm');const own=h.modalFor('new-ts');assert.deepEqual(clone(own.fields.find(f=>f.key==='projectId').options.map(o=>o.value)),['','p']);
});

test('保存继续填下一项目保留日期人员，项目、小时和工作内容清空',()=>{
 const h=harness(),s=setup(h);s.projects.push({...s.projects[0],id:'p2',name:'第二项目'});h.event('click',{dataset:{tab:'timesheet'}});
 const form=h.modalFor('new-ts',undefined,'p');const d={projectId:'p',memberId:'pm',date:'2026-10-16',hours:3,workType:'项目管理',note:'第一个项目'};
 assert.equal(h.savedForm(form,d,{}),undefined);
 const next=h.savedForm(form,d,{dataset:{continueEntry:'true'}}),get=k=>next.fields.find(f=>f.key===k).value;
 assert.equal(get('date'),'2026-10-16');assert.equal(get('memberId'),'pm');assert.equal(get('projectId'),'');assert.equal(get('hours'),null);assert.equal(get('note'),'');
 assert.equal(h.dailyAnalysis().date,h.todayStr(),'独立工时填报不改总览日报所选日期');
});

test('项目工时验证跨项目同日累计，不能将非关联经理或空项目入库',async()=>{
 const h=harness(),s=setup(h);s.projects.push({...s.projects[0],id:'p2',name:'第二项目'});s.timesheets=[{id:'existing',projectId:'p',memberId:'pm',date:'2026-10-16',hours:22,contributionRole:'PM'}];
 const form=h.modalFor('new-ts',undefined,'p2');const d={projectId:'p2',memberId:'pm',date:'2026-10-16',hours:3,workType:'项目管理',note:'第二项目'};
 await assert.rejects(form.onSubmit(d),/跨项目累计工时不能超过 24/);assert.equal(s.timesheets.length,1);
 await assert.rejects(form.onSubmit({...d,projectId:''}),/请选择可维护的项目/);
 await assert.rejects(form.onSubmit({...d,memberId:'unrelated'}),/实际投入人员必须/);
 await assert.rejects(form.onSubmit({...d,hours:0}),/大于 0/);assert.equal(s.timesheets.length,1);
});


test('续签提醒逐条按服务到期日计算，30 天含边界，缺失不猜测',()=>{
 const h=harness(),s=setup(h),today=h.todayStr(),shift=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
 s.ops=[{id:'later',projectId:'p',name:'长期服务',expiry:shift(31)},{id:'soon',projectId:'p',name:'临期服务',expiry:shift(30)},{id:'today',projectId:'p',name:'当日服务',expiry:today},{id:'past',projectId:'p',name:'历史服务',expiry:shift(-1)},{id:'missing',projectId:'p',name:'待补服务',expiry:''},{id:'invalid',projectId:'p',name:'异常日期',expiry:'2026-13-01'},{id:'other',projectId:'other',name:'其他项目服务',expiry:today}];
 const rows=h.projectRenewals(s.projects[0]),by=id=>rows.find(x=>x.id===id);
 assert.equal(rows.length,6);assert.equal(by('soon').reminder,today);assert.equal(by('soon').active,true);assert.equal(by('later').active,false);assert.equal(by('today').left,0);assert.equal(by('past').status,'已到期 · 核对续签');assert.equal(by('missing').status,'到期日待补');assert.equal(by('invalid').expiry,'');
 const html=h.projectRenewalPanel(s.projects[0]);assert.match(html,/合同续签提醒/);assert.match(html,/长期服务/);assert.match(html,/待补服务/);assert.doesNotMatch(html,/其他项目服务|未补签/);assert.match(h.projectRenewalHint(s.projects[0]),/续签提醒 3 项/);
 s.projects[0].closed={type:'其他'};assert.ok(h.projectRenewals(s.projects[0]).every(x=>!x.active));assert.doesNotMatch(h.projectRenewalPanel(s.projects[0]),/data-action=/);assert.equal(h.projectRenewalHint(s.projects[0]),'');
});

test('服务续签日期更新后重新计算，项目入口可补日期且输出转义',()=>{
 const h=harness(),s=setup(h),p=s.projects[0];h.detail('p');
 assert.match(h.viewProjectDetail('p'),/登记服务期限/);
 const form=h.modalFor('new-ops',undefined,'p'),field=k=>form.fields.find(x=>x.key===k);
 assert.equal(field('projectId').value,'p');assert.equal(field('client').value,p.client);assert.equal(field('ownerId').value,p.pmId);assert.match(field('expiry').help,/提前 30 天/);
 s.ops=[{id:'op',projectId:'p',name:'<script>alert(1)</script>',expiry:h.todayStr()}];
 assert.match(h.projectRenewalPanel(p),/&lt;script&gt;/);assert.match(h.viewProjects(),/今天到期 · 跟进续签/);
 s.ops[0].expiry=new Date(Date.parse(h.todayStr()+'T00:00:00Z')+365*86400000).toISOString().slice(0,10);
 assert.equal(h.projectRenewals(p)[0].active,false);assert.match(h.projectRenewalPanel(p),/尚未到提醒时间/);
});


test('经理热力图切范围并跳转总览每日分析，返回项目保留工作日期',()=>{
 const h=harness(),s=setup(h);s.projects.push({...s.projects[0],id:'p2',name:'第二项目'});
 s.timesheets=[{id:'a',projectId:'p',memberId:'pm',date:h.todayStr(),hours:3,contributionRole:'PM',note:'验收核对'},{id:'b',projectId:'p2',memberId:'pm',date:h.todayStr(),hours:5,contributionRole:'PM'},{id:'c',projectId:'p',memberId:'dev',date:h.todayStr(),hours:8,contributionRole:'开发'}];
 h.event('click',{dataset:{tab:'dash'}});h.event('click',{dataset:{dashTab:'daily'}});
 let html=h.viewDash();assert.match(html,/id="dash-tab-daily"[^>]*aria-selected="true"/);assert.doesNotMatch(html,/id="dashSearch"|id="dash-tab-workload"/);assert.match(html,/data-heat-manager="pm"/);assert.ok(html.indexOf('id="daily-workload"')<html.indexOf('经理工时对比'));
 h.event('click',{dataset:{heatRange:'7'}});let model=h.managerHeatModel();assert.equal(model.dates.length,7);assert.equal(model.rows[0].hours,8);
 h.event('click',{dataset:{heatScope:'team'}});model=h.managerHeatModel();assert.equal(model.rows[0].hours,16);
 h.event('click',{dataset:{heatDate:h.todayStr(),heatManager:'pm',heatScope:'team',chartTooltip:'tooltip'}});
 assert.equal(h.navigation().dashSection,'daily');assert.equal(h.dailyAnalysis().date,h.todayStr());assert.match(h.viewDash(),/data-daily-scope="team" aria-pressed="true"/);assert.match(h.viewDash(),/验收核对/);
 h.event('click',{dataset:{openProject:'p'}});h.event('click',{dataset:{action:'back-project-source'}});assert.equal(h.navigation().dashSection,'daily');
 h.event('click',{dataset:{tab:'timesheet'}});assert.doesNotMatch(h.viewTimesheet(),/role="tablist"|项目经理每日投入/);
});

test('热力图无记录保留入口，PM不能切到其他经理，日期范围拒绝无效值',()=>{
 const h=harness(),s=setup(h);s.members.push({id:'pm2',name:'第二经理',role:'项目经理'});
 h.event('click',{dataset:{dashTab:'daily'}});h.event('click',{dataset:{heatRange:'30'}});
 const initial=h.managerHeatModel();h.event('change',{id:'heat-from',value:'2000-01-01'});assert.equal(h.managerHeatModel().from,initial.from);
 h.event('change',{id:'heat-to',value:'2026-02-30'});assert.equal(h.managerHeatModel().to,initial.to);
 h.role('pm');h.event('click',{dataset:{dailyPm:'pm2'}});assert.equal(h.managerHeatModel().rows.length,1);assert.equal(h.managerHeatModel().rows[0].id,'pm');
 assert.doesNotMatch(h.viewDash(),/data-heat-pm=/);assert.match(h.viewDash(),/未填报不代表空闲/);
 h.event('click',{dataset:{heatDate:h.todayStr(),heatManager:'pm2',heatScope:'personal'}});assert.equal(h.navigation().dashSection,'daily');
 h.event('click',{dataset:{heatDate:h.todayStr(),heatManager:'pm',heatScope:'personal'}});assert.equal(h.navigation().dashSection,'daily');assert.match(h.viewDash(),/所选日期暂无本人投入记录/);
});


test('热力图历史经理在未填报日保持本人归属，不回退到其他经理',()=>{
 const h=harness(),s=setup(h);s.timesheets=[{id:'history',projectId:'p',memberId:'former',date:'2026-10-16',hours:2,contributionRole:'PM',note:'历史经理工作'}];
 h.event('click',{dataset:{dashTab:'daily'}});h.event('change',{id:'heat-from',value:'2026-10-16'});h.event('change',{id:'heat-to',value:'2026-10-17'});
 h.event('click',{dataset:{heatDate:'2026-10-17',heatManager:'former',heatScope:'personal'}});
 assert.equal(h.dailyAnalysis().rows.find(r=>r.id==='former').hasEntries,false);assert.match(h.viewDash(),/aria-label="former当天工作内容"/);assert.match(h.viewDash(),/所选日期暂无本人投入记录/);
 h.event('click',{dataset:{dashTab:'daily'}});h.event('click',{dataset:{dailyPm:'former'}});h.event('click',{dataset:{heatDate:'2026-10-17',heatManager:'former',heatScope:'personal'}});
 assert.equal(h.dailyAnalysis().rows.length,1);assert.equal(h.dailyAnalysis().rows[0].id,'former');assert.match(h.viewDash(),/aria-label="former当天工作内容"/);
});
