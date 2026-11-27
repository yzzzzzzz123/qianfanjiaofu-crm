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
const pm2={uid:'demo-user-2',uni:'demo-pm-2',name:'演示经理乙',role:'pm'};
const forbidden=e=>e.status===403&&e.code==='FORBIDDEN';
const invalid=e=>e.status===400&&e.code==='INVALID_INPUT';
function setup(t,config={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-pm-create-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0],...config}});
}
function fields(extra={}){return {'项目名称':'虚构自建项目','客户名称':'虚构自建客户','开始日期':'2026-01-01','计划完成':'2026-12-31','项目阶段':'立项','评估人天':12,...extra};}
async function create(app,extra={},actor=pm){return (await app.service.write(actor,TABLES.projects,'create',{records:[{fields:fields(extra)}]})).records[0];}
async function patch(app,row,values,actor=pm,extra={}){return (await app.service.write(actor,TABLES.projects,'update',{records:[{id:row.id,version:row._version,fields:values,...extra}]})).records[0];}

test('PM 自建项目服务端固定本人，只有本人和负责人可见，审计及初始人天基线完整',async t=>{
  const app=setup(t),row=await create(app);
  assert.deepEqual(row.fields['负责PM'],[{unionId:pm.uni}]);
  assert.ok((await app.service.read(pm,TABLES.projects)).some(r=>r.id===row.id));
  assert.ok((await app.service.read(owner,TABLES.projects)).some(r=>r.id===row.id));
  assert.ok(!(await app.service.read(pm2,TABLES.projects)).some(r=>r.id===row.id));
  const history=await app.service.history(pm,row.id);assert.equal(history.originalEstDays,12);assert.deepEqual(history.entries,[]);
  const audit=(await app.service.audit(pm,row.id)).entries[0];assert.equal(audit.kind,'create');assert.equal(audit.status,'committed');
  assert.equal(audit.actor.unionId,pm.uni);assert.deepEqual(audit.changes[0].after['负责PM'],[{unionId:pm.uni}]);
});

test('负责人同一人可用 userId 或 unionId，最终保存规范身份而非客户端附加属性',async t=>{
  const app=setup(t);
  for(const identity of [[{userId:pm.uid}],[{unionId:pm.uni}],[{unionId:pm.uni,userId:pm.uid,name:'伪造昵称',role:'owner'}],[{userId:pm.uid},{unionId:pm.uni}],{value:[{userId:pm.uid}]},null,[]]){
    const row=await create(app,{'负责PM':identity});assert.deepEqual(row.fields['负责PM'],[{unionId:pm.uni}]);
  }
});

test('PM 建项拒绝他人、多负责人、混合身份和无法解析的负责人',async t=>{
  const app=setup(t);
  for(const identity of [[{unionId:pm2.uni}],[{userId:pm2.uid}],[{unionId:pm.uni},{unionId:pm2.uni}],[{unionId:pm.uni,userId:pm2.uid}],[{unionId:owner.uni}],[{name:pm.name}],[{userId:'unknown'}]]){
    await assert.rejects(create(app,{'负责PM':identity}),forbidden);
  }
  assert.equal((await app.service.read(owner,TABLES.projects)).length,2);assert.equal(app.store.get().audit.length,0);
});

test('PM 新建仅剔除敏感空默认值，非空关闭与定责材料和未知字段全部拒绝',async t=>{
  const app=setup(t),empty={'关闭类型':null,'关闭说明':'','关闭日期':null,'客户问题类型':null,'客户问题说明':'','客户确认文件':[],'客户确认链接':'','客户确认日期':null};
  const row=await create(app,empty);
  for(const key of Object.keys(empty))assert.equal(Object.hasOwn(row.fields,key),false,key+' 不应写入');
  for(const [key,value] of Object.entries({'关闭类型':'客户终止','关闭说明':'理由','关闭日期':'2026-01-01','客户问题类型':'责任待定','客户问题说明':'说明','客户确认文件':[{id:'fake'}],'客户确认链接':'https://example.invalid','客户确认日期':'2026-01-01','新系统项目ID':'foreign','项目':{linkedRecordIds:['demo-project-2']},'未知字段':null})){
    await assert.rejects(create(app,{[key]:value}),forbidden,key);
  }
  assert.equal((await app.service.read(owner,TABLES.projects)).length,3);
});

test('PM 自建仍可关联登记销售和开发人员，销售不能伪作开发投入',async t=>{
  const app=setup(t),row=await create(app,{'销售':[{unionId:'demo-sales-1'}],'开发人员':[{userId:'demo-dev-user'}]});
  assert.deepEqual(row.fields['销售'],[{unionId:'demo-sales-1'}]);assert.deepEqual(row.fields['开发人员'],[{userId:'demo-dev-user'}]);
  const ts=await app.service.write(pm,TABLES.timesheets,'create',{records:[{fields:{'项目':{linkedRecordIds:[row.id]},'填报人':[{unionId:'demo-dev-1'}],'日期':'2026-10-17','工时数':8,'工作内容':'自建项目实施'}}]});
  assert.equal(ts.records[0].fields['投入角色'],'开发');assert.equal(ts.records[0].fields['录入人ID'],pm.uni);
  await assert.rejects(create(app,{'开发人员':[{unionId:'demo-sales-1'}]}),invalid);
  await assert.rejects(create(app,{'销售':[{unionId:'never-known'}]}),invalid);
});

