'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Readable}=require('node:stream');
const {createApp,configFromEnv,createNotableAdapter,version}=require('../server');
const {TABLES}=require('../lib/backend-adapter');
const {createStore}=require('../lib/backend-store');
const owner={uid:'',uni:'demo-owner',name:'演示负责人',role:'owner'};
const pm={uid:'demo-user-1',uni:'demo-pm-1',name:'演示经理甲',role:'pm'};
const pm2={uid:'demo-user-2',uni:'demo-pm-2',name:'演示经理乙',role:'pm'};
function setup(t,extra={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-backend-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0],...extra.config},...extra});
}
async function call(app,url,{method='GET',body,token,remote='127.0.0.1',host='localhost',headers={}}={}) {
  const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);Object.assign(req,{url,method,headers:{host,...headers,...(token?{authorization:'Bearer '+token}:{})},socket:{remoteAddress:remote}});
  let status,head,data='';const res={writeHead:(s,h)=>{status=s;head=h;},end:b=>{data=b?String(b):'';}};
  await app.handler(req,res);let json;try{json=JSON.parse(data);}catch(_){}return {status,headers:head,data,json};
}
async function login(app,uni='demo-owner'){return (await call(app,'/api/login-dev',{method:'POST',body:{unionId:uni}})).json.token;}
const timesheet=(person='demo-dev-1',hours=8,date='2026-10-16')=>({'项目':{linkedRecordIds:['demo-project-1']},'填报人':[{unionId:person}],'工时数':hours,'日期':date,'工作内容':'虚构测试'});

