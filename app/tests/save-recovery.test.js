'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const http=require('node:http');
const {createApp}=require('../server');

function frontend(request){
 const nodes=new Map();let downloaded;
 class TestURL extends URL{static createObjectURL(blob){downloaded=blob;return 'blob:qa-draft';}static revokeObjectURL(){}}
 const node=()=>({innerHTML:'',textContent:'',className:'',style:{},dataset:{},setAttribute(){},removeAttribute(){},click(){},classList:{add(){},remove(){}},querySelectorAll(){return[];},querySelector(){return null;}});
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},querySelector(){return null;},querySelectorAll(){return[];},createElement:node,addEventListener(){}};
 const ctx={document,fetch:request,console,URL:TestURL,Blob,navigator:{userAgent:'test'},localStorage:{removeItem(){}},queueMicrotask(){},setTimeout(){return 0;},clearTimeout(){},window:{},confirm:()=>true};
 vm.createContext(ctx);
 for(const name of ['daily-workload.js','workload.js','workload-charts.js','project-plan.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',name),'utf8'),ctx);
 const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');vm.runInContext(source.slice(0,source.indexOf('/* ---------------- Global events')),ctx);
 vm.runInContext(`render=()=>{};globalThis.H={
  async load(token,user){authToken=token;currentUser=user;READ_ONLY_UI=false;return refreshFromAPI();},
  state:()=>state,blocked:()=>syncBlocked,rejected:()=>rejectedSyncDraft,notice:()=>saveNotice,doSync,
  validateMilestoneEntry,validateProjectPlan,closeModal,finishModalClose,downloadDraft,
  form(action,id,pid){let form;const original=openModal;openModal=spec=>form=spec;try{handleAction(action,id,pid);}finally{openModal=original;}return form;}
 };`,ctx);
 ctx.H.downloaded=async()=>JSON.parse(await downloaded.text());
 return ctx.H;
}

async function setup(t,override){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-save-recovery-'));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
 const server=http.createServer(app.handler);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const calls=[],request=async(url,options={})=>{calls.push({url,method:options.method||'GET',body:options.body});return override?.(url,options,calls)||fetch(base+url,options);};
 const login=await(await fetch(base+'/api/login-dev',{method:'POST',body:JSON.stringify({unionId:'demo-pm-1'})})).json();
 const h=frontend(request);await h.load(login.token,login.user);
 const read=async table=>(await(await fetch(base+'/api/tables/'+table+'/records',{headers:{Authorization:'Bearer '+login.token}})).json()).records;
 return {h,calls,read,base};
}
const comm=overrides=>({projectId:'demo-project-1',date:'2026-10-11',memberId:'demo-pm-1',contact:'虚构联系人',source:'手工',summary:'纠错回归测试',keywords:'',mood:'中性',todos:'',opportunity:'',link:'ftp://example.invalid/notes',...overrides});
const milestone=overrides=>({projectId:'demo-project-1',name:'回归阶段',planStart:'2026-10-01',planDate:'2026-10-15',actualDate:'',status:'进行中',ownerId:'demo-pm-1',deliverable:'测试交付物',...overrides});

test('新增沟通首笔400后保留表单和失败快照，原位纠正只新增一条',async t=>{
 const {h,calls,read}=await setup(t),form=h.form('new-comm',undefined,'demo-project-1');
 assert.equal(await form.onSubmit(comm()),false);
 assert.equal(h.blocked(),false);assert.match(h.notice().text,/本次未写入.*请修正/);
 assert.equal(h.state().comms.filter(c=>c.summary==='纠错回归测试').length,0);
 assert.equal(h.rejected().comms.find(c=>c.summary==='纠错回归测试').link,'ftp://example.invalid/notes');
 assert.equal((await read('EXAMPLE_REF_002')).filter(c=>c.fields['纪要摘要']==='纠错回归测试').length,0);
 assert.equal(await form.onSubmit(comm({link:'https://example.invalid/notes'})),true,h.notice().text);
 const rows=(await read('EXAMPLE_REF_002')).filter(c=>c.fields['纪要摘要']==='纠错回归测试');
 assert.equal(rows.length,1);assert.equal(rows[0].fields['听记链接'],'https://example.invalid/notes');
 assert.equal(h.rejected(),null);assert.equal(calls.filter(c=>c.method==='POST'&&c.url.includes('EXAMPLE_REF_002')).length,2);
});

test('编辑沟通400后保留编辑对象引用，纠正后更新原记录且不重复',async t=>{
 const {h,read}=await setup(t);assert.equal(await h.form('new-comm',undefined,'demo-project-1').onSubmit(comm({link:'https://example.invalid/original'})),true);
 const row=h.state().comms.find(c=>c.summary==='纠错回归测试'),id=row.id,form=h.form('edit-comm',id);
 assert.equal(await form.onSubmit(comm({summary:'编辑中的内容'})),false);assert.equal(h.blocked(),false);
 assert.equal(h.state().comms.find(c=>c.id===id),row);assert.equal(row.summary,'纠错回归测试');
 assert.equal(await form.onSubmit(comm({summary:'编辑中的内容',link:'https://example.invalid/corrected'})),true);
 const rows=(await read('EXAMPLE_REF_002')).filter(c=>c.id===id||c.recordId===id);assert.equal(rows.length,1);assert.equal(rows[0].fields['纪要摘要'],'编辑中的内容');assert.equal(rows[0].fields['听记链接'],'https://example.invalid/corrected');
});

test('普通400后放弃或强制关闭会清理失败快照，导出回到当前数据，新表单可正常保存',async t=>{
 for(const force of [false,true])await t.test(force?'强制关闭':'普通关闭',async t=>{
  const {h,read}=await setup(t),before=JSON.stringify(h.state());
  assert.equal(await h.form('new-comm',undefined,'demo-project-1').onSubmit(comm()),false);
  h.downloadDraft();assert.equal((await h.downloaded()).state.comms.find(c=>c.summary==='纠错回归测试').link,'ftp://example.invalid/notes');
  assert.equal(h.closeModal(force),true);assert.equal(h.rejected(),null);assert.equal(h.blocked(),false);
  assert.equal(JSON.stringify(h.state()),before);assert.match(h.notice().text,/已放弃/);
  h.downloadDraft();assert.equal(JSON.stringify((await h.downloaded()).state),before);
  assert.equal(await h.form('new-comm',undefined,'demo-project-1').onSubmit(comm({link:'https://example.invalid/new-form'})),true);
  const rows=(await read('EXAMPLE_REF_002')).filter(c=>c.fields['纪要摘要']==='纠错回归测试');assert.equal(rows.length,1);assert.equal(rows[0].fields['听记链接'],'https://example.invalid/new-form');
 });
});

test('冲突或未知结果关闭弹窗仍保留受保护草稿和下载内容，不解除保存锁定',async t=>{
 for(const outcome of ['conflict','unknown'])await t.test(outcome,async t=>{
  const {h,calls}=await setup(t,(url,options)=>options.method==='POST'&&url.includes('/records')?(outcome==='unknown'?Promise.reject(new Error('connection lost')):Promise.resolve({ok:false,status:409,json:async()=>({error:'版本冲突',code:'VERSION_CONFLICT'})})):null);
  assert.equal(await h.form('new-comm',undefined,'demo-project-1').onSubmit(comm({link:'https://example.invalid/protected'})),false);
  const before=JSON.stringify(h.state()),notice=h.notice().text;
  assert.equal(h.closeModal(false),true);assert.equal(h.closeModal(true),true);assert.equal(h.blocked(),true);
  assert.equal(JSON.stringify(h.state()),before);assert.equal(h.notice().text,notice);
  h.downloadDraft();assert.equal(JSON.stringify((await h.downloaded()).state),before);
  assert.equal((await h.downloaded()).state.comms.find(c=>c.summary==='纠错回归测试').link,'https://example.invalid/protected');
  const count=calls.length;await assert.rejects(h.doSync(),/当前不可保存/);assert.equal(calls.length,count);
 });
});

test('独立里程碑先验证全部日期和状态规则，纠正后可在原表单保存',async t=>{
 const {h,calls,read}=await setup(t),form=h.form('new-milestone',undefined,'demo-project-1'),initialCalls=calls.length;
 const invalid=[
  [milestone({status:'已完成'}),/实际完成日期/],
  [milestone({planStart:'2026-02-30'}),/有效/],
  [milestone({planStart:'2026-10-16'}),/不能早于计划开始/],
  [milestone({actualDate:'2999-01-01'}),/不能晚于今天/],
  [milestone({status:'不存在'}),/状态无效/],
  [milestone({planStart:''}),/必须填写/]
 ];
 for(const [data,message] of invalid){await assert.rejects(form.onSubmit(data),message);assert.equal(h.state().milestones.length,0);assert.equal(h.blocked(),false);assert.equal(calls.length,initialCalls);}
 const early=milestone({status:'已完成',planStart:'2026-09-29',planDate:'2026-11-11',actualDate:'2026-09-28'});
 const project=h.state().projects.find(row=>row.id===early.projectId);
 assert.doesNotThrow(()=>h.validateProjectPlan(project,[{...early,id:'early-stage'}],project));
 const sameDay={...early,name:'立项',planStart:'2026-09-30',planDate:'2026-09-30',actualDate:'2026-09-30'};
 assert.doesNotThrow(()=>h.validateProjectPlan(project,[{...sameDay,id:'single-day-stage'}],project));
 assert.doesNotThrow(()=>h.validateMilestoneEntry(sameDay));
 assert.equal(await form.onSubmit(early),true);
 const rows=await read('EXAMPLE_REF_091');assert.equal(rows.length,1);assert.equal(rows[0].fields['实际完成'],early.actualDate);assert.equal(rows[0].fields['状态'],'已完成');
 assert.equal(rows[0].fields['计划开始'],early.planStart);assert.equal(rows[0].fields['计划完成'],early.planDate);
});

test('独立里程碑允许仅改历史备注，不因原有缺失日期阻断；修改状态或日期仍校验',async t=>{
 const {h}=await setup(t);const old=milestone({planStart:'',planDate:'',status:'未开始'});
 assert.doesNotThrow(()=>h.validateMilestoneEntry({...old,deliverable:'补充历史说明'},old));
 assert.throws(()=>h.validateMilestoneEntry({...old,status:'已完成'},old),/实际完成日期/);
 assert.throws(()=>h.validateMilestoneEntry({...old,planDate:'2026-10-11'},old),/必须填写/);
});

test('新增工时服务器日期拒绝后纠正保存，不重复计入当日工时',async t=>{
 const {h,read}=await setup(t),form=h.form('new-ts',undefined,'demo-project-1');
 const data={projectId:'demo-project-1',memberId:'demo-pm-1',date:'2026-02-30',hours:8,workType:'项目管理',note:'日期纠错测试'};
 assert.equal(await form.onSubmit(data),false);assert.equal(h.blocked(),false);assert.equal(h.state().timesheets.length,0);
 assert.equal(await form.onSubmit({...data,date:'2026-10-11'}),true);
 const rows=await read('EXAMPLE_REF_030');assert.equal(rows.length,1);assert.equal(rows[0].fields['工时数'],8);
});

test('前一笔写入已成功、后一笔400仍锁定，不盲目重放或重复新增',async t=>{
 const {h,calls,read}=await setup(t);
 h.state().comms.push({id:'draft-comm',...comm({link:'https://example.invalid/notes'})});
 h.state().payments.push({id:'draft-payment',projectId:'demo-project-1',stage:'首付款',receivable:-1,received:0});
 assert.equal(await h.doSync(),false);assert.equal(h.blocked(),true);assert.match(h.notice().text,/已有 1 项写入/);
 assert.equal((await read('EXAMPLE_REF_002')).filter(c=>c.fields['纪要摘要']==='纠错回归测试').length,1);
 const count=calls.length;await assert.rejects(h.doSync(),/当前不可保存/);assert.equal(calls.length,count);assert.equal(h.rejected(),null);
});

test('冲突、结果未知、携操作ID、非校验拒绝与损坏响应均不自动解除保护',async t=>{
 const cases=[
  {status:409,body:{error:'冲突',code:'VERSION_CONFLICT'}},
  {status:400,body:{error:'未知',code:'INVALID_INPUT',writeOutcomeUnknown:true}},
  {status:400,body:{error:'已进入写入流程',code:'INVALID_INPUT',operationId:'op-1'}},
  {status:400,body:{error:'其他拒绝',code:'OTHER_ERROR'}},
  {status:500,body:{error:'错误',code:'INVALID_INPUT'}},
  {network:true}, {malformed:true}
 ];
 for(const entry of cases)await t.test(JSON.stringify(entry),async t=>{
  const {h,calls}=await setup(t,(url,options)=>options.method==='POST'&&url.includes('/records')?(entry.network?Promise.reject(new Error('connection lost')):Promise.resolve({ok:false,status:entry.status||200,json:async()=>{if(entry.malformed)throw new Error('bad json');return entry.body;}})):null);
  const form=h.form('new-comm',undefined,'demo-project-1');assert.equal(await form.onSubmit(comm({link:'https://example.invalid'})),false);assert.equal(h.blocked(),true);assert.equal(h.state().comms.filter(c=>c.summary==='纠错回归测试').length,1);
  const count=calls.length;await assert.rejects(h.doSync(),/当前不可保存/);assert.equal(calls.length,count);
 });
});

test('写入后独立读回不符仍锁定，并保留真实记录编号避免重复新增',async t=>{
 let didWrite=false;
 const {h}=await setup(t,(url,options)=>{
  if(options.method==='POST'&&url.includes('/EXAMPLE_REF_002/records')){didWrite=true;return Promise.resolve({ok:true,status:200,json:async()=>({records:[{id:'saved-comm',_version:'saved-v1'}]})});}
  if(didWrite&&url.includes('/EXAMPLE_REF_002/records'))return Promise.resolve({ok:true,status:200,json:async()=>({records:[]})});
  return null;
 });
 assert.equal(await h.form('new-comm',undefined,'demo-project-1').onSubmit(comm({link:'https://example.invalid'})),false);
 assert.equal(h.blocked(),true);assert.match(h.notice().text,/独立回读确认/);assert.equal(h.state().comms.find(c=>c.summary==='纠错回归测试').id,'saved-comm');
});

test('仅有读取失败的400不是可纠正写入错误，不恢复或丢弃当前模型',async t=>{
 let rejectRead=false;
 const {h}=await setup(t,(url,options)=>rejectRead&&url==='/api/settings'&&!options.method?Promise.resolve({ok:false,status:400,json:async()=>({code:'INVALID_INPUT',error:'读取异常'})}):null);
 rejectRead=true;assert.equal(await h.doSync(),false);assert.equal(h.blocked(),true);assert.equal(h.rejected(),null);
});

test('设置写入成功后回读400仍报告已写入并阻止重放',async t=>{
 let wroteSettings=false;
 const {h,calls}=await setup(t,(url,options)=>{
  if(url==='/api/settings'&&options.method==='PUT'){wroteSettings=true;return Promise.resolve({ok:true,status:200,json:async()=>({version:'new-version'})});}
  if(wroteSettings&&url==='/api/settings')return Promise.resolve({ok:false,status:400,json:async()=>({code:'INVALID_INPUT',error:'读取异常'})});
  return null;
 });
 h.state().weights.progress=25;h.state().weights.cost=25;
 assert.equal(await h.doSync(),false);assert.equal(h.blocked(),true);assert.match(h.notice().text,/已有 1 项写入/);
 const count=calls.length;await assert.rejects(h.doSync(),/当前不可保存/);assert.equal(calls.length,count);
});
