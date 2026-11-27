'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {LegacySync,projectProjection,sameFields}=require('../lib/legacy-sync');
const cfg=require('../config/legacy-sync.json');
const rec=(id,fields)=>({id,fields});
const NOW='2026-10-16T10:00:00.000Z';
function setup(extra={}){
  const data={projects:[rec('p1',{'项目名称':'原始项目','客户名称':'示例客户','项目阶段':'执行交付','产品金额':200,'开发服务包金额':800})],milestones:[],timesheets:[],payments:[],ops:[]};
  const rows={[cfg.projectTable]:[],[cfg.opsTable]:[]};
  const counters={creates:0,updates:0,projectLists:0};
  const switches={create:'ok',update:'ok',onProjectList:null};
  const source={list:async table=>structuredClone(data[Object.keys(cfg.sourceTables).find(k=>cfg.sourceTables[k]===table)]||[])};
  const target={
    list:async table=>{if(table===cfg.projectTable){counters.projectLists++;if(switches.onProjectList)switches.onProjectList(counters.projectLists);}return structuredClone(rows[table]);},
    create:async(table,items)=>{counters.creates++;if(switches.create!=='fail-before')rows[table].push(...items.map((row,i)=>rec('old-'+counters.creates+'-'+i,structuredClone(row.fields))));if(switches.create!=='ok')throw Error('模拟创建响应丢失');},
    update:async(table,items)=>{counters.updates++;if(switches.update!=='fail-before')for(const row of items)Object.assign(rows[table].find(x=>x.id===row.id).fields,structuredClone(row.fields));if(switches.update!=='ok')throw Error('模拟更新响应丢失');}
  };
  const engine=new LegacySync({source,target,allowAutomatic:()=>true,enabled:true,projectMap:{},clock:()=>NOW,...extra});
  return {engine,source,target,data,rows,counters,switches};
}
async function initialize(x){const p=await x.engine.preview();await x.engine.run({planId:p.planId});}

test('归档请求未落地且响应未知时，下次不得自动重放',async()=>{
  const x=setup();await initialize(x);x.data.projects=[];x.switches.update='fail-before';
  const p=await x.engine.preview();await assert.rejects(x.engine.run({planId:p.planId}),/响应丢失/);
  assert.equal(x.counters.updates,1);
  const next=await x.engine.preview();assert.equal(next.conflicts.length,1);
  await assert.rejects(x.engine.run({automatic:true}),e=>e.status===409&&e.code==='LEGACY_SYNC_CONFLICT');
  assert.equal(x.counters.updates,1);
  assert.equal(x.engine.status().uncertain,1);
});

test('归档实际完成但响应丢失时，独立核对清除 pending',async()=>{
  const x=setup();await initialize(x);x.data.projects=[];x.switches.update='fail-after';
  const p=await x.engine.preview();await assert.rejects(x.engine.run({planId:p.planId}),/响应丢失/);
  const next=await x.engine.preview();assert.equal(next.items.length,0);assert.equal(next.conflicts.length,0);
  const result=await x.engine.run({planId:next.planId});
  assert.equal(result.uncertain,0);assert.equal(result.pending,false);assert.equal(x.counters.updates,1);
});

test('恢复按发送时 payload 核对，允许源记录后来变更继续同步',async()=>{
  const x=setup();x.switches.create='fail-after';
  const p=await x.engine.preview();await assert.rejects(x.engine.run({planId:p.planId}),/响应丢失/);
  x.data.projects[0].fields['项目名称']='后续修改项目';
  const next=await x.engine.preview();assert.equal(next.conflicts.length,0);assert.equal(next.counts.update,1);
  await x.engine.run({planId:next.planId});
  assert.equal(x.counters.creates,1);assert.equal(x.rows[cfg.projectTable][0].fields['项目名称'],'后续修改项目');
});

test('未知创建后源记录删除，仍恢复身份并归档目标',async()=>{
  const x=setup();x.switches.create='fail-after';const p=await x.engine.preview();
  await assert.rejects(x.engine.run({planId:p.planId}),/响应丢失/);x.data.projects=[];
  const next=await x.engine.preview();assert.equal(next.conflicts.length,0);assert.equal(next.counts.update,1);
  assert.equal(next.items[0].deleted,true);await x.engine.run({planId:next.planId});
  assert.equal(x.rows[cfg.projectTable][0].fields['新系统归档状态'],'源记录已删除');assert.equal(x.engine.status().uncertain,0);
});

