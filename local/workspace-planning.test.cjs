'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path');
const {planningRequest,updateSingleStage}=require('./workspace-planning.cjs');
const PlanExcel=require('../app/public/plan-excel'),WorkloadExcel=require('../app/public/workload-excel');
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const dir=path.join(__dirname,'migrations');
  for (const m of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(path.join(dir,m),'utf8'));
  db.exec('PRAGMA foreign_keys=ON');
  const v='a'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(v,'2026-11-25',v);
  db.prepare('INSERT INTO current_import VALUES(1,?)').run(v);
  db.prepare(`INSERT INTO workspace_projects(id,name,client,stage,owner,start_date,plan_end,note)
    VALUES('p','项目','客户','立项','张三','2025-01-01','2025-06-30','')`).run();
  const helpers={
    projectOf:()=>db.prepare(`SELECT p.id,p.name,p.client,p.start_date AS startDate,p.plan_end AS planEnd,p.note,p.revision,e.days AS estimatedDays
      FROM workspace_projects p LEFT JOIN workspace_estimates e ON e.project_id=p.id WHERE id='p'`).get(),
    rememberProject:()=>{},checkVersion:(db,input)=>assert.equal(input.version,v)
  };
  function call(section,method='GET',payload={},action='',fileId='',actor={name:'张三',role:'pm'}) {
    db.exec('BEGIN');
    try {
      const result=planningRequest(db,{projectId:'p',section,action,fileId,method,payload:{version:v,...payload},
        actor},helpers);
      db.exec('COMMIT');return result;
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  return {db,call,helpers,v};
}
test('计划保存与单阶段录入共用读模型，省略行保留，跨项目编号和并发旧草稿被拒绝',async t=>{
  const {call,db,helpers,v}=fixture(t);
  const start=call('plan');
  const a={name:'设计',planStart:'2025-01-01',planDate:'2025-01-01',status:'未开始',deliverable:'方案'};
  const b={...a,name:'验收',planStart:'2025-02-01',planDate:'2025-02-28'};
  const saved=call('plan','PUT',{revision:start.revision,stages:[a,b]});
  assert.equal(saved.stages.length,2);
  const design=saved.stages.find(s=>s.name===a.name);
  const next=call('plan','PUT',{revision:saved.revision,stages:[{id:design.id,deliverable:'签字方案'}]});
  assert.equal(next.stages.length,2);
  assert.equal(next.stages.find(s=>s.id===design.id).deliverable,'签字方案');
  assert.equal(db.prepare('SELECT count(*) n FROM 工作台阶段').get().n,2);
  assert.throws(()=>call('plan','PUT',{revision:start.revision,stages:[]}),{status:409});
  assert.throws(()=>call('plan','PUT',{revision:next.revision,stages:[{...a,id:'elsewhere'}]}),{status:400});
  for (const patch of [{name:'越界',planDate:'2026-01-01'},{name:'无实绩',status:'已完成'}]) {
    assert.throws(()=>call('plan','PUT',{revision:next.revision,stages:[{...a,...patch}]}),{status:400});
  }
  const updated=updateSingleStage(db,design.id,{version:v,revision:design.revision+1,status:'已完成',actualDate:'2025-03-01'},helpers);
  assert.equal(updated.data.milestone.status,'已完成');
  const workbook=PlanExcel.write({project:{name:'项目'},stages:[a,b]});
  assert.deepEqual((await PlanExcel.read(workbook)).stages.map(x=>x.name),['设计','验收']);
  const afterUpdate=call('plan');
  const deletion={revision:afterUpdate.revision,stages:[],removedIds:[design.id]};
  assert.throws(()=>call('plan','PUT',deletion),{status:403});
  const remaining=call('plan','PUT',deletion,'','',{name:'经理',subject:'manager',role:'owner',developerSubject:'dev',developerName:'代理'});
  assert.deepEqual(remaining.stages.map(s=>s.name),['验收']);
  const mark=db.prepare('SELECT * FROM workspace_plan_removals').get();
  assert.equal(mark.operator_subject,'dev');assert.equal(mark.owner_subject,'manager');assert.equal(JSON.parse(mark.original_json).name,'设计');
});
test('只存原件、首版明细、缺失与零人天、原因和历史核定保持一致',async t=>{
  const {call}=fixture(t);
  const file={name:'清单.pdf',base64:Buffer.from('%PDF-1.7 example').toString('base64')};
  let value=call('workload','PUT',{revision:0,items:[],file});
  assert.equal(value.baseline,null);
  const stored=call('workload','GET',{},'files',value.files[0].id).file;
  assert.equal(stored.buffer.toString(),'%PDF-1.7 example');
  assert.throws(()=>call('workload','GET',{},'files','0'.repeat(64)),{status:404});
  assert.throws(()=>call('workload','PUT',{revision:value.revision,items:[{name:'实施'}]}),{status:400});
  value=call('workload','PUT',{revision:value.revision,items:[{id:null,name:'实施'},{name:'售前',days:0}],reason:'补实物清单'});
  assert.equal(value.total,null);assert.equal(value.baseline.items.length,2);
  assert.throws(()=>call('workload','POST',{revision:value.revision,projectRevision:0,reason:'核对'},'reconcile'),{status:400});
  const fixed=value.items.map(i=>({...i,days:i.days??2.5}));
  const xlsx=WorkloadExcel.write({items:fixed});
  assert.deepEqual((await WorkloadExcel.read(xlsx)).items.map(i=>i.days),[2.5,0]);
  value=call('workload','PUT',{revision:value.revision,items:fixed,reason:'确认工作范围'});
  assert.equal(value.total,2.5);assert.equal(value.project.estimatedDays,null);
  value=call('workload','POST',{revision:value.revision,projectRevision:value.project.revision,reason:'确认人天'},'reconcile');
  assert.equal(value.project.estimatedDays,2.5);
  assert.equal(value.baseline.items[0].days,null);
  assert.equal(value.history[0].reason,'确认人天');assert.equal(value.history[0].from,null);assert.equal(value.history[0].to,2.5);
});
test('已停用的阶段负责人能保留历史归属，不能新指派',t=>{
  const {call,db,v}=fixture(t);
  const record={fields:{'姓名':'人员','状态':'在职'}};
  db.prepare('INSERT INTO members(version,record_id,position,record_json) VALUES(?,?,?,?)').run(v,'person',0,JSON.stringify(record));
  const stage={name:'设计',planStart:'2025-01-01',planDate:'2025-02-01',ownerId:'person',status:'未开始'};
  let state=call('plan','PUT',{revision:call('plan').revision,stages:[stage]});
  db.prepare("INSERT INTO workspace_member_status VALUES('person','person',0,1,'管理员','2026-11-25')").run();
  state=call('plan','PUT',{revision:state.revision,stages:[{id:state.stages[0].id,deliverable:'修订说明'}]});
  assert.equal(state.stages[0].ownerId,'person');
  assert.throws(()=>call('plan','PUT',{revision:state.revision,stages:[{...stage,name:'新增'}]}),{status:400});
});
