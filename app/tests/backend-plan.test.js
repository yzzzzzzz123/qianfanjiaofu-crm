'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createApp}=require('../server');
const {TABLES}=require('../lib/backend-adapter');

const owner={uid:'',uni:'demo-owner',name:'演示负责人',role:'owner'};
const pm={uid:'demo-user-1',uni:'demo-pm-1',name:'演示经理甲',role:'pm'};
const projectId='demo-project-1';
const otherProjectId='demo-project-2';
const linked=id=>({linkedRecordIds:[id]});
const invalid=e=>e.status===400&&e.code==='INVALID_INPUT';
const forbidden=e=>e.status===403&&e.code==='FORBIDDEN';
const shanghaiToday=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const nextDay=date=>new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-plan-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const app=createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
  app.store.mutate(s=>{
    for(const row of s.records[TABLES.projects]){
      row.fields['开始日期']='2000-01-01';
      row.fields['计划完成']='2000-12-31';
    }
  });
  return app;
}
function project(fields={}){
  return {'项目名称':'虚构计划验证项目','客户名称':'虚构计划客户','负责PM':[{unionId:pm.uni}],'开始日期':'2000-01-01','计划完成':'2000-12-31',...fields};
}
function milestone(fields={}){
  return {'里程碑名称':'虚构实施阶段','所属项目':linked(projectId),'计划开始':'2000-01-10','计划完成':'2000-01-20','状态':'未开始',...fields};
}
async function create(app,table,fields,actor=owner){
  return (await app.service.write(actor,table,'create',{records:[{fields}]})).records[0];
}
async function latest(app,table,id,actor=owner){
  return (await app.service.read(actor,table)).find(row=>row.id===id);
}
async function update(app,table,id,fields,actor=owner){
  const row=await latest(app,table,id,actor);
  return (await app.service.write(actor,table,'update',{records:[{id,version:row._version,fields}]})).records[0];
}

test('新建权限与阶段归属：PM可建本人项目，阶段必须归属自己的单个项目',async t=>{
  const app=setup(t);
  const created=await create(app,TABLES.projects,project(),pm);
  assert.deepEqual(created.fields['负责PM'],[{unionId:pm.uni}]);
  await assert.rejects(create(app,TABLES.projects,project({'负责PM':[{unionId:'demo-pm-2'}]}),pm),forbidden);
  assert.equal(created.fields['开始日期'],'2000-01-01');
  const ownStage=await create(app,TABLES.milestones,milestone(),pm);
  assert.deepEqual(ownStage.fields['所属项目'],linked(projectId));
  await assert.rejects(create(app,TABLES.milestones,milestone({'所属项目':linked(otherProjectId)}),pm),forbidden);
  for(const ids of [[],['missing-project'],[projectId,otherProjectId]]){
    await assert.rejects(create(app,TABLES.milestones,milestone({'所属项目':{linkedRecordIds:ids}})),invalid);
  }
  // 两个项目均属于同一 PM 时，仍应拒绝一条阶段关联多个项目。
  await assert.rejects(create(app,TABLES.milestones,milestone({'所属项目':{linkedRecordIds:[projectId,created.id]}}),pm),invalid);
  assert.equal((await app.service.read(owner,TABLES.milestones)).length,1);
});

test('新建项目和阶段必须填完整计划，阶段名称不能仅为空白',async t=>{
  const app=setup(t);
  for(const [table,make,fields] of [[TABLES.projects,project,['开始日期','计划完成']],[TABLES.milestones,milestone,['计划开始','计划完成']]]){
    for(const field of fields){
      for(const value of [undefined,null,'']){
        const data=make({[field]:value});
        if(value===undefined)delete data[field];
        await assert.rejects(create(app,table,data),invalid,field+' 缺失应拒绝');
      }
    }
  }
  for(const name of [undefined,null,'','   ']){
    const data=milestone({'里程碑名称':name});
    if(name===undefined)delete data['里程碑名称'];
    await assert.rejects(create(app,TABLES.milestones,data),invalid);
  }
  assert.equal((await app.service.read(owner,TABLES.projects)).length,2);
  assert.equal((await app.service.read(owner,TABLES.milestones)).length,0);
});

