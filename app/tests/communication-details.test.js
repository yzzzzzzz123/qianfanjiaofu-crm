'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const harnessPath=path.join(__dirname,'frontend.test.js'),source=fs.readFileSync(harnessPath,'utf8');
const mod=new Module(harnessPath,module);mod.filename=harnessPath;mod.paths=Module._nodeModulePaths(__dirname);
mod._compile(source.slice(0,source.indexOf('\ntest(')).replace(' return ctx.H;',' ctx.H.eval=code=>vm.runInContext(code,ctx);return ctx.H;')+'\nmodule.exports={harness,raw,setup,clone};',harnessPath);
const {harness,raw,setup,clone}=mod.exports;

function fixture(){
 const h=harness(),r=raw();
 r.comms=[{id:'comm-1',fields:{'项目':{linkedRecordIds:['p']},'主题':'验收范围与后续安排','沟通日期':h.todayStr(),'沟通人':[{unionId:'pm'}],'客户联系人':'客户张经理','来源':'闪记','客户情绪':'中性','关键词':'验收，联调，回款','简要总结':'**双方核对验收范围**，项目经理将跟进联调资料。','风险提示':'风险点：测试资料尚未齐全｜依据：客户表示样本未备齐｜影响：验收时间可能延后','纪要摘要':'只属于详情的纪要开始\n'+('会议逐项讨论的背景内容。'.repeat(80))+'\n只有全文末尾的检索词','待办事项':'确认验收范围；'+('跟进事项细节。'.repeat(25))+'待办全文结尾','商机线索':'讨论二期范围，尚待客户确认。','听记链接':'https://example.invalid/minutes/full-record'}}];
 const state=setup(h,r);h.eval("activeTab='comms';dashSection='g1'");return {h,state,record:state.comms[0]};
}
function installDialog(h){
 h.eval(`
 globalThis.dialogEvents={};globalThis.dialogFocus={opened:0,restored:0,title:0};
 globalThis.dialogRoot=document.getElementById('modalRoot');
 dialogRoot.onkeydown=()=>{throw Error('stale edit-form keyboard handler');};
 globalThis.detailDialog=document.getElementById('commDetailDialog');
 document.activeElement={isConnected:true,focus(){dialogFocus.restored++;}};
 detailDialog.open=false;detailDialog.showModal=function(){this.open=true;dialogFocus.opened++;};
 detailDialog.close=function(){this.open=false;dialogEvents.close?.({target:this});};
 detailDialog.addEventListener=(type,fn)=>dialogEvents[type]=fn;
 document.getElementById('commDetailTitle').focus=()=>dialogFocus.title++;
 globalThis.detailButtons={close:{},edit:{},remove:{},claim:{}};
 dialogRoot.querySelectorAll=selector=>selector==='[data-comm-close]'?[detailButtons.close]:[];
 dialogRoot.querySelector=selector=>({'[data-comm-edit]':detailButtons.edit,'[data-comm-delete]':detailButtons.remove,'[data-comm-claim]':detailButtons.claim})[selector]||null;
 dialogRoot.contains=node=>node===detailDialog&&dialogRoot.innerHTML.includes('id="commDetailDialog"');
 `);
}

test('沟通列表展示关键信息，不把长纪要或原文链接放进列表 DOM',()=>{
 const {h,record}=fixture(),html=h.viewComms();
 for(const value of ['验收范围与后续安排','虚构项目','虚构公司','客户张经理','中性','验收','跟进待办','商机线索','查看详情'])assert.match(html,new RegExp(value));
 assert.doesNotMatch(html,/只属于详情的纪要开始|只有全文末尾的检索词|待办全文结尾/);
 assert.ok(!html.includes(record.summary));assert.ok(!html.includes(record.link));assert.doesNotMatch(html,/听记原文/);
 assert.match(html,/data-action="view-comm" data-id="comm-1" aria-haspopup="dialog"/);
 assert.equal(h.syncJobs().length,0,'display must not alter saved fields');
});