test('负责人保留代他人建项权限，PM 不得修改另一个 PM 新建的项目',async t=>{
  const app=setup(t),row=await create(app,{'负责PM':[{unionId:pm2.uni}]},owner);
  assert.deepEqual(row.fields['负责PM'],[{unionId:pm2.uni}]);
  await assert.rejects(patch(app,row,{'备注':'越权'},pm),forbidden);
  const updated=await patch(app,row,{'备注':'本人维护'},pm2);assert.equal(updated.fields['备注'],'本人维护');
});

test('项目名和客户名由服务端必填校验，合法值去首尾空白',async t=>{
  const app=setup(t);
  for(const name of ['项目名称','客户名称'])for(const value of [undefined,null,'','   ',123,{},[]]){
    const values=fields({[name]:value});if(value===undefined)delete values[name];
    await assert.rejects(app.service.write(pm,TABLES.projects,'create',{records:[{fields:values}]}),invalid);
    await assert.rejects(app.service.write(owner,TABLES.projects,'create',{records:[{fields:values}]}),invalid);
  }
  const row=await create(app,{'项目名称':'  名称  ','客户名称':'  客户  '});assert.equal(row.fields['项目名称'],'名称');assert.equal(row.fields['客户名称'],'客户');
  for(const name of ['项目名称','客户名称'])await assert.rejects(patch(app,row,{[name]:'  '}),invalid);
});

test('PM 建项必填计划仍有效；批量中一条跨负责人时整批不写',async t=>{
  const app=setup(t);
  await assert.rejects(create(app,{'开始日期':null}),invalid);await assert.rejects(create(app,{'计划完成':'2025-12-31'}),invalid);
  await assert.rejects(app.service.write(pm,TABLES.projects,'create',{records:[{fields:fields({'项目名称':'合法'})},{fields:fields({'项目名称':'越权','负责PM':[{unionId:pm2.uni}]})}]}),forbidden);
  assert.equal((await app.service.read(owner,TABLES.projects)).length,2);assert.equal(app.store.get().audit.length,0);
});

test('PM 自建后可改计划和带原因调整人天，但不能转交、关闭恢复、改成员删除或设置',async t=>{
  const app=setup(t);let row=await create(app);
  row=await patch(app,row,{'计划完成':'2026-11-30'});assert.equal(row.fields['计划完成'],'2026-11-30');
  await assert.rejects(patch(app,row,{'评估人天':14}),invalid);
  row=await patch(app,row,{'评估人天':14},pm,{budgetReason:'确认新增范围'});
  assert.equal((await app.service.history(pm,row.id)).entries[0].reason,'确认新增范围');
  for(const values of [{'负责PM':[{unionId:pm2.uni}]},{'负责PM':[{unionId:pm.uni}]},{'关闭类型':'已关闭'},{'关闭类型':null},{'客户确认文件':[]},{'客户确认链接':''}])await assert.rejects(patch(app,row,values),forbidden);
  await assert.rejects(app.service.write(pm,TABLES.projects,'delete',{recordIds:[row.id],versions:{[row.id]:row._version}}),forbidden);
  await assert.rejects(app.service.write(pm,TABLES.members,'create',{records:[{fields:{'姓名':'越权成员','角色':'项目经理'}}]}),forbidden);
  await assert.rejects(app.service.updateSettings(pm,app.service.settings()),forbidden);
});

test('内部 writeUnlocked 可在同一锁内执行，仍检查只读并复用版本与审计流程',async t=>{
  const app=setup(t),row=await create(app);let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('内部写入发生重复锁')),5000);});
  try{
    const result=await Promise.race([app.service.lock(()=>app.service.writeUnlocked(pm,TABLES.projects,'update',{records:[{id:row.id,version:row._version,fields:{'备注':'内部服务更新'}}]})),timeout]);
    assert.equal(result.records[0].fields['备注'],'内部服务更新');assert.equal(app.store.get().audit.at(-1).status,'committed');
  }finally{clearTimeout(timer);}
  const readOnly=setup(t,{readOnly:true});
  await assert.rejects(readOnly.service.write(pm,TABLES.projects,'create',{records:[{fields:fields()}]}),forbidden);
  await assert.rejects(readOnly.service.lock(()=>readOnly.service.writeUnlocked(pm,TABLES.projects,'create',{records:[{fields:fields()}]})),forbidden);
});