test('演示数据完全虚构，身份受限，生产默认关闭降级登录',async t=>{
  const app=setup(t);const cfg=configFromEnv({});assert.equal(cfg.devLogin,false);assert.equal(cfg.readOnly,true);
  const identities=await call(app,'/api/dev-identities');assert.equal(identities.status,200);assert.equal(identities.json.identities.length,3);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-sales-1'}})).status,403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-dev-1'}})).status,403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-owner'},remote:'10.1.2.3'})).status,403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-owner'},headers:{'x-forwarded-for':'10.1.2.3'}})).status,403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-owner'},headers:{origin:'https://evil.invalid'}})).status,403);
  assert.equal((await call(app,'/api/tables/'+TABLES.projects+'/records')).status,401);
});
test('停用状态在每次请求重新验证；未知表拒绝；静态目录不暴露文件',async t=>{
  const app=setup(t),token=await login(app,'demo-pm-1');
  assert.equal((await call(app,'/api/tables/unknown/records',{token})).status,404);
  for(const p of ['/.env','/data/backend-state.json','/server.js','/../server.js','/%2e%2e/.env']) assert.equal((await call(app,p)).status,404);
  app.store.mutate(s=>{s.records[TABLES.members][0].fields['状态']='离职';});
  assert.equal((await call(app,'/api/tables/'+TABLES.projects+'/records',{token})).status,403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'demo-pm-1'}})).status,403);
});
test('PM只能读自己的项目，同时可读待认领沟通；全关联必须在权限内',async t=>{
  const app=setup(t);assert.equal((await app.service.read(pm,TABLES.projects)).length,1);
  assert.equal((await app.service.read(pm,TABLES.comms)).length,1);
  await assert.rejects(app.service.write(pm,TABLES.risks,'create',{records:[{fields:{'项目':{linkedRecordIds:['demo-project-1','demo-project-2']},'风险描述':'测试'}}]}),e=>e.status===403);
  const p=(await app.service.read(pm,TABLES.projects))[0];
  await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[{id:p.id,version:p._version,fields:{'负责PM':[{unionId:'demo-pm-2'}]}}]}),e=>e.status===403);
  await assert.rejects(app.service.write(pm,TABLES.projects,'delete',{recordIds:[p.id],versions:{[p.id]:p._version}}),e=>e.status===403);
  await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[{id:p.id,version:p._version,fields:{'客户确认链接':'https://example.invalid'}}]}),e=>e.status===403);
});
test('字段hash稳定；并发修改只成功一次且不会覆盖已保存内容',async t=>{
  assert.equal(version({b:2,a:1}),version({a:1,b:2}));const app=setup(t),p=(await app.service.read(pm,TABLES.projects))[0];
  const req=name=>({records:[{id:p.id,version:p._version,fields:{'项目名称':name}}]});
  const results=await Promise.allSettled([app.service.write(pm,TABLES.projects,'update',req('版本甲')),app.service.write(pm,TABLES.projects,'update',req('版本乙'))]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.find(x=>x.status==='rejected').reason.status,409);
  const row=(await app.service.read(pm,TABLES.projects))[0];assert.equal(row.fields['项目名称'],'版本甲');assert.equal(row.fields['客户名称'],p.fields['客户名称']);
  await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[{id:p.id,fields:{'项目名称':'无版本'}}]}),e=>e.status===400);
});
test('未归属沟通只能认领，两个PM同时认领只成功一次',async t=>{
  const app=setup(t),c=(await app.service.read(pm,TABLES.comms))[0];
  await assert.rejects(app.service.write(pm,TABLES.comms,'update',{records:[{id:c.id,version:c._version,fields:{'项目':{linkedRecordIds:['demo-project-1']},'纪要摘要':'擅自改写'}}]}),e=>e.status===403);
  const results=await Promise.allSettled([pm,pm2].map((actor,i)=>app.service.write(actor,TABLES.comms,'update',{records:[{id:c.id,version:c._version,fields:{'项目':{linkedRecordIds:['demo-project-'+(i+1)]}}}]})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
});
test('工时校验人员归属、正数、每日总量并服务端记录录入人',async t=>{
  const app=setup(t);
  for(const fields of [timesheet('demo-sales-1'),timesheet('demo-dev-1',0),timesheet('demo-dev-1',25),timesheet('demo-dev-1',-1),timesheet('demo-dev-1',8,'2026-02-30')]) await assert.rejects(app.service.write(pm,TABLES.timesheets,'create',{records:[{fields}]}),e=>e.status===400);
  const first=await app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:{...timesheet('demo-dev-1',16),'录入人姓名':'伪造'}}]});
  assert.equal(first.records[0].fields['录入人姓名'],pm.name);assert.ok(first.records[0]._version);
  await app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:timesheet('demo-dev-1',8)}]});
  await assert.rejects(app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:timesheet('demo-dev-1',1)}]}),e=>e.status===400);
});
test('评估原值和调整历史、审计与设置持久化；调整必须有原因',async t=>{
  const app=setup(t),p=(await app.service.read(pm,TABLES.projects))[0];
  const req={id:p.id,version:p._version,fields:{'评估人天':25}};
  await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[req]}),e=>e.status===400);
  await app.service.write(pm,TABLES.projects,'update',{records:[{...req,budgetReason:'客户追加范围'}]});
  const hist=await app.service.history(pm,p.id);assert.equal(hist.originalEstDays,20);assert.equal(hist.entries[0].to,25);assert.equal(hist.entries[0].actor.unionId,pm.uni);
  const settings=app.service.settings();await assert.rejects(app.service.updateSettings(pm,{...settings}),e=>e.status===403);
  await app.service.updateSettings(owner,{version:settings.version,settings:{weights:{progress:20,cost:30,risk:20,customer:15,business:15}}});
  await assert.rejects(app.service.updateSettings(owner,{version:settings.version,settings:settings.settings}),e=>e.status===409);
  const reloaded=createApp({env:{MODE:'demo',DATA_DIR:app.config.dataDir}});assert.equal((await reloaded.service.history(pm,p.id)).entries.length,1);
  assert.equal((await reloaded.service.audit(pm,p.id)).entries[0].status,'committed');
});
test('删除需要匹配版本；只读阻止所有写入',async t=>{
  const app=setup(t),p=(await app.service.read(owner,TABLES.projects))[0];
  await assert.rejects(app.service.write(owner,TABLES.projects,'delete',{recordIds:[p.id],versions:{[p.id]:'old'}}),e=>e.status===409);
  const result=await app.service.write(owner,TABLES.projects,'delete',{recordIds:[p.id],versions:{[p.id]:p._version}});assert.deepEqual(result.deleted,[p.id]);
  app.config.readOnly=true;await assert.rejects(app.service.write(owner,TABLES.risks,'create',{records:[{fields:{'项目':{linkedRecordIds:['demo-project-2']}}}]}),e=>e.status===403);
});
test('生产适配器上游HTTP、业务错误、坏JSON不会降为空数据',async()=>{
  const config={baseId:'test',operator:'test',appKey:'test',appSecret:'test'};
  for(const response of [{ok:false,status:403,json:async()=>({message:'denied'})},{ok:true,status:200,json:async()=>({code:'Forbidden'})},{ok:true,status:200,json:async()=>{throw new Error();}}]) {
    const adapter=createNotableAdapter(config,async()=>response);await assert.rejects(adapter.list(TABLES.projects),e=>e.status===502);
  }
  let calls=0;const malformed=createNotableAdapter(config,async()=>({ok:true,status:200,json:async()=>++calls===1?{accessToken:'dummy'}:{hasMore:false}}));
  await assert.rejects(malformed.list(TABLES.projects),e=>e.code==='UPSTREAM_INVALID_RESPONSE');
});
test('写回漏写必须报未确认；后续同步钩子失败不谎报源数据失败',async t=>{
  const app=setup(t);const p=(await app.service.read(pm,TABLES.projects))[0];app.adapter.update=async()=>({ok:true});
  await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[{id:p.id,version:p._version,fields:{'项目名称':'未落库'}}]}),e=>e.code==='WRITE_UNVERIFIED'&&e.details.writeOutcomeUnknown);
  assert.equal(app.store.get().audit.at(-1).status,'unverified');
  const hooked=setup(t,{afterWrite:()=>{throw new Error('模拟outbox失败');}}),row=(await hooked.service.read(pm,TABLES.projects))[0];
  const result=await hooked.service.write(pm,TABLES.projects,'update',{records:[{id:row.id,version:row._version,fields:{'项目名称':'已落库'}}]});assert.ok(result.warning);assert.equal(result.records[0].fields['项目名称'],'已落库');
});
test('损坏持久文件直接报错，不重建空状态',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-corrupt-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'backend-state.json'),'{broken');assert.throws(()=>createStore(dir,{}),e=>e.code==='STORAGE_CORRUPT');
  assert.equal(fs.readFileSync(path.join(dir,'backend-state.json'),'utf8'),'{broken');
});
test('工时投入角色由服务端固定，人员移出后允许历史备注编辑但不扩增工时',async t=>{
  const app=setup(t);const created=await app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:{...timesheet(),'投入角色':'销售'}}]});
  const row=created.records[0];assert.equal(row.fields['投入角色'],'开发');
  app.store.mutate(s=>{s.records[TABLES.projects][0].fields['开发人员']=[];});
  const edited=await app.service.write(pm,TABLES.timesheets,'update',{records:[{id:row.id,version:row._version,fields:{'工作内容':'补充历史说明','投入角色':'销售'}}]});
  assert.equal(edited.records[0].fields['投入角色'],'开发');
  await assert.rejects(app.service.write(pm,TABLES.timesheets,'update',{records:[{id:row.id,version:edited.records[0]._version,fields:{'工时数':10}}]}),e=>e.status===400);
});
test('上海日期、金额空值与零的区别、费用和URL校验',async t=>{
  const {day,numeric}=require('../lib/backend-core');
  assert.equal(day(Date.parse('2026-10-15T16:00:00Z')),'2026-10-16');assert.equal(day('2026-10-15T16:00:00Z'),'2026-10-16');assert.notEqual(numeric(null),numeric(0));
  const app=setup(t),project=(await app.service.read(owner,TABLES.projects))[0];
  for(const fields of [{'客户确认链接':'javascript:alert(1)'},{'开发服务包金额':-1},{'产品金额':'Infinity'}]) await assert.rejects(app.service.write(owner,TABLES.projects,'update',{records:[{id:project.id,version:project._version,fields}]}),e=>e.status===400);
  for(const tbl of [TABLES.payments,TABLES.ops]) await assert.rejects(app.service.write(owner,tbl,'create',{records:[{fields:{'项目':{linkedRecordIds:[project.id]},...(tbl===TABLES.ops?{'运维费':-10}:{'应收金额':-10})}}]}),e=>e.status===400);
  const payment=await app.service.write(owner,TABLES.payments,'create',{records:[{fields:{'项目':{linkedRecordIds:[project.id]},'应收金额':100,'实际回款金额':120}}]});assert.equal(payment.records[0].fields['实际回款金额'],120);
});
test('源数据成功后审计完成状态落盘失败，保留pending并明确返回保存成功警告',async t=>{
  const app=setup(t),row=(await app.service.read(pm,TABLES.projects))[0];const mutate=app.store.mutate.bind(app.store);
  app.store.mutate=fn=>mutate(s=>{const result=fn(s);if(s.audit.at(-1)?.status==='committed') throw new Error('模拟磁盘失败');return result;});
  const saved=await app.service.write(pm,TABLES.projects,'update',{records:[{id:row.id,version:row._version,fields:{'项目名称':'已经写入'}}]});
  assert.equal(saved.auditPending,true);assert.ok(saved.warning);assert.equal(saved.records[0].fields['项目名称'],'已经写入');assert.equal(app.store.get().audit.at(-1).status,'pending');
});
test('legacy异步路由错误被HTTP handler捕获',async t=>{
  const app=setup(t,{handleLegacy:async()=>{const e=new Error('同步冲突');e.status=409;e.code='LEGACY_CONFLICT';throw e;}}),token=await login(app);
  const response=await call(app,'/api/legacy-sync/status',{token});assert.equal(response.status,409);assert.equal(response.json.code,'LEGACY_CONFLICT');
});
test('既有项目关联但未在成员表的开发可计工时和关联，不因此获登录权限',async t=>{
  const app=setup(t);app.store.mutate(s=>{s.records[TABLES.projects][0].fields['开发人员'].push({unionId:'external-dev',userId:'external-user',name:'虚构历史开发'});});
  const created=await app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:timesheet('external-user',8)}]});assert.equal(created.records[0].fields['投入角色'],'开发');
  const project=(await app.service.read(pm,TABLES.projects))[0];
  await app.service.write(pm,TABLES.projects,'update',{records:[{id:project.id,version:project._version,fields:{'开发人员':[{unionId:'external-dev'},{unionId:'demo-dev-1'}]}}]});
  await assert.rejects(app.service.resolveUser({uni:'external-dev',uid:'external-user'}),e=>e.status===403);
  assert.equal((await call(app,'/api/login-dev',{method:'POST',body:{unionId:'external-dev',userId:'external-user'}})).status,403);
  const latest=(await app.service.read(pm,TABLES.projects))[0];await assert.rejects(app.service.write(pm,TABLES.projects,'update',{records:[{id:latest.id,version:latest._version,fields:{'开发人员':[{unionId:'never-known'}]}}]}),e=>e.status===400);
});
test('退出撤销原Bearer会话，其他会话保留且同身份可重新登录；跨站退出被拒',async t=>{
  const app=setup(t),token=await login(app),second=await login(app),url='/api/tables/'+TABLES.projects+'/records';
  assert.notEqual(token,second);
  assert.equal((await call(app,url,{token})).status,200);
  assert.equal((await call(app,'/api/logout',{method:'POST',body:{},token,headers:{origin:'https://evil.invalid'}})).status,403);
  assert.equal((await call(app,url,{token})).status,200);
  const out=await call(app,'/api/logout',{method:'POST',body:{},token,headers:{origin:'http://localhost'}});assert.equal(out.status,200);assert.equal(out.json.ok,true);
  assert.equal((await call(app,url,{token})).status,401);
  assert.equal((await call(app,'/api/logout',{method:'POST',body:{},token})).status,200);
  assert.equal((await call(app,url,{token:second})).status,200);
  const fresh=await login(app);assert.notEqual(fresh,token);assert.equal((await call(app,url,{token:fresh})).status,200);
});