test('全文仍可搜索；打开并关闭详情保留筛选、日期和数据',()=>{
 const {h,state,record}=fixture();h.eval("searchQ='只有全文末尾的检索词';pageDates.cf={from:todayStr(),to:todayStr()}");
 const html=h.viewComms();assert.match(html,/当前 1 条/);assert.doesNotMatch(html,/只属于详情的纪要开始/);
 const before=JSON.stringify(state),filters=h.eval('JSON.stringify({searchQ,pageDates,viewPM,activeTab})');installDialog(h);
 h.event('click',{dataset:{action:'view-comm',id:record.id}});
 assert.equal(h.eval('detailDialog.open'),true);assert.equal(h.eval('dialogFocus.title'),1);
 assert.match(h.eval('dialogRoot.innerHTML'),/只有全文末尾的检索词|待办全文结尾/);
 assert.match(h.eval('dialogRoot.innerHTML'),/href="https:\/\/example.invalid\/minutes\/full-record"[^>]*rel="noopener noreferrer"/);
 h.eval('detailButtons.close.onclick()');
 assert.equal(h.eval('detailDialog.open'),false);assert.equal(h.eval('dialogRoot.innerHTML'),'');assert.equal(h.eval('dialogFocus.restored'),1);
 assert.equal(h.eval('JSON.stringify({searchQ,pageDates,viewPM,activeTab})'),filters);assert.equal(JSON.stringify(state),before);assert.equal(h.viewComms(),html);
});

test('项目中的沟通复用要点卡片，详情仍保留全文',()=>{
 const {h,record}=fixture();h.detail('p');
 const html=h.viewProjectDetail(),customer=html.match(/<section[^>]*id="project-panel-customer"[^>]*>([\s\S]*?)<\/section>/)?.[1];
 assert.ok(customer);assert.match(customer,/验收范围与后续安排|data-action="view-comm"/);assert.doesNotMatch(customer,/只属于详情的纪要开始|听记原文/);
 assert.match(h.communicationDetailHTML(record),/只属于详情的纪要开始/);
});

test('暂隐待认领入口和操作，未关联记录仍保留在数据中',()=>{
 const {h,state}=fixture(),before=JSON.stringify(state.comms[0]);
 h.eval('renderNav()');
 assert.doesNotMatch(h.eval('document.getElementById("nav").innerHTML'),/待认领听记|data-tab="claims"/);
 assert.doesNotMatch(h.viewComms(),/data-tab="claims"|data-action="claim-comm"|认领到项目/);
 state.comms.push({...state.comms[0],id:'unlinked',projectId:''});
 assert.doesNotMatch(h.viewComms(),/data-id="unlinked"/);
 assert.equal(h.modalFor('claim-comm','unlinked'),undefined);
 h.eval('go("claims")');assert.equal(h.navigation().tab,'comms');
 assert.equal(JSON.stringify(state.comms[0]),before);
 assert.equal(state.comms.find(row=>row.id==='unlinked').projectId,'');
});

test('未知与明确未识别分开，不把空白当作没有待办或商机',()=>{
 const {h,record}=fixture();record.todos='';record.opportunity='无';record.mood='待确认';
 const html=h.viewComms();assert.match(html,/待补充/);assert.match(html,/未识别到明确商机/);assert.match(html,/待确认/);assert.doesNotMatch(html,/暂无待办|>无<|badge undefined/);
 record.todos='未识别到明确待办';assert.match(h.viewComms(),/未识别到明确待办/);
});

test('详情转义原文及字段，拒绝脚本链接，保留原有记录内容',()=>{
 const {h,record}=fixture();record.summary='<img src=x onerror="alert(1)">\n完整纪要';record.todos='<script>evil()</script>';record.contact='<客户>';record.link='javascript:alert(1)';
 const before=clone(record),html=h.communicationDetailHTML(record);assert.match(html,/&lt;img/);assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;客户&gt;/);assert.doesNotMatch(html,/<img|<script|javascript:|href=/);assert.match(html,/未提供有效的原文链接/);assert.deepEqual(clone(record),before);
});

test('只读模式仍可看详情，编辑和删除不可通过回调绕过只读限制',()=>{
 const {h,record}=fixture();installDialog(h);h.eval('READ_ONLY_UI=true');h.event('click',{dataset:{action:'view-comm',id:record.id}});
 const html=h.eval('dialogRoot.innerHTML');assert.match(html,/data-comm-edit disabled/);assert.match(html,/data-comm-delete disabled/);assert.doesNotMatch(html,/保存并核对|id="mform"/);
 const before=JSON.stringify(h.state());h.eval('detailButtons.edit.onclick();detailButtons.remove.onclick()');assert.equal(h.eval('detailDialog.open'),true);assert.equal(JSON.stringify(h.state()),before);
});

test('项目经理不能按其他项目 ID 查看沟通详情；缺失记录也不打开弹窗',()=>{
 const {h,state,record}=fixture();installDialog(h);h.role('pm');state.projects[0].pmId='another-manager';
 h.event('click',{dataset:{action:'view-comm',id:record.id}});assert.equal(h.eval('dialogFocus.opened'),0);assert.match(h.eval('document.getElementById("toast").textContent'),/无法查看/);
 h.event('click',{dataset:{action:'view-comm',id:'missing'}});assert.equal(h.eval('dialogFocus.opened'),0);
});