test('未知创建未出现且源记录删除，不能跳过 pending 宣称完成',async()=>{
  const x=setup();x.switches.create='fail-before';const p=await x.engine.preview();
  await assert.rejects(x.engine.run({planId:p.planId}),/响应丢失/);x.data.projects=[];
  const next=await x.engine.preview();assert.equal(next.conflicts.length,1);
  await assert.rejects(x.engine.run({planId:next.planId}),e=>e.status===409);
  assert.equal(x.counters.creates,1);assert.equal(x.engine.status().uncertain,1);
});

test('新建前出现相同稳定身份，停止而非再次创建',async()=>{
  const x=setup();const p=await x.engine.preview();
  x.switches.onProjectList=count=>{if(count===3)x.rows[cfg.projectTable].push(rec('external',structuredClone(p.items[0].fields)));};
  await assert.rejects(x.engine.run({planId:p.planId}),e=>e.status===409);
  assert.equal(x.counters.creates,0);assert.equal(x.rows[cfg.projectTable].length,1);
});

test('归档后源恢复同一 ID，完整基线仍可用于恢复正常状态',async()=>{
  const x=setup();await initialize(x);const saved=structuredClone(x.data.projects);x.data.projects=[];
  const p=await x.engine.preview();await x.engine.run({planId:p.planId});x.data.projects=saved;
  const next=await x.engine.preview();assert.equal(next.conflicts.length,0);assert.equal(next.counts.update,1);
  await x.engine.run({planId:next.planId});assert.equal(x.rows[cfg.projectTable][0].fields['新系统归档状态'],'正常');
});

test('身份重复出现在已映射旧记录之外，不能静默切换映射',async()=>{
  const x=setup();await initialize(x);
  const clone=structuredClone(x.rows[cfg.projectTable][0]);clone.id='other';
  delete x.rows[cfg.projectTable][0].fields['新系统项目ID'];x.rows[cfg.projectTable].push(clone);
  const next=await x.engine.preview();assert.equal(next.conflicts.length,1);
});

test('数值字符串与数字等价，但不同身份命名空间不能误判相等',()=>{
  assert.equal(sameFields({'运维费':'7000.00','产品金额':'0'},{'运维费':7000,'产品金额':0}),true);
  assert.equal(sameFields({'PM':[{userId:'123'}]},{'PM':[{unionId:'123'}]}),false);
  assert.equal(sameFields({'到期日期':'2026-10-15T16:00:00.000Z'},{'到期日期':'2026-10-16'}),true);
});

test('非法金额不被归零或当作空金额发送',()=>{
  const project=rec('p',{'产品金额':'待确认'});
  assert.throws(()=>projectProjection(project,{payments:[],timesheets:[],milestones:[]},NOW),e=>e.status===422);
});

test('禁用或只读模式在引擎入口拒绝写入',async()=>{
  const disabled=setup();disabled.engine.enabled=false;
  await assert.rejects(disabled.engine.run({automatic:true}),e=>e.status===403&&e.code==='LEGACY_SYNC_DISABLED');
  const readOnly=setup({readOnly:true});await assert.rejects(readOnly.engine.run({automatic:true}),e=>e.status===403&&e.code==='READ_ONLY');
  assert.equal(readOnly.counters.creates,0);
});

test('同一状态文件的不同引擎互斥，第二实例不写且不覆盖状态',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-edge-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stateFile=path.join(dir,'state.json'),x=setup({stateFile});
  const p=await x.engine.preview();let release;const gate=new Promise(resolve=>{release=resolve;});
  const original=x.target.create;x.target.create=async(...args)=>{await gate;return original(...args);};
  const running=x.engine.run({planId:p.planId});
  // 等待真正进入未决写入，而非依赖任意长的定时器。
  for(let i=0;i<20&&!Object.keys(x.engine.state.pending).length;i++)await new Promise(resolve=>setImmediate(resolve));
  const other=new LegacySync({source:x.source,target:x.target,allowAutomatic:()=>true,enabled:true,projectMap:{},clock:()=>NOW,stateFile});
  await assert.rejects(other.run({planId:p.planId}),e=>e.status===409&&e.code==='LEGACY_SYNC_BUSY');
  release();await running;assert.equal(x.counters.creates,1);
});