test('沟通风险转换在服务锁内去重，校验真实来源和项目，保留来源字段',async t=>{
 const app=setup(t);app.store.mutate(s=>s.records[TABLES.comms].push({id:'comm-risk-source',fields:{'主题':'虚构交付沟通','项目':{linkedRecordIds:['demo-project-1']},'风险提示':'测试样本延迟'}}));
 const fields={'项目':{linkedRecordIds:['demo-project-1']},'来源沟通ID':'comm-risk-source','风险描述':'样本延迟，可能影响验收','类型':'进度','概率':'中','影响':'高','状态':'开放','责任人':[{unionId:'demo-pm-1'}]};
 await assert.rejects(app.service.write(pm,TABLES.risks,'create',{records:[{fields:{...fields,'来源沟通ID':'not-found'}}]}),e=>e.status===400);
 await assert.rejects(app.service.write(owner,TABLES.risks,'create',{records:[{fields:{...fields,'项目':{linkedRecordIds:['demo-project-2']}}}]}),e=>e.status===400);
 await assert.rejects(app.service.write(pm2,TABLES.risks,'create',{records:[{fields}]}),e=>e.status===403);
 const results=await Promise.allSettled([app.service.write(pm,TABLES.risks,'create',{records:[{fields}]}),app.service.write(pm,TABLES.risks,'create',{records:[{fields}]})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.find(x=>x.status==='rejected').reason.code,'RISK_ALREADY_CONVERTED');
 const risks=await app.service.read(pm,TABLES.risks);assert.equal(risks.length,1);assert.equal(risks[0].fields['来源沟通ID'],'comm-risk-source');
 await assert.rejects(app.service.write(owner,TABLES.risks,'update',{records:[{id:risks[0].id,version:risks[0]._version,fields:{'来源沟通ID':''}}]}),e=>e.status===400);
 await assert.rejects(app.service.write(owner,TABLES.risks,'update',{records:[{id:risks[0].id,version:risks[0]._version,fields:{'项目':{linkedRecordIds:['demo-project-2']}}}]}),e=>e.status===400);
 const edited=await app.service.write(pm,TABLES.risks,'update',{records:[{id:risks[0].id,version:risks[0]._version,fields:{'应对措施':'联系客户协调样本'}}]});assert.equal(edited.records[0].fields['来源沟通ID'],'comm-risk-source');
});

test('同批重复转换、缺少人工风险等级、关闭项目和只读模式均不产生风险',async t=>{
 const app=setup(t);app.store.mutate(s=>s.records[TABLES.comms].push({id:'c',fields:{'项目':{linkedRecordIds:['demo-project-1']}}}));
 const fields={'项目':{linkedRecordIds:['demo-project-1']},'来源沟通ID':'c','风险描述':'经人工确认风险','类型':'进度','概率':'中','影响':'高','责任人':[{unionId:'demo-pm-1'}]};
 await assert.rejects(app.service.write(pm,TABLES.risks,'create',{records:[{fields},{fields}]}),e=>e.code==='RISK_ALREADY_CONVERTED');
 await assert.rejects(app.service.write(pm,TABLES.risks,'create',{records:[{fields:{...fields,'概率':''}}]}),e=>e.status===400);
 app.store.mutate(s=>s.records[TABLES.projects][0].fields['关闭类型']='其他');
 await assert.rejects(app.service.write(pm,TABLES.risks,'create',{records:[{fields}]}),e=>e.code==='PROJECT_CLOSED');assert.equal(app.store.get().records[TABLES.risks].length,0);
 const readonly=setup(t,{config:{readOnly:true,verifyDelays:[0]}});await assert.rejects(readonly.service.write(pm,TABLES.risks,'create',{records:[{fields}]}),e=>e.status===403);assert.equal(readonly.store.get().records[TABLES.risks].length,0);
});
