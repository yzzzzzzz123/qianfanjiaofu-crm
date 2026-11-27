'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Readable}=require('node:stream');
const {createApp}=require('../server');
const {TABLES}=require('../lib/backend-adapter');
const owner={uid:'',uni:'demo-owner',name:'演示负责人',role:'owner'};
const pm={uid:'demo-user-1',uni:'demo-pm-1',name:'演示经理甲',role:'pm'};
const pm2={uid:'demo-user-2',uni:'demo-pm-2',name:'演示经理乙',role:'pm'};
const pid='demo-project-1',other='demo-project-2';
const linked=id=>({linkedRecordIds:[id]});
const closed=e=>e.status===403&&e.code==='PROJECT_CLOSED';
const forbidden=e=>e.status===403;
const fields={
 milestones:{'里程碑名称':'归档前阶段','所属项目':linked(pid),'计划开始':'2026-10-01','计划完成':'2026-10-10','状态':'未开始'},
 timesheets:{'项目':linked(pid),'填报人':[{unionId:pm.uni}],'工时数':1,'日期':'2026-10-16','工作内容':'归档前投入'},
 comms:{'项目':linked(pid),'主题':'归档前沟通','纪要摘要':'归档前摘要'},
 risks:{'项目':linked(pid),'风险描述':'归档前风险','状态':'开放'},
 payments:{'项目':linked(pid),'应收金额':100,'实际回款金额':0},
 ops:{'项目':linked(pid),'运维标题':'归档前服务','运维费':0}
};
const linkField=key=>key==='milestones'?'所属项目':'项目';
async function setup(t,{close=true}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-archived-writes-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}}),rows={};
 for(const [key,value] of Object.entries(fields))rows[key]=(await app.service.write(pm,TABLES[key],'create',{records:[{fields:value}]})).records[0];
 let project=(await app.service.read(owner,TABLES.projects)).find(row=>row.id===pid);
 if(close)project=(await app.service.write(owner,TABLES.projects,'update',{records:[{id:pid,version:project._version,fields:{'关闭类型':'其他','关闭说明':'验收归档','关闭日期':'2026-10-17'}}]})).records[0];
 return {app,rows,project};
}
const patch=(app,actor,key,row,values)=>app.service.write(actor,TABLES[key],'update',{records:[{id:row.id,version:row._version,fields:values}]});
const remove=(app,actor,key,row)=>app.service.write(actor,TABLES[key],'delete',{recordIds:[row.id],versions:{[row.id]:row._version}});
const reopenFields={'关闭类型':null,'关闭说明':'','关闭日期':null};

test('归档后负责人和PM均不能修改项目或新增/修改关联记录，负责人也不能删除',async t=>{
 const {app,rows,project}=await setup(t),before=app.store.get();
 for(const actor of [owner,pm]){
  await assert.rejects(patch(app,actor,'projects',project,{'项目名称':'归档后改名'}),closed);
  for(const [key,value] of Object.entries(fields)){
   await assert.rejects(app.service.write(actor,TABLES[key],'create',{records:[{fields:value}]}),closed,key+' create');
   await assert.rejects(patch(app,actor,key,rows[key],{'备注':'归档后新增备注'}),closed,key+' update');
  }
 }
 await assert.rejects(remove(app,owner,'projects',project),closed);
 for(const [key,row] of Object.entries(rows))await assert.rejects(remove(app,owner,key,row),closed,key+' delete');
 assert.deepEqual(app.store.get(),before,'所有拒绝都发生在持久化、审计和适配器写入之前');
});

test('移动关联检查前后两端：各类记录不能移出或移入归档项目',async t=>{
 const {app,rows}=await setup(t);
 // Another active project belongs to this PM, so failures cannot be attributed to cross-PM permissions.
 const active=(await app.service.write(pm,TABLES.projects,'create',{records:[{fields:{'项目名称':'活动测试项目','客户名称':'虚构客户','开始日期':'2026-10-01','计划完成':'2026-12-31'}}]})).records[0];
 for(const [key,source] of Object.entries(fields)){
  const field=linkField(key),activeRow=(await app.service.write(pm,TABLES[key],'create',{records:[{fields:{...source,[field]:linked(active.id)}}]})).records[0];
  const before=app.store.get();
  for(const actor of [owner,pm]){
   await assert.rejects(patch(app,actor,key,rows[key],{[field]:linked(active.id)}),closed,key+' move out');
   await assert.rejects(patch(app,actor,key,activeRow,{[field]:linked(pid)}),closed,key+' move in');
  }
  assert.deepEqual(app.store.get(),before);
 }
});

