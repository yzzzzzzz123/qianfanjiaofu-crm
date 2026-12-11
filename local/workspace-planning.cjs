'use strict';
const {randomUUID}=require('node:crypto');
const {version}=require('../app/lib/backend-store');
const {normalizeItems,decodeAttachment}=require('../app/lib/workload-service');
const {validatePlan,validDate}=require('../app/lib/plan-validation');
const {inactivePeople}=require('./workspace-admin.cjs');
const {isLaunchStage,registeredLaunchDate}=require('../workspace/stage-dates.js');

const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const text=(v,label,max=2000)=>{
  if (typeof v!=='string'||v.length>max||v.includes('\0')) fail(400,label+'格式不正确');
  return v.trim();
};
function stageOwners(row) {
  const stored=row.ownerId;
  const ownerIds=stored?.startsWith('[')?JSON.parse(stored):stored?[stored]:[];
  return {...row,ownerId:ownerIds[0] || null,ownerIds};
}
function presentStage(row) {
  if (!isLaunchStage(row.name)) return row;
  const launchDate=registeredLaunchDate(row) || null;
  const dateKey=Object.hasOwn(row,'dueOn')?'dueOn':'planDate';
  return {...row,launchDate,[dateKey]:launchDate,planStart:null,actualDate:null};
}
const stageDetails=row=>presentStage(stageOwners(row));
const readStages=(db,id)=>db.prepare(`SELECT 阶段记录ID AS id,阶段名称 AS name,计划开始日期 AS planStart,
  计划完成日期 AS planDate,负责人ID AS ownerId,阶段状态 AS status,实际完成日期 AS actualDate,
  交付物 AS deliverable,来源阶段原文 AS sourceText,修订号 AS revision FROM 工作台阶段
  WHERE 关联项目记录ID=? ORDER BY coalesce(原表行号,2147483647),计划完成日期,阶段记录ID`).all(id).map(stageOwners);