test('状态文件绑定来源 Base，不允许换库复用历史映射',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-scope-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stateFile=path.join(dir,'state.json'),x=setup({stateFile,sourceBaseId:'source-one'});await x.engine.preview();
  assert.throws(()=>setup({stateFile,sourceBaseId:'source-two'}),e=>e.code==='LEGACY_SYNC_SCOPE_MISMATCH');
});

test('没有回款计划和工时记录时，旧表保留未知而不是零',()=>{
  const x=setup(),out=projectProjection(x.data.projects[0],x.data,NOW);
  for(const name of ['新系统应收金额','新系统已收金额','新系统未收金额','新系统实际人天','首付款','上线款','尾款'])assert.equal(out[name],null,name);
  assert.deepEqual(out['已回款情况'],[]);assert.match(out['新系统回款明细'],/待核实/);
});

test('实收有未知项，实收未收汇总和回款情况保持未知',()=>{
  const x=setup();x.data.payments=[rec('a',{'项目':{linkedRecordIds:['p1']},'期次':'首付款','应收金额':100,'实际回款金额':50}),rec('b',{'项目':{linkedRecordIds:['p1']},'期次':'尾款','应收金额':200})];
  const out=projectProjection(x.data.projects[0],x.data,NOW);
  assert.equal(out['新系统应收金额'],300);assert.equal(out['新系统已收金额'],null);assert.equal(out['新系统未收金额'],null);
  assert.deepEqual(out['已回款情况'],[]);assert.match(out['新系统回款明细'],/已收待核实/);
});

test('应收不完整时汇总应收及未收未知，期次摘要注明待核实',()=>{
  const x=setup();x.data.payments=[rec('a',{'项目':{linkedRecordIds:['p1']},'期次':'首付款','实际回款金额':0})];
  const out=projectProjection(x.data.projects[0],x.data,NOW);
  assert.equal(out['新系统应收金额'],null);assert.equal(out['新系统已收金额'],0);assert.equal(out['新系统未收金额'],null);assert.equal(out['首付款'],null);
  assert.deepEqual(out['已回款情况'],[]);assert.match(out['新系统回款明细'],/应收待核实 已收0/);
});

test('未收金额逐笔计算，某期超收不冲减其他期欠款',()=>{
  const x=setup();x.data.payments=[rec('a',{'项目':{linkedRecordIds:['p1']},'期次':'首付款','应收金额':100,'实际回款金额':150}),rec('b',{'项目':{linkedRecordIds:['p1']},'期次':'尾款','应收金额':100,'实际回款金额':0})];
  const out=projectProjection(x.data.projects[0],x.data,NOW);
  assert.equal(out['新系统应收金额'],200);assert.equal(out['新系统已收金额'],150);assert.equal(out['新系统未收金额'],100);
  assert.deepEqual(out['已回款情况'],['首付款']);assert.equal(out['上线款'],null);
});

test('已填零工时保持零，空工时不冒认为零',()=>{
  const x=setup();x.data.timesheets=[rec('t',{'项目':{linkedRecordIds:['p1']},'投入角色':'开发','工时数':0})];
  assert.equal(projectProjection(x.data.projects[0],x.data,NOW)['新系统实际人天'],0);
  x.data.timesheets[0].fields['工时数']='';
  assert.equal(projectProjection(x.data.projects[0],x.data,NOW)['新系统实际人天'],null);
});

test('同步冲突细节通过 error.details 提供给接口层',async()=>{
  const x=setup();await initialize(x);x.rows[cfg.projectTable][0].fields['项目名称']='外部修改';
  await assert.rejects(x.engine.run({automatic:true}),error=>error.status===409&&Array.isArray(error.details?.conflicts)&&error.details.conflicts.length===1);
});