test('Escape、遮罩关闭和编辑衔接正常，旧对话框关闭事件不会清空新表单',()=>{
 const {h,record}=fixture();installDialog(h);h.event('click',{dataset:{action:'view-comm',id:record.id}});
 assert.equal(h.eval('dialogRoot.onkeydown'),null,'native dialog must not inherit the edit form Escape/Tab trap');
 h.eval('dialogEvents.cancel({preventDefault(){}})');assert.equal(h.eval('dialogRoot.innerHTML'),'');assert.equal(h.eval('dialogFocus.restored'),1);
 h.event('click',{dataset:{action:'view-comm',id:record.id}});h.eval('dialogEvents.click({target:{}})');assert.equal(h.eval('detailDialog.open'),true);h.eval('dialogEvents.click({target:detailDialog})');assert.equal(h.eval('dialogRoot.innerHTML'),'');
 h.event('click',{dataset:{action:'view-comm',id:record.id}});h.eval('globalThis.openedForm=null;openModal=spec=>{openedForm=spec;dialogRoot.innerHTML="new-edit-form";};detailButtons.edit.onclick();dialogEvents.close({target:detailDialog})');
 assert.equal(h.eval('openedForm.title'),'编辑沟通');assert.equal(h.eval('dialogRoot.innerHTML'),'new-edit-form');assert.equal(h.eval('openedForm.fields.find(f=>f.key==="summary").value'),record.summary);
});

test('六类要点直接呈现，待办风险商机分别使用语义样式；总结不含 Markdown 标记',()=>{
 const {h,state,record}=fixture(),html=h.viewComms();
 for(const value of ['情绪 · 中性','关键词','简要总结','双方核对验收范围','风险提示','测试资料尚未齐全','转为项目风险','comm-signal-todo','comm-signal-risk','comm-signal-opportunity'])assert.ok(html.includes(value),value);
 assert.ok(!html.includes('**双方'));assert.equal(record.brief,'**双方核对验收范围**，项目经理将跟进联调资料。','display does not mutate source');
 assert.equal(h.toFields('comms',record)['风险提示'],record.riskHint);
 assert.equal(h.toFields('comms',record)['简要总结'],record.brief);assert.equal(h.syncJobs().length,0);
 state.comms[0].riskHint='未识别到明确风险';assert.doesNotMatch(h.viewComms(),/convert-comm-risk|comm-signal-risk/);
 state.comms[0].riskHint='';assert.match(h.viewComms(),/尚未分析/);assert.doesNotMatch(h.viewComms(),/convert-comm-risk|comm-signal-risk/);
});

test('风险转换只打开待确认表单，取消不产生记录；分类概率影响不预设',()=>{
 const {h,state,record}=fixture(),before=JSON.stringify(state),form=h.modalFor('convert-comm-risk',record.id);
 assert.match(form.title,/确认转为项目风险/);
 assert.equal(form.fields.find(f=>f.key==='desc').value,record.riskHint);
 assert.equal(form.fields.find(f=>f.key==='projectId').value,'p');
 for(const key of ['category','prob','impact']){const f=form.fields.find(f=>f.key===key);assert.equal(f.required,true);assert.equal(f.options[0].value,'');assert.equal(f.value,undefined);}
 assert.equal(JSON.stringify(state),before);assert.equal(h.syncJobs().length,0);
});

test('只读风险允许预览但禁止保存；关闭项目、其他经理、未关联或未识别风险不可转入',async()=>{
 const {h,state,record}=fixture();h.eval('READ_ONLY_UI=true');
 const preview=h.modalFor('convert-comm-risk',record.id);assert.match(preview.title,/只读预览/);preview.onReady();assert.equal(h.eval("document.getElementById('msave').disabled"),true);
 await assert.rejects(preview.onSubmit({}),/不能保存/);assert.equal(state.risks.length,0);
 h.eval('READ_ONLY_UI=false');h.role('pm');state.projects[0].pmId='other';assert.equal(h.modalFor('convert-comm-risk',record.id),undefined);
 h.role('owner');state.projects[0].closed={type:'其他'};assert.equal(h.modalFor('convert-comm-risk',record.id),undefined);
 state.projects[0].closed=null;record.projectId='';assert.equal(h.modalFor('convert-comm-risk',record.id),undefined);
 record.projectId='p';record.riskHint='暂无风险';assert.equal(h.modalFor('convert-comm-risk',record.id),undefined);
});

