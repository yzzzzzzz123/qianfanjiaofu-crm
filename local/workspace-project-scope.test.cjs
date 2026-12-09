'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./workspace-test-fixture.cjs');

function sourceRecord(db,version,table,id,position,fields) {
  db.prepare(`INSERT INTO ${table}(version,record_id,position,record_json) VALUES(?,?,?,?)`)
    .run(version,id,position,JSON.stringify({fields}));
}

function project(db,version,id,position,client) {
  sourceRecord(db,version,'projects',id,position,{项目名称:'交付'+id,客户名称:client,负责PM:[{name:'经理a'}],备注:'从销帮帮核对商机'});
  db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,id,'ma','项目经理',0);
}

function children(db,version,id,position) {
  const link={linkedRecordIds:[id]};
  sourceRecord(db,version,'milestones','stage-'+id,position,{所属项目:link,里程碑名称:'上线',状态:'进行中'});
  sourceRecord(db,version,'payments','pay-'+id,position,{项目:link,期次:'尾款'});
  sourceRecord(db,version,'comms','comm-'+id,position,{项目:link,主题:'沟通',沟通日期:'2026-11-25'});
  sourceRecord(db,version,'risks','risk-'+id,position,{项目:link,风险描述:'资料未齐',状态:'开放'});
}

function service(db,version,id,position,client,projectId) {
  const fields={客户名称:client,运维名称:'年度运维',备注:'从销帮帮核对联系人',项目:{linkedRecordIds:projectId?[projectId]:[]}};
  sourceRecord(db,version,'ops',id,position,fields);
  db.prepare('INSERT INTO ops_members VALUES(?,?,?,?,?)').run(version,id,'ma','项目经理',0);
}

function denied(response,operation) {
  assert.ok([403,404].includes(response.status),operation+' 应拒绝，得到 '+response.status);
}

test('共同负责人读取同一份项目资料、清单和工时进度',async t=>{
  const {db,version,pm,other,call,add,patch}=fixture(t);
  db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,'a',other.memberId,'项目经理',1);
  const visible=async actor=>(await call(actor)).data.projects.find(p=>p.id==='a');
  const original=await visible(other);
  assert.equal(original.revision,0);
  const saved=await patch(pm,'projects','a',original.revision,{note:'交付资料已补录',details:{actualEnd:'2026-06-23'}});
  assert.equal(saved.status,200);
  const shared=await visible(other);
  assert.equal(shared.actualEnd,'2026-06-23');
  assert.equal(shared.note,'交付资料已补录');
  assert.equal((await patch(other,'projects','a',original.revision,{note:'过期草稿'})).status,409);
  assert.equal((await patch(other,'projects','a',shared.revision,{details:{priority:'高'}})).status,200);
  const updated=await visible(pm);
  assert.equal(updated.actualEnd,'2026-06-23');
  assert.equal(updated.priority,'高');

  const workload=await call(pm,'PUT','/projects/a/workload',{version,revision:0,items:[{name:'验收清单',days:1}]});
  assert.equal(workload.status,200);
  assert.equal((await visible(other)).workloadRevision,workload.data.revision);
  assert.equal((await call(other,'GET','/projects/a/workload')).data.items[0].name,'验收清单');
  const time=await add(other,'workhours',{projectId:'a',memberId:other.memberId,date:'2026-06-23',hours:2,workType:'交付实施',content:'联合验收'});
  assert.equal(time.status,201);
  assert.equal((await visible(pm)).workhoursRevision,1);
  assert.equal((await call(pm,'GET','/workhours?project=a')).data.rows[0].content,'联合验收');
  denied(await call(pm,'GET','/projects/b/plan'),'访问另一位经理单独负责的项目');
});