test('计划与实际日期只接受真实 YYYY-MM-DD，拒绝溢出日期、时间戳和自动宽松转换',async t=>{
  const app=setup(t);
  const badDates=['2000-1-10','2001-02-29','2000-02-30','2000-01-10T00:00:00Z',947462400000,true,' 2000-01-10 '];
  for(const [table,make,fields] of [[TABLES.projects,project,['开始日期','计划完成','实际完成']],[TABLES.milestones,milestone,['计划开始','计划完成','实际完成']]]){
    for(const field of fields){
      for(const value of badDates)await assert.rejects(create(app,table,make({[field]:value})),invalid,field+' 不应接受 '+String(value));
    }
  }
  const leap=await create(app,TABLES.projects,project({'开始日期':'2000-02-29','计划完成':'2000-02-29','实际完成':'2000-02-29'}));
  assert.equal(leap.fields['实际完成'],'2000-02-29');
  const sameDay=await create(app,TABLES.milestones,milestone({'计划开始':'2000-02-29','计划完成':'2000-02-29','实际完成':'2000-02-29','状态':'已完成'}));
  assert.equal(sameDay.fields['计划开始'],sameDay.fields['计划完成']);
});

test('计划结束不可早于开始；实际不可早于开始或晚于上海今天，允许延期完成',async t=>{
  const app=setup(t),today=shanghaiToday(),tomorrow=nextDay(today);
  for(const [table,make,start] of [[TABLES.projects,project,'开始日期'],[TABLES.milestones,milestone,'计划开始']]){
    for(const fields of [{[start]:'2000-01-20','计划完成':'2000-01-19'},{'实际完成':'1999-12-31'},{'实际完成':tomorrow}]){
      await assert.rejects(create(app,table,make(fields)),invalid);
    }
    const late=await create(app,table,make({'计划完成':'2000-01-20','实际完成':today,...(table===TABLES.milestones?{'状态':'已完成'}:{})}));
    assert.equal(late.fields['实际完成'],today,'今天可以登记实际完成，即使已晚于计划');
  }
  const planned=await create(app,TABLES.projects,project({'开始日期':tomorrow,'计划完成':nextDay(tomorrow)}));
  assert.equal(planned.fields['开始日期'],tomorrow,'未来计划日期应允许');
});

test('多阶段允许重叠且可落在项目边界；阶段不得超出所属项目已填总体计划',async t=>{
  const app=setup(t);
  const first=await create(app,TABLES.milestones,milestone({'里程碑名称':'阶段甲','计划开始':'2000-01-01','计划完成':'2000-07-01'}),pm);
  const second=await create(app,TABLES.milestones,milestone({'里程碑名称':'阶段乙','计划开始':'2000-06-01','计划完成':'2000-12-31'}),pm);
  assert.notEqual(first.id,second.id);
  for(const fields of [{'计划开始':'1999-12-31'},{'计划完成':'2001-01-01'}]){
    await assert.rejects(create(app,TABLES.milestones,milestone(fields),pm),invalid);
    await assert.rejects(update(app,TABLES.milestones,first.id,fields,pm),invalid);
  }
  const saved=await latest(app,TABLES.milestones,first.id);
  assert.equal(saved.fields['计划开始'],'2000-01-01');
  assert.equal(saved.fields['计划完成'],'2000-07-01');
  // 总体计划允许先改，已有阶段另行调整，避免所有计划必须一次同步修改。
  const narrowed=await update(app,TABLES.projects,projectId,{'计划完成':'2000-06-30'},pm);
  assert.equal(narrowed.fields['计划完成'],'2000-06-30');
  assert.equal((await latest(app,TABLES.milestones,second.id)).fields['计划完成'],'2000-12-31');
});

test('历史项目只填单侧或未填总体计划时，阶段按已有边界校验',async t=>{
  const app=setup(t);
  const setBounds=fields=>app.store.mutate(s=>{const p=s.records[TABLES.projects].find(r=>r.id===projectId);delete p.fields['开始日期'];delete p.fields['计划完成'];Object.assign(p.fields,fields);});
  setBounds({'开始日期':'2000-01-01'});
  await create(app,TABLES.milestones,milestone({'计划完成':'2001-01-01'}));
  await assert.rejects(create(app,TABLES.milestones,milestone({'计划开始':'1999-12-31'})),invalid);
  setBounds({'计划完成':'2000-12-31'});
  await create(app,TABLES.milestones,milestone({'计划开始':'1999-01-01'}));
  await assert.rejects(create(app,TABLES.milestones,milestone({'计划完成':'2001-01-01'})),invalid);
  setBounds({});
  const noBounds=await create(app,TABLES.milestones,milestone({'计划开始':'1999-01-01','计划完成':'2001-01-01'}));
  assert.equal(noBounds.fields['计划完成'],'2001-01-01');
});

