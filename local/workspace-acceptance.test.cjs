'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {fixture}=require('./workspace-test-fixture.cjs');

test('项目优先级保留空值与导入原值，按项目权限保存人工调整',async t=>{
  const {db,call,owner,pm,other,version}=fixture(t);
  const read=async()=>(await call(owner)).data.projects.find(p=>p.id==='a');
  assert.equal((await read()).priority,undefined);
  db.prepare("UPDATE projects SET record_json=json_set(record_json,'$.fields.优先级',json(?)) WHERE record_id='a'").run(JSON.stringify({name:'高'}));
  assert.equal((await read()).priority,'高');
  const edit=async(actor,priority)=>call(actor,'POST','/projects/a/details',{version,revision:(await read()).revision,changes:{priority}});
  assert.equal((await edit(other,'低')).status,403);
  assert.equal((await edit(pm,'其他')).status,400);
  assert.equal((await edit(pm,'中')).status,200);
  assert.equal((await read()).priority,'中');
  assert.equal((await edit(pm,'')).status,200);
  assert.equal((await read()).priority,'');
});

test('导入项目现场补排期和成员，按版本与可见范围写入，实际投入按历史基准累计',async t=>{
  const {db,call,patch,add,owner,pm,other,version}=fixture(t);
  db.prepare("UPDATE projects SET record_json=json_set(record_json,'$.fields.新系统实际人天',2) WHERE record_id='a'").run();
  const read=async()=>(await call(owner)).data.projects.find(p=>p.id==='a');
  const manage=(actor,revision,changes)=>call(actor,'POST','/projects/a/details',{version,revision,changes});
  let p=await read();
  assert.equal((await patch(other,'projects','a',p.revision,{startDate:'2025-02-01'})).status,403);
  assert.equal((await manage(other,p.revision,{developerIds:['ma']})).status,403);
  assert.equal((await patch(pm,'projects','a',p.revision,{startDate:'2025-02-01',planEnd:'2025-04-01'})).status,200);
  assert.equal((await manage(owner,p.revision,{salesIds:['mb']})).status,409);
  p=await read();
  assert.equal((await manage(pm,p.revision,{actualEnd:'2025-03-20',salesIds:['mb'],developerIds:['ma'],priority:'高'})).status,200);
  p=await read();
  assert.equal((await patch(pm,'projects','a',p.revision,{startDate:'2025-03-22'})).status,400);
  assert.deepEqual([p.startDate,p.planEnd,p.actualEnd,p.developerIds,p.salesIds,p.priority],['2025-02-01','2025-04-01','2025-03-20',['ma'],['mb'],'高']);
  assert.equal(p.actualDays,2);
  assert.equal((await manage(owner,p.revision,{actualDays:30})).status,400);
  assert.equal((await add(pm,'workhours',{projectId:'a',memberId:'ma',date:'2025-03-03',hours:4,workType:'项目管理',content:'核对历史工时基准'})).status,201);
  p=await read();assert.deepEqual([p.historicalDays,p.loggedHours,p.actualDays],[2,4,2.5]);
});

