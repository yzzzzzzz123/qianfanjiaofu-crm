'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {fixture}=require('./workspace-test-fixture.cjs');

test('计划区间按交集包含边界，经理候选独立于关键词，未明确金额保留待完善',async()=>{
  const {selectDashboard,projectHealth}=await import('../workspace/dashboard.js');
  const projects=[
    {id:'a',name:'甲',client:'客户一',owner:'经理甲、经理乙',planEnd:'2026-11-25',contractStatus:'未补签',paymentNeedsReview:true},
    {id:'b',name:'乙',client:'客户二',owner:'经理甲',startDate:'2026-11-26'},
    {id:'c',name:'丙',owner:'经理乙',startDate:'2026-11-26',planEnd:'2026-10-01'},
    {id:'d',name:'丁',owner:'经理甲'}
  ];
  const data={projects,settings:{weights:{progress:30,cost:20,risk:20,customer:15,business:15}},
    ops:[{projectId:'a'},{projectId:'b'},{}]};
  const scoped=selectDashboard(data,new URLSearchParams({owner:'经理甲',q:'客户一',from:'2026-11-25',to:'2026-11-25'}));
  assert.deepEqual(scoped.data.projects.map(r=>r.id),['a']);
  assert.equal(scoped.candidates.length,3);assert.equal(scoped.data.ops.length,1);
  assert.deepEqual(selectDashboard(data,new URLSearchParams({from:'2026-11-26'})).data.projects.map(r=>r.id),['b']);
  const h=projectHealth(projects[0],data,'2026-11-26');
  assert.equal(h.score,null);assert.equal(h.level,'关注');assert.ok(h.gaps.includes('回款资料'));
});

test('有项目工时但阶段状态和情绪待核实时，不推算完成率、节点延期或消极沟通数',async()=>{
  const {projectHealth}=await import('../workspace/dashboard.js');
  const project={id:'current',estimatedDays:8,actualDays:3};
  const data={settings:{weights:{progress:30,cost:20,risk:20,customer:15,business:15}},
    milestones:[{projectId:'current',dueOn:'2026-11-20',status:'待核实'}],
    comms:[{projectId:'current',date:'2026-11-25',mood:'待判断'}]};
  const result=projectHealth(project,data,'2026-11-26');
  assert.equal(result.dims.progress[0],null);
  assert.equal(result.dims.cost[0],null);
  assert.ok(result.gaps.includes('阶段状态'));
  assert.match(result.dims.customer[1],/1 条沟通情绪待判断/);
  assert.ok(!result.alerts.some(a=>a.includes('延期')));
  data.milestones[0].status='进行中';
  assert.ok(projectHealth(project,data,'2026-11-26').alerts.includes('1 个阶段延期'));
});

test('甘特图保留登记周期，冲突的原表阶段仍可按日期查找；未定年项目保持待补',async()=>{
  const {projectSchedules,selectDashboard}=await import('../workspace/dashboard.js');
  const projects=[{id:'manual',name:'登记计划',startDate:'2026-10-30',planEnd:'2026-11-27'},
    {id:'raw',name:'导入计划'},{id:'pending',name:'等待定年'}];
  const milestones=[
    {projectId:'manual',name:'开发',sourceText:'开发：2026年8月17日至9月11日'},
    {projectId:'raw',name:'立项',sourceText:'立项：2026年8月3日'},
    {projectId:'raw',name:'开发',sourceText:'开发：8月22日至11月30日'},
    {projectId:'pending',name:'验收',sourceText:'验收：11月30日'}];
  const data={projects,milestones};
  const schedule=projectSchedules(data);
  assert.equal(schedule.get('manual').start,'2026-10-30');
  assert.equal(schedule.get('manual').stop,'2026-11-27');
  assert.equal(schedule.get('manual').rangeNote,'阶段日期超出登记周期');
  assert.equal(schedule.get('raw').stop,'2026-11-30');
  assert.equal(schedule.get('pending').start,'');
  const query=new URLSearchParams({section:'delivery',from:'2026-09-11',to:'2026-09-11'});
  assert.deepEqual(selectDashboard(data,query).data.projects.map(p=>p.id),['manual','raw']);
  assert.equal(projects[1].planEnd,undefined);
});

test('请求核对按业务成员隔离，同一请求重复提交后定位同一项目，已转交项目不再公开',async t=>{
  const {call,pm,other,owner,version}=fixture(t);
  const requestId=randomUUID();
  const body={requestId,version,name:'检查回执',client:'客户',startDate:'2026-11-01',planEnd:'2026-11-30',estimatedDays:0};
  const path='/saves/'+requestId;
  assert.equal((await call(pm,'GET',path)).data.status,'missing');
  const create=await call(pm,'POST','/projects',body);
  assert.equal(create.status,201);assert.equal(create.data.project.estimatedDays,0);
  assert.equal((await call(pm,'POST','/projects',body)).status,200);
  assert.equal((await call(pm,'GET',path)).data.record.id,create.data.project.id);
  assert.equal((await call(other,'GET',path)).data.status,'missing');
  await call(owner,'PATCH','/projects/'+create.data.project.id,{revision:1,version,owner:'经理b'});
  assert.equal((await call(pm,'GET',path)).data.status,'unavailable');
});

test('来源台账已关闭的项目按留档导入，更新源表时保留管理员手动重开的决定',async t=>{
  const {db,call,owner}=fixture(t);
  const selectVersion=(digit)=>{
    const version=digit.repeat(64);
    db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-25',version);
    db.prepare('INSERT INTO projects(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,'archived',0,JSON.stringify({fields:{项目名称:'旧表留档',关闭类型:'已关闭',关闭说明:'历史记录'}}));
    db.prepare('UPDATE current_import SET version=? WHERE singleton=1').run(version);
    return version;
  };
  const version=selectVersion('b');
  const before=(await call(owner)).data;
  assert.equal(before.projects.length,0);
  assert.equal(before.archived[0].closed.reason,'历史记录');
  const result=await call(owner,'POST','/projects/archived/reopen',{version,revision:0});
  assert.equal(result.status,200);
  selectVersion('c');
  const after=(await call(owner)).data;
  assert.deepEqual(after.archived,[]);
  assert.equal(after.projects[0].id,'archived');
});