test('转换校验来源项目和人工选择，来源变更时拒绝保存，不生成风险',async()=>{
 const {h,state,record}=fixture(),form=h.modalFor('convert-comm-risk',record.id);
 const d={projectId:'p',desc:record.riskHint,category:'进度',prob:'中',impact:'高',ownerId:'pm',action:'联系客户补齐样本'};
 await assert.rejects(form.onSubmit({...d,projectId:'other'}),/来源沟通的项目/);
 await assert.rejects(form.onSubmit({...d,prob:''}),/确认类别/);
 record.riskHint='新的提示';await assert.rejects(form.onSubmit(d),/来源沟通已变化/);assert.equal(state.risks.length,0);
});

test('转换保存走真实后端、独立回读并保留来源；刷新后仍防重复且可追溯',async t=>{
 const os=require('node:os'),{Readable}=require('node:stream'),{createApp}=require('../server'),{TABLES}=require('../lib/backend-adapter');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-comm-risk-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
 app.store.mutate(s=>s.records[TABLES.comms].push({id:'conversion-source',fields:{'主题':'虚构验收沟通','沟通日期':'2026-10-20','项目':{linkedRecordIds:['demo-project-1']},'风险提示':'测试样本未到，验收存在延期可能。','简要总结':'双方确认需补齐测试样本。'}}));
 const writes=[];async function request(url,o={}){const req=Readable.from(o.body?[o.body]:[]);Object.assign(req,{url,method:o.method||'GET',headers:{host:'localhost',...Object.fromEntries(Object.entries(o.headers||{}).map(([k,v])=>[k.toLowerCase(),v]))},socket:{remoteAddress:'127.0.0.1'}});let status,body;await app.handler(req,{writeHead(s){status=s;},end(v){body=JSON.parse(String(v));}});if(o.method==='POST'&&url.includes('/tables/'))writes.push(JSON.parse(o.body));return {ok:status>=200&&status<300,status,json:async()=>body};}
 const login=await(await request('/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-pm-1'})})).json();
 const h=harness(request);await h.load(login.token,login.user);
 const form=h.modalFor('convert-comm-risk','conversion-source');
 const result=await form.onSubmit({projectId:'demo-project-1',desc:'确认样本延迟，需调整验收安排。',category:'进度',prob:'中',impact:'高',ownerId:'demo-pm-1',action:'经理联系客户落实样本时间'});
 assert.equal(result,true,h.notice().text);assert.equal(writes.length,1);assert.equal(writes[0].records[0].fields['来源沟通ID'],'conversion-source');
 const risk=h.state().risks[0];assert.equal(risk.sourceCommId,'conversion-source');assert.ok(risk._version);assert.ok(risk.id.startsWith('demo-'));assert.match(h.viewComms(),/已转为项目风险/);
 assert.equal(h.modalFor('convert-comm-risk','conversion-source'),undefined);assert.equal(writes.length,1);
 const stored=app.store.get().records[TABLES.risks][0];assert.equal(stored.fields['项目'].linkedRecordIds[0],'demo-project-1');assert.equal(stored.fields['风险描述'],'确认样本延迟，需调整验收安排。');
 const refresh=harness(request);await refresh.load(login.token,login.user);assert.equal(refresh.state().risks[0].sourceCommId,'conversion-source');assert.equal(refresh.modalFor('convert-comm-risk','conversion-source'),undefined);
});

test('网络中断时转换结果未知，保留草稿且不会重复提交',async()=>{
 let requests=0;const h=harness(async()=>{requests++;throw Error('网络中断');}),r=raw();
 r.comms=[{id:'source',fields:{'项目':{linkedRecordIds:['p']},'风险提示':'样本未到'}}];setup(h,r);
 const form=h.modalFor('convert-comm-risk','source'),d={projectId:'p',desc:'经确认风险',category:'进度',prob:'中',impact:'高',ownerId:'pm',action:''};
 assert.equal(await form.onSubmit(d),false);assert.equal(h.blocked(),true);assert.equal(h.state().risks.length,1);assert.match(h.notice().text,/未知/);
 await assert.rejects(form.onSubmit(d),/不能保存/);assert.equal(requests,1);assert.equal(h.state().risks[0].sourceCommId,'source');
});

test('人工清空既有总结或风险可明确保存，不改动其他 AI 字段',()=>{
 const {h,record}=fixture();record.brief='';record.riskHint='';
 assert.deepEqual(clone(h.syncJobs()[0].fields),{'简要总结':'','风险提示':''});
});