test('待认领听记不能认领到归档项目，清空归档记录的关联也不能绕过',async t=>{
 const {app,rows}=await setup(t),claim=(await app.service.read(pm,TABLES.comms)).find(row=>row.id==='demo-unclaimed-1');
 const before=app.store.get();
 for(const actor of [owner,pm])await assert.rejects(patch(app,actor,'comms',claim,{'项目':linked(pid)}),closed);
 await assert.rejects(patch(app,owner,'comms',rows.comms,{'项目':{linkedRecordIds:[]}}),closed);
 await assert.rejects(patch(app,owner,'comms',rows.comms,{'项目':{linkedRecordIds:[other,pid]}}),closed);
 assert.deepEqual(app.store.get(),before);
});

test('负责人只能单独清空归档字段重开，不得夹带普通编辑或仅部分清空',async t=>{
 const {app,project,rows}=await setup(t),before=app.store.get();
 for(const values of [
  {'关闭类型':null},
  {'关闭类型':'','关闭说明':'仍保留原因','关闭日期':null},
  {...reopenFields,'项目名称':'夹带修改'},
  {...reopenFields,'评估人天':20},
  {'关闭说明':'改归档原因'},
  {'关闭类型':'商务原因','关闭说明':'另一个原因','关闭日期':'2026-10-18'}
 ])await assert.rejects(patch(app,owner,'projects',project,values),closed);
 await assert.rejects(patch(app,pm,'projects',project,reopenFields),forbidden);
 assert.deepEqual(app.store.get(),before);
 const reopened=(await patch(app,owner,'projects',project,reopenFields)).records[0];
 for(const key of Object.keys(reopenFields))assert.deepEqual(reopened.fields[key],reopenFields[key]);
 const audit=app.store.get().audit.at(-1);assert.equal(audit.status,'committed');assert.equal(audit.actor.role,'owner');assert.equal(audit.changes[0].before['关闭类型'],'其他');assert.equal(audit.changes[0].after['关闭类型'],null);
 const edited=(await patch(app,pm,'projects',reopened,{'项目名称':'重开后允许修改'})).records[0];assert.equal(edited.fields['项目名称'],'重开后允许修改');
 for(const [key,value] of Object.entries(fields)){
  const made=await app.service.write(pm,TABLES[key],'create',{records:[{fields:value}]});assert.ok(made.records[0]._version);
  await patch(app,pm,key,rows[key],{'备注':'重开后补充'});
 }
});

test('历史缺失说明/日期的归档项目可以显式重开，版本与只读仍优先验证',async t=>{
 const {app}=await setup(t);
 app.store.mutate(state=>{const p=state.records[TABLES.projects].find(r=>r.id===pid);delete p.fields['关闭说明'];delete p.fields['关闭日期'];});
 const project=(await app.service.read(owner,TABLES.projects)).find(row=>row.id===pid);
 await assert.rejects(patch(app,owner,'projects',{...project,_version:'stale'},{'关闭类型':null}),e=>e.status===409);
 app.config.readOnly=true;await assert.rejects(patch(app,owner,'projects',project,{'关闭类型':null}),forbidden);app.config.readOnly=false;
 const result=(await patch(app,owner,'projects',project,{'关闭类型':null})).records[0];assert.equal(result.fields['关闭类型'],null);
});