test('工作台按销帮帮来源排除项目和子记录，保留普通项目与独立运维及源表',async t=>{
  const {db,version,owner,pm,call,patch,add}=fixture(t);
  project(db,version,'crm-u',2,'销帮帮_同一客户');
  project(db,version,'crm-h',3,'销帮帮-同一客户');
  project(db,version,'keep',4,'同一客户');
  project(db,version,'mention',5,'售后部销帮帮_对接客户');
  for(const [index,id] of ['crm-u','crm-h','keep'].entries())children(db,version,id,index);
  service(db,version,'linked-hidden',0,'同一客户','crm-u');
  service(db,version,'standalone-hidden',1,'销帮帮-同一客户');
  service(db,version,'standalone-hidden-u',2,'销帮帮_同一客户');
  service(db,version,'linked-visible',3,'同一客户','keep');
  service(db,version,'standalone-visible',4,'同一客户');

  for(const actor of [owner,pm]) {
    const {status,data}=await call(actor);
    assert.equal(status,200);
    assert.ok(data.projects.some(p=>p.id==='keep'));
    assert.ok(data.projects.some(p=>p.id==='mention'));
    assert.ok(!data.projects.some(p=>p.id.startsWith('crm-')));
    assert.deepEqual(data.ops.map(o=>o.id).sort(),['linked-visible','standalone-visible']);
    for(const key of ['payments','milestones','comms','risks']) {
      assert.deepEqual(data[key].map(r=>r.projectId),['keep'],key);
    }
    assert.equal((await call(actor,'GET','/projects/keep/plan')).status,200);
    denied(await call(actor,'GET','/projects/crm-u/plan'),'查看计划');
    denied(await call(actor,'GET','/projects/crm-h/workload'),'查看清单');
    denied(await patch(actor,'projects','crm-u',0,{note:'越界修改'}),'修改项目');
    denied(await patch(actor,'milestones','stage-crm-u',0,{status:'延期'}),'修改里程碑');
    denied(await patch(actor,'payments','pay-crm-h',0,{received:0}),'修改分期');
    denied(await patch(actor,'ops','standalone-hidden',0,{note:'越界修改'}),'修改独立服务');
    denied(await patch(actor,'ops','linked-hidden',0,{note:'越界修改'}),'修改关联服务');
    denied(await patch(actor,'comms','comm-crm-u',0,{summary:'越界修改'}),'修改客户沟通');
    denied(await patch(actor,'risks','risk-crm-h',0,{status:'已关闭'}),'修改项目风险');
    denied(await add(actor,'activities',{projectId:'crm-u',kind:'跟进',body:'越界新增'}),'添加跟进');
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM projects WHERE version=? AND record_id IN ('crm-h','crm-u')").get(version).n,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM ops WHERE version=?').get(version).n,5);
  assert.equal((await patch(pm,'ops','standalone-visible',0,{note:'继续服务'})).status,200);
});

test('重新导入后按新来源标识排除，历史维护记录不能使销帮帮项目重新出现在工作台',async t=>{
  const {db,version,owner,pm,call,add,patch}=fixture(t);
  const activity=await add(pm,'activities',{projectId:'a',kind:'跟进',body:'变更来源之前的跟进'});
  assert.equal(activity.status,201);
  assert.equal((await patch(pm,'projects','a',0,{note:'保留历史修改'})).status,200);
  assert.equal((await add(pm,'workhours',{projectId:'a',memberId:'ma',date:'2026-11-20',hours:2,workType:'开发',content:'现场开发'})).status,201);

  const next='b'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(next,'2026-11-26',next);
  sourceRecord(db,next,'members','ma',0,{姓名:'经理a'});
  project(db,next,'a',0,'销帮帮_原客户');
  project(db,next,'keep',1,'原客户');
  db.prepare('UPDATE current_import SET version=? WHERE singleton=1').run(next);

  for(const actor of [owner,pm]) {
    const workspace=(await call(actor)).data;
    assert.deepEqual(workspace.projects.map(p=>p.id),['keep']);
    assert.deepEqual(workspace.activities,[]);
    assert.deepEqual(workspace.archived,[]);
    const hours=await call(actor,'GET','/workhours');
    assert.equal(hours.status,200);
    assert.ok(!hours.data.rows.some(r=>r.projectId==='a'));
    denied(await call(actor,'GET','/projects/a/plan'),'重新导入后访问旧计划链接');
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM projects WHERE record_id='a' AND version IN (?,?)").get(version,next).n,2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM workspace_activities WHERE project_id='a'").get().n,1);
});

test('新录或改为销帮帮来源的项目和运维不留下成功但不可见的记录',async t=>{
  const {db,owner,pm,call,add,patch}=fixture(t);
  const blocked=r=>assert.equal(r.status,400,'客户标识应在写入前拒绝');
  for(const actor of [pm,owner]) {
    blocked(await add(actor,'projects',{name:'不进入交付台账',client:'销帮帮_其他业务',owner:pm.name,stage:'立项',startDate:'2026-11-01',planEnd:'2026-11-25'}));
    blocked(await add(actor,'ops',{name:'不进入运维台账',client:'销帮帮-其他业务'}));
  }
  const s=await add(pm,'ops',{name:'年度服务',client:'普通客户'});
  assert.equal(s.status,201);
  blocked(await patch(owner,'ops',s.data.ops.id,s.data.ops.revision,{client:'销帮帮_其他业务'}));
  const p=(await call(owner)).data.projects.find(row=>row.id==='a');
  blocked(await patch(owner,'projects',p.id,p.revision,{client:'销帮帮-其他业务'}));
  const result=(await call(owner)).data;
  assert.equal(result.ops.find(row=>row.id===s.data.ops.id).client,'普通客户');
  assert.equal(result.projects.find(row=>row.id===p.id).client,p.client);
  assert.equal(db.prepare("SELECT count(*) AS n FROM workspace_services").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM workspace_projects WHERE source_version IS NULL").get().n,0);
});