test('历史缺失或错误日期不阻止无关编辑；提交日期必须重新校验且可修复旧计划',async t=>{
  const app=setup(t);
  app.store.mutate(s=>{
    const p=s.records[TABLES.projects].find(r=>r.id===projectId);
    p.fields['开始日期']='2001-02-29';delete p.fields['计划完成'];
    s.records[TABLES.milestones].push({id:'legacy-stage',fields:{'里程碑名称':'历史阶段','所属项目':linked(projectId),'计划开始':'2000-02-30','状态':'未开始'}});
  });
  const editedProject=await update(app,TABLES.projects,projectId,{'备注':'补充历史说明'},pm);
  assert.equal(editedProject.fields['开始日期'],'2001-02-29');
  assert.equal(editedProject.fields['备注'],'补充历史说明');
  const editedStage=await update(app,TABLES.milestones,'legacy-stage',{'交付物':'补充历史交付物'},pm);
  assert.equal(editedStage.fields['计划开始'],'2000-02-30');
  await assert.rejects(update(app,TABLES.projects,projectId,{'计划完成':'2000-12-31'},pm),invalid,'改计划时须一并修复非空的非法历史日期');
  await assert.rejects(update(app,TABLES.projects,projectId,{'开始日期':'2001-02-29'},pm),invalid);
  await assert.rejects(update(app,TABLES.milestones,'legacy-stage',{'计划完成':'2000-01-20'},pm),invalid);
  await update(app,TABLES.projects,projectId,{'开始日期':'2000-01-01','计划完成':'2000-12-31'},pm);
  const repaired=await update(app,TABLES.milestones,'legacy-stage',{'计划开始':'2000-01-10','计划完成':'2000-01-20'},pm);
  assert.equal(repaired.fields['计划开始'],'2000-01-10');
  await assert.rejects(update(app,TABLES.milestones,repaired.id,{'计划开始':null},pm),invalid);
  app.store.mutate(s=>{const p=s.records[TABLES.projects].find(r=>r.id===otherProjectId);delete p.fields['开始日期'];delete p.fields['计划完成'];});
  const partial=await update(app,TABLES.projects,otherProjectId,{'计划完成':'2000-12-31'});
  assert.equal(partial.fields['计划完成'],'2000-12-31','旧项目日期缺失时允许单侧补录');
  assert.equal(partial.fields['开始日期'],undefined);
});

test('已完成阶段必须有实际日期，旧完成记录无关编辑兼容但状态或实际日期变更要校验',async t=>{
  const app=setup(t);
  await assert.rejects(create(app,TABLES.milestones,milestone({'状态':'已完成'})),invalid);
  const stage=await create(app,TABLES.milestones,milestone(),pm);
  await assert.rejects(update(app,TABLES.milestones,stage.id,{'状态':'已完成'},pm),invalid);
  const completed=await update(app,TABLES.milestones,stage.id,{'状态':'已完成','实际完成':'2000-01-20'},pm);
  assert.equal(completed.fields['状态'],'已完成');
  await assert.rejects(update(app,TABLES.milestones,stage.id,{'实际完成':null},pm),invalid);
  app.store.mutate(s=>{delete s.records[TABLES.milestones].find(r=>r.id===stage.id).fields['实际完成'];});
  const legacy=await update(app,TABLES.milestones,stage.id,{'交付物':'保留历史待补日期'},pm);
  assert.equal(legacy.fields['状态'],'已完成');
  await assert.rejects(update(app,TABLES.milestones,stage.id,{'状态':'已完成'},pm),invalid);
});

test('阶段改所属项目时重新校验权限及新项目范围；无效批量新增不产生部分写入',async t=>{
  const app=setup(t),stage=await create(app,TABLES.milestones,milestone(),pm);
  app.store.mutate(s=>{const p=s.records[TABLES.projects].find(r=>r.id===otherProjectId);p.fields['开始日期']='2000-02-01';p.fields['计划完成']='2000-02-29';});
  await assert.rejects(update(app,TABLES.milestones,stage.id,{'所属项目':linked(otherProjectId)},pm),forbidden);
  await assert.rejects(update(app,TABLES.milestones,stage.id,{'所属项目':linked(otherProjectId)}),invalid);
  const moved=await update(app,TABLES.milestones,stage.id,{'所属项目':linked(otherProjectId),'计划开始':'2000-02-01','计划完成':'2000-02-29'});
  assert.deepEqual(moved.fields['所属项目'],linked(otherProjectId));
  const before=(await app.service.read(owner,TABLES.milestones)).length;
  await assert.rejects(app.service.write(owner,TABLES.milestones,'create',{records:[{fields:milestone({'里程碑名称':'合法批量阶段'})},{fields:milestone({'里程碑名称':'超界批量阶段','计划完成':'2001-01-01'})}]}),invalid);
  assert.equal((await app.service.read(owner,TABLES.milestones)).length,before);
});