test('混合批次含归档记录时整批拒绝，项目、阶段及删除都不部分写入',async t=>{
 const {app,project,rows}=await setup(t),active=(await app.service.read(owner,TABLES.projects)).find(r=>r.id===other);
 const activeStage=(await app.service.write(owner,TABLES.milestones,'create',{records:[{fields:{...fields.milestones,'所属项目':linked(other),'计划开始':'2026-10-10'}}]})).records[0];
 const before=app.store.get();
 await assert.rejects(app.service.write(owner,TABLES.projects,'update',{records:[{id:active.id,version:active._version,fields:{'备注':'不可部分写'}},{id:project.id,version:project._version,fields:{'备注':'归档不可写'}}]}),closed);
 await assert.rejects(app.service.write(owner,TABLES.milestones,'create',{records:[{fields:{...fields.milestones,'所属项目':linked(other),'计划开始':'2026-10-10'}},{fields:fields.milestones}]}),closed);
 await assert.rejects(app.service.write(owner,TABLES.milestones,'update',{records:[{id:activeStage.id,version:activeStage._version,fields:{'交付物':'不可部分写'}},{id:rows.milestones.id,version:rows.milestones._version,fields:{'交付物':'归档不可写'}}]}),closed);
 await assert.rejects(app.service.write(owner,TABLES.milestones,'delete',{recordIds:[activeStage.id,rows.milestones.id],versions:{[activeStage.id]:activeStage._version,[rows.milestones.id]:rows.milestones._version}}),closed);
 assert.deepEqual(app.store.get(),before);
});

test('与关闭并发的子记录写入在同一锁内读取最新归档状态',async t=>{
 const {app,project}=await setup(t,{close:false});
 const outcomes=await Promise.allSettled([
  patch(app,owner,'projects',project,{'关闭类型':'其他','关闭说明':'并发关闭','关闭日期':'2026-10-17'}),
  app.service.write(pm,TABLES.risks,'create',{records:[{fields:fields.risks}]})
 ]);
 assert.equal(outcomes[0].status,'fulfilled');assert.equal(outcomes[1].status,'rejected');assert.ok(closed(outcomes[1].reason));assert.equal((await app.service.read(pm,TABLES.risks)).length,1);
});

test('归档保持按原权限读取与审计/历史/清单查看，跨PM权限不会扩大',async t=>{
 const {app,rows}=await setup(t);
 assert.ok((await app.service.read(pm,TABLES.projects)).some(r=>r.id===pid));
 assert.ok(!(await app.service.read(pm2,TABLES.projects)).some(r=>r.id===pid));
 for(const [key,row] of Object.entries(rows))assert.ok((await app.service.read(pm,TABLES[key])).some(r=>r.id===row.id));
 assert.ok((await app.service.history(pm,pid)).originalEstDays===20);assert.ok((await app.service.audit(pm,pid)).entries.length>0);
 const workload=await app.workload.read(pm,pid);assert.deepEqual(workload.items,[]);
 await assert.rejects(app.workload.write(pm,pid,{version:workload.version,items:[],reason:'归档测试'}),closed);
 await assert.rejects(app.workload.read(pm2,pid),forbidden);
 await assert.rejects(patch(app,pm2,'risks',rows.risks,{'风险描述':'越权修改'}),forbidden);
});

test('HTTP路由返回明确PROJECT_CLOSED，重开后原录入路线恢复',async t=>{
 const {app,project}=await setup(t);
 async function call(url,method='GET',body,token){const req=Readable.from(body?[JSON.stringify(body)]:[]);Object.assign(req,{url,method,headers:{host:'localhost',...(token?{authorization:'Bearer '+token}:{})},socket:{remoteAddress:'127.0.0.1'}});let status,result;await app.handler(req,{writeHead(n){status=n;},end(data){result=JSON.parse(String(data));}});return {status,body:result};}
 const pmToken=(await call('/api/login-dev','POST',{unionId:pm.uni})).body.token,ownerToken=(await call('/api/login-dev','POST',{unionId:owner.uni})).body.token;
 const route='/api/tables/'+TABLES.risks+'/records';
 const denied=await call(route,'POST',{records:[{fields:fields.risks}]},pmToken);assert.equal(denied.status,403);assert.equal(denied.body.code,'PROJECT_CLOSED');assert.match(denied.body.error,/重新打开/);
 const reopened=await call('/api/tables/'+TABLES.projects+'/records','PUT',{records:[{id:pid,version:project._version,fields:reopenFields}]},ownerToken);assert.equal(reopened.status,200);
 const saved=await call(route,'POST',{records:[{fields:fields.risks}]},pmToken);assert.equal(saved.status,200);assert.ok(saved.body.records[0]._version);
});