test('建项、部门转交、带业务记录关闭与重开遵循当前负责人权限，历史填报归原人员',async t=>{
  const {call,add,patch,owner,pm,other,version}=fixture(t);
  const base={name:'有完整往来的项目',client:'测试客户',owner:other.name,stage:'立项',startDate:'2020-01-01',planEnd:'2020-02-28'};
  const first=await add(pm,'projects',base);
  assert.equal(first.status,201);
  const {id,revision}=first.data.project;
  assert.equal(first.data.project.owner,pm.name);
  const delegated=await add(owner,'projects',{...base,name:'负责人指派的项目'});
  assert.equal(delegated.status,201);
  assert.ok((await call(other)).data.projects.some(p=>p.id===delegated.data.project.id));
  const records={};
  for(const [module,fields,key] of [
    ['workhours',{memberId:pm.memberId,date:'2020-01-12',hours:8,workType:'项目管理',content:'实际投入'},'workhour'],
    ['payments',{stage:'首期',due:10000,received:3000,dueDate:'2020-01-12'},'payment'],
    ['ops',{name:'测试运维',client:'测试客户',expiresOn:'2020-01-12'},'ops'],
    ['comms',{title:'验收变更',summary:'客户提出延期',riskHint:'验收可能逾期',date:'2020-01-12'},'comms'],
    ['activities',{kind:'跟进',body:'已安排跟进'},'activity']
  ]) {
    const result=await add(pm,module,{projectId:id,...fields});
    assert.equal(result.status,201,module+': '+JSON.stringify(result.data));
    records[module]=result.data[key].id;
  }
  const change=await patch(owner,'projects',id,revision,{owner:other.name});
  assert.equal(change.status,200);
  assert.ok(!(await call(pm)).data.projects.some(p=>p.id===id));
  assert.equal((await call(pm,'GET','/workhours?project='+id)).status,403);
  const hours=(await call(other,'GET','/workhours?project='+id)).data.rows;
  assert.equal(hours.length,1);assert.equal(hours[0].memberName,pm.name);assert.equal(hours[0].recorderName,pm.name);
  const close=(actor,rev)=>call(actor,'POST','/projects/'+id+'/close',{version,revision:rev,type:'其他',reason:'客户确认终止',date:'2020-01-21'});
  assert.equal((await close(other,change.data.project.revision)).status,403);
  assert.equal((await close(owner,change.data.project.revision)).status,200);
  for(const actor of [owner,other]){
    const normal=(await call(actor)).data;
    assert.ok(normal.archived.some(p=>p.id===id));
    assert.ok(!normal.projects.some(p=>p.id===id));
    for(const key of ['payments','ops','comms','activities']) assert.ok(!normal[key].some(r=>r.projectId===id),key);
    assert.ok(!(await call(actor,'GET','/workhours')).data.rows.some(r=>r.projectId===id));
  }
  assert.equal((await call(pm,'GET','/archive/'+id)).status,404);
  const archive=(await call(other,'GET','/archive/'+id)).data;
  assert.equal(archive.projects.length,1);
  const p=archive.projects[0];
  assert.equal(p.closed.reason,'客户确认终止');
  assert.equal(p.actualDays,1);
  assert.equal(archive.hours[0].memberId,pm.memberId);
  assert.equal(archive.hours[0].id,records.workhours);
  assert.equal(archive.payments[0].overdue,7000);
  for(const key of ['payments','ops','comms','activities']) assert.deepEqual(archive[key].map(r=>r.id),[records[key]]);
  for(const [module,content] of [['payments',{received:5000}],['ops',{expiresOn:'2021-02-01'}],['comms',{summary:'新沟通'}]]) {
    assert.equal((await patch(owner,module,records[module],1,content)).status,409);
  }
  assert.ok([403,409].includes((await add(owner,'workhours',{projectId:id,memberId:other.memberId,date:'2020-01-14',hours:1,workType:'项目管理',content:'关闭后补录'})).status));
  assert.equal((await add(other,'activities',{projectId:id,kind:'跟进',body:'关闭后更改'})).status,409);
  const reopen=(actor,rev)=>call(actor,'POST','/projects/'+id+'/reopen',{version,revision:rev});
  assert.equal((await reopen(other,p.revision)).status,403);
  assert.equal((await reopen(owner,p.revision)).status,200);
  assert.equal((await call(owner,'GET','/archive/'+id)).status,404);
  const active=(await call(other)).data;
  assert.equal(active.projects.find(v=>v.id===id).actualDays,1);
  assert.deepEqual(active.ops.filter(r=>r.projectId===id).map(r=>r.id),[records.ops]);
  assert.equal((await patch(other,'payments',records.payments,1,{received:4000})).status,200);
  assert.equal((await patch(pm,'payments',records.payments,2,{received:6000})).status,403);
});

test('跨会话并发更新与保存回执以真实账号及当前项目权限为准',async t=>{
  const {call,owner,pm,other,version}=fixture(t);
  const requestId=randomUUID(),payload={version,requestId,projectId:'a',stage:'上线款',due:'10000',received:0};
  const concurrent=await Promise.all([call(pm,'POST','/payments',payload),call(pm,'POST','/payments',payload)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,201]);
  const id=concurrent[0].data.payment.id;
  assert.equal(concurrent[1].data.payment.id,id);
  const getReceipt=actor=>call(actor,'GET','/saves/'+requestId);
  assert.equal((await getReceipt(other)).data.status,'missing');
  assert.notEqual((await getReceipt(pm)).data.status,'missing');
  const concurrentChanges=await Promise.all([pm,owner].map((actor,i)=>
    call(actor,'PATCH','/payments/'+id,{version,revision:1,received:(i+1)*1000})));
  assert.deepEqual(concurrentChanges.map(r=>r.status).sort(),[200,409]);
  const saved=(await call(pm)).data.payments.find(r=>r.id===id);
  assert.equal(saved.revision,2);assert.equal(saved.received,concurrentChanges.find(r=>r.status===200).data.payment.received);
  assert.equal((await call(owner,'PATCH','/projects/a',{version,revision:0,owner:other.name})).status,200);
  assert.equal((await getReceipt(pm)).data.status,'unavailable');
  assert.equal((await getReceipt(other)).data.status,'missing');
  assert.equal((await call(other)).data.payments.find(r=>r.id===id).received,saved.received);
});