function plan(db,project,stages=readStages(db,project.id)) {
  return {project,stages:stages.map(presentStage),revision:version([project.revision,stages])};
}
const keys={name:'里程碑名称',planStart:'计划开始',planDate:'计划完成',status:'状态',actualDate:'实际完成',deliverable:'交付物'};
function setLaunchDate(stage,row,before) {
  const wasLaunch=isLaunchStage(before?.name);
  const previous=registeredLaunchDate(before);
  const legacy=[row.actualDate,row.planDate,row.planStart].find(value=>value!=null && value!=='');
  const date=text(row.launchDate ?? legacy ?? previous,'上线日期');
  const dateChanged=!wasLaunch || date!==previous;
  const statusChanged=stage.status!==(before?.status || '');
  if (statusChanged && stage.status && !['未开始','进行中','已完成','延期'].includes(stage.status)) fail(400,'阶段状态无效');
  if (dateChanged || statusChanged) {
    if ((dateChanged || stage.status==='已完成') && !validDate(date)) fail(400,'请填写有效的上线日期');
    if (date && stage.status==='已完成') {
      const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
      if (date>today) fail(400,'已完成的上线日期不能晚于今天');
    }
  }
  // Unrelated edits keep the source dates of old stages. Changing the date stores one day.
  stage.planStart=dateChanged?'':before.planStart || '';
  stage.planDate=dateChanged?date:before.planDate || '';
  stage.actualDate=dateChanged?'':before.actualDate || '';
}
function storeStage(db,project,row,before,onProgress) {
  if (!row || typeof row!=='object' || Array.isArray(row)) fail(400,'阶段内容格式无效');
  const stage={},fields={},patch={};
  for (const [key,label] of Object.entries(keys)) {
    const old=before?.[key] || '', value=row[key] ?? old;
    stage[key]=text(value,label,key==='deliverable'?4000:300);
  }
  const launch=isLaunchStage(stage.name);
  if (launch) setLaunchDate(stage,row,before);
  for (const [key,label] of Object.entries(keys)) {
    fields[label]=stage[key];
    if (!before || stage[key]!== (before[key] || '')) patch[label]=stage[key];
  }
  const previous=before?.ownerIds || [];
  const owners=Object.hasOwn(row,'ownerIds')?row.ownerIds:row.ownerId===undefined?previous:row.ownerId?[row.ownerId]:[];
  if (!Array.isArray(owners) || owners.length>200 || new Set(owners).size!==owners.length ||
    owners.some(id=>typeof id!=='string' || !id || id.length>300)) fail(400,'阶段负责人名单无效');
  const ownersChanged=owners.length!==previous.length || owners.some(id=>!previous.includes(id));
  if (!Object.keys(patch).length && !ownersChanged) return;
  if (ownersChanged) {
    const active=db.prepare('SELECT 1 FROM members m JOIN current_import c ON c.version=m.version WHERE m.record_id=?');
    const disabled=inactivePeople(db);
    if (owners.some(id=>!previous.includes(id) && (!active.get(id) || disabled.has(id)))) fail(400,'请选择在职的阶段负责人');
    patch['负责人']=owners[0] || '';
  }
  if (!launch) validatePlan({type:'milestone',fields,patch,create:!before || isLaunchStage(before.name),
    normalizeDate:v=>v || '',choice:v=>v});
  if (!before && !stage.status) stage.status='未开始';
  const stageId=before?.id || 'stage-'+randomUUID();
  db.prepare(`INSERT INTO workspace_plan_stages(id,project_id,local_stage,name,plan_start,due_on,owner_id,status,actual_date,deliverable,revision,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,plan_start=excluded.plan_start,
    due_on=excluded.due_on,owner_id=excluded.owner_id,status=excluded.status,actual_date=excluded.actual_date,
    deliverable=excluded.deliverable,revision=excluded.revision,updated_at=excluded.updated_at`).run(
    stageId,project.id,before?0:1,stage.name,stage.planStart,stage.planDate,
    owners.length>1?JSON.stringify(owners):owners[0] || '',stage.status,
    stage.actualDate,stage.deliverable,(before?.revision || 0)+1,new Date().toISOString());
  const summary=!before?'新增里程碑':Object.entries(patch).map(([label,val])=>label+'：'+(val || '已清空')).join('，');
  onProgress?.(project.id,stage.name+' · '+summary,stageId);
}
function savePlan(db,project,payload,helpers,actor) {
  const stages=readStages(db,project.id);
  const current=plan(db,project,stages);
  if (current.revision!==payload.revision) fail(409,'项目或计划已变化，请刷新并核对');
  if (!Array.isArray(payload.stages) || payload.stages.length>100) fail(400,'每个项目最多支持 100 个阶段');
  const index=new Map(stages.map(s=>[s.id,s])), seen=new Set(), names=new Set(stages.map(s=>s.name));
  const removed=payload.removedIds ?? [];
  if (!Array.isArray(removed) || removed.length>100 || new Set(removed).size!==removed.length ||
    removed.some(id=>!index.has(id) || payload.stages.some(s=>s?.id===id))) fail(400,'移除的阶段编号重复、冲突或不属于当前项目');
  if (removed.length && actor.role!=='owner') fail(403,'仅负责人可移除已保存的阶段');
  if (index.size-removed.length+payload.stages.filter(s=>!s?.id).length>100) fail(400,'合并已有阶段后超过 100 个');
  const input=payload.project;
  if (input) {
    const name=text(input.name,'项目名称',200),client=text(input.client,'客户名称',200),note=text(input.note || '','项目说明',4000);
    const {startDate,planEnd}=input;
    if (!name || !client) fail(400,'请填写项目名称和客户名称');
    if (startDate!== (project.startDate||'') || planEnd!== (project.planEnd||'')) {
      if (!validDate(startDate) || !validDate(planEnd) || startDate>planEnd) fail(400,'项目起止日期无效');
    }
    if (name!==project.name || client!==project.client || note!==(project.note||'') || startDate!==(project.startDate||'') || planEnd!==(project.planEnd||'')) {
      db.prepare(`UPDATE workspace_projects SET name=?,client=?,start_date=?,plan_end=?,note=?,revision=revision+1,
        updated_at=? WHERE id=?`).run(name,client,startDate,planEnd,note,new Date().toISOString(),project.id);
      project=helpers.projectOf(db,project.id);
    }
  }
  const stamp=new Date().toISOString();
  for (const id of removed) {
    db.prepare('INSERT INTO workspace_plan_removals VALUES(?,?,?,?,?,?,?,?)')
      .run(id,project.id,JSON.stringify(index.get(id)),actor.name,actor.subject || null,actor.developerSubject || actor.subject || null,
        actor.developerName || actor.name,stamp);
    names.delete(index.get(id).name);
  }
  for (const row of payload.stages) {
    if (!row || row.id && (!index.has(row.id) || seen.has(row.id))) fail(400,'阶段编号重复或不属于当前项目');
    if (!row.id && names.has(row.name?.trim())) fail(400,'新增阶段与已有阶段重名，请核对编号');
    if (row.id) seen.add(row.id); else names.add(row.name?.trim());
    storeStage(db,project,row,index.get(row.id),helpers.onProgress);
  }
  return plan(db,project);
}
function updateSingleStage(db,id,payload,helpers) {
  helpers.checkVersion(db,payload);
  const parent=db.prepare('SELECT 关联项目记录ID AS id FROM 工作台阶段 WHERE 阶段记录ID=?').get(id);
  if (!parent) fail(404,'找不到这个阶段');
  const project=helpers.projectOf(db,parent.id), before=readStages(db,parent.id).find(s=>s.id===id);
  if (payload.revision!==before.revision) fail(409,'阶段已修改，请刷新');
  helpers.rememberProject(db,parent.id,payload.version);
  storeStage(db,project,{status:payload.status,planDate:payload.dueOn,actualDate:payload.actualDate,launchDate:payload.launchDate},before,helpers.onProgress);
  const stage=presentStage(readStages(db,parent.id).find(s=>s.id===id));
  return {status:200,data:{milestone:{...stage,projectId:parent.id,dueOn:stage.planDate}}};
}
function workload(db,project) {
  const state=db.prepare('SELECT * FROM workspace_workloads WHERE project_id=?').get(project.id);
  const items=JSON.parse(state?.items || '[]');
  const files=db.prepare('SELECT file_id AS id,name,mime,length(content) AS size FROM workspace_workload_files WHERE project_id=? ORDER BY rowid').all(project.id);
  const history=db.prepare('SELECT entry FROM workspace_workload_history WHERE project_id=? ORDER BY id DESC').all(project.id).map(r=>JSON.parse(r.entry));
  const knownTotal=items.reduce((v,r)=>v+(r.days==null?0:Math.round(r.days*10000)),0)/10000;
  return {project,items,files,history,baseline:JSON.parse(state?.baseline || 'null'),revision:state?.revision || 0,knownTotal,
    total:items.length && items.every(r=>r.days!==null)?knownTotal:null};
}
function planningRequest(db,{projectId,section,action='',fileId='',method,payload={},actor},helpers) {
  const project=helpers.projectOf(db,projectId);
  if (action==='files' && section==='workload' && method==='GET') {
    const file=db.prepare('SELECT name,mime,content FROM workspace_workload_files WHERE project_id=? AND file_id=?').get(projectId,fileId);
    if (!file) fail(404,'未找到该项目的附件');
    return {file:{name:file.name,mime:file.mime,buffer:Buffer.from(file.content)}};
  }
  if (!['plan','workload'].includes(section)) fail(404,'未知项目栏目');
  if (method==='GET' && !action) return section==='plan'?plan(db,project):workload(db,project);
  if (!(method==='PUT' && !action || section==='workload' && action==='reconcile' && method==='POST')) fail(405,'操作方式不正确');
  helpers.checkVersion(db,payload);
  helpers.rememberProject(db,projectId,payload.version);
  if (section==='plan') return savePlan(db,project,payload,helpers,actor);
  const current=workload(db,project);
  if (current.revision!==payload.revision) fail(409,'清单已变化，请重新打开');
  const at=new Date().toISOString(),by=actor.name,reason=text(payload.reason||'','变更原因');
  let items=current.items,baseline=current.baseline;
  const entry={at,by,reason,kind:action==='reconcile'?'reconcile':'save'};
  if (action==='reconcile') {
    if (!['owner','pm'].includes(actor.role)) fail(403,'仅项目经理或负责人能核定人天');
    const manual=Object.hasOwn(payload,'estimatedDays');
    const days=manual?payload.estimatedDays:current.total;
    if(!reason)fail(400,'请填写评估依据或调整原因');
    if(!manual && days==null)fail(400,'请补全清单每项人天');
    if(typeof days!=='number' || !Number.isFinite(days) || days<0 || !Number.isSafeInteger(Math.round(days*10000)) ||
      Math.abs(Math.round(days*10000)/10000-days)>1e-9)fail(400,'预计人天须为非负数，最多四位小数');
    if (payload.projectRevision!==project.revision) fail(409,'项目已修改，请刷新后核对');
    Object.assign(entry,{from:project.estimatedDays ?? null,to:days,source:manual?'manual':'workload'});
    db.prepare('INSERT INTO workspace_estimates VALUES(?,?) ON CONFLICT(project_id) DO UPDATE SET days=excluded.days').run(projectId,days);
    db.prepare('UPDATE workspace_projects SET revision=revision+1,updated_at=? WHERE id=?').run(at,projectId);
  } else {
    // Blank Excel cells are decoded as null. New rows have no persistent id yet.
    items=normalizeItems(Array.isArray(payload.items)?payload.items.map(row=>row && row.id===null?{...row,id:undefined}:row):payload.items);
    if (current.revision>0 && !reason) fail(400,'修改清单或补充附件时请填写原因');
    if (payload.file) {
      const file=decodeAttachment(payload.file);
      db.prepare('INSERT INTO workspace_workload_files VALUES(?,?,?,?,?) ON CONFLICT(project_id,file_id) DO NOTHING')
        .run(projectId,file.id,file.name,file.mime,file.buffer);
    }
    if (!items.length && !payload.file && !current.revision) fail(400,'请填写至少一项清单或上传原件');
    if (items.length && !baseline) baseline={items,at,by,estimate:project.estimatedDays ?? null};
  }
  entry.items=items;
  entry.files=db.prepare('SELECT file_id AS id,name FROM workspace_workload_files WHERE project_id=? ORDER BY rowid').all(projectId);
  db.prepare('INSERT INTO workspace_workload_history(project_id,entry) VALUES(?,?)').run(projectId,JSON.stringify(entry));
  db.prepare(`INSERT INTO workspace_workloads VALUES(?,?,?,1) ON CONFLICT(project_id) DO UPDATE SET items=excluded.items,
    baseline=excluded.baseline,revision=revision+1`).run(projectId,JSON.stringify(items),baseline?JSON.stringify(baseline):null);
  return workload(db,helpers.projectOf(db,projectId));
}
module.exports={planningRequest,updateSingleStage,stageDetails};
