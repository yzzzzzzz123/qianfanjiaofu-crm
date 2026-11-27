'use strict';
const {getRows}=require('./workspace-admin.cjs');

const fail = (status,message) => Object.assign(new Error(message),{status});
const day = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
const weightsKeys = ['progress','cost','risk','customer','business'];
function managementLog(db,actor,action,id,details) {
  db.prepare('INSERT INTO workspace_management_log(project_id,action,operator,effective_member,details) VALUES (?,?,?,?,?)')
    .run(id,action,actor.developerName || actor.name || '本机操作员',actor.name || '本机操作员',JSON.stringify(details));
}
function readWeights(db) {
  const row=db.prepare('SELECT weights,revision FROM workspace_settings WHERE id=1').get();
  return {weights:JSON.parse(row.weights),revision:row.revision};
}
function updateWeights(db,actor,body) {
  if (actor.role!=='owner') throw fail(403,'仅管理员可设置评分权重');
  const w=body.weights;
  if (!w || typeof w!=='object' || Object.keys(w).length!==5 ||
      weightsKeys.some(k=>!Number.isInteger(w[k]) || w[k]<0 || w[k]>100) ||
      weightsKeys.reduce((sum,k)=>sum+w[k],0)!==100) throw fail(400,'五项权重须为非负整数，且合计为 100');
  if (!Number.isSafeInteger(body.revision) || !db.prepare('UPDATE workspace_settings SET weights=?,revision=revision+1 WHERE id=1 AND revision=?')
    .run(JSON.stringify(w),body.revision).changes) throw fail(409,'设置已更新，请重新读取后修改');
  managementLog(db,actor,'调整评分权重',null,w);
  return readWeights(db);
}
function addProjectDetails(db,projects) {
  const projectsById=new Map(projects.map(p=>[p.id,p]));
  const rows=db.prepare(`SELECT id,details FROM workspace_projects WHERE details<>'{}'`).all();
  for (const p of projects) {
    p.developerIds=[]; p.salesIds=[];
  }
  for(const row of db.prepare(`SELECT record_id AS id,coalesce(
    json_extract(record_json,'$.fields.优先级.name'),json_extract(record_json,'$.fields.优先级[0].name'),
    json_extract(record_json,'$.fields.优先级[0]'),json_extract(record_json,'$.fields.优先级')) AS value
    FROM projects JOIN current_import USING(version) WHERE json_type(record_json,'$.fields.优先级') IS NOT NULL`).all()) {
    const project=projectsById.get(row.id);
    if(project && typeof row.value==='string' && !/^[{\[]/.test(row.value))project.priority=row.value;
  }
  for (const row of db.prepare(`SELECT project_id,member_id,role FROM project_members JOIN current_import USING(version)
      WHERE role IN('销售','开发') ORDER BY position`).all()) {
    const p=projectsById.get(row.project_id);
    if (p) p[row.role==='销售'?'salesIds':'developerIds'].push(row.member_id);
  }
  for (const row of rows) {
    const p=projectsById.get(row.id);
    if (p) Object.assign(p,JSON.parse(row.details));
  }
  for (const row of db.prepare('SELECT project_id,days FROM workspace_estimates').all()) {
    const p=projectsById.get(row.project_id);
    if (p) p.estimatedDays=row.days;
  }
  for (const row of db.prepare('SELECT project_id,type,reason,closed_on AS date FROM workspace_project_closures').all()) {
    const p=projectsById.get(row.project_id);
    if (p) p.closed={type:row.type,reason:row.reason,date:row.date};
  }
  for (const p of projects) {
    if (p.contract==null && p.productAmount!=null && p.serviceAmount!=null) p.contract=Math.round((p.productAmount+p.serviceAmount)*100)/100;
  }
}
function updateProjectDetails(db,project,details) {
    if (!details || typeof details!=='object' || Array.isArray(details)) throw fail(400,'项目资料字段有误');
    const keys=['developerIds','salesIds','actualEnd','priority','contract','contractStatus','productAmount','serviceAmount'];
    if (!Object.keys(details).length || Object.keys(details).some(k=>!keys.includes(k))) throw fail(400,'项目资料字段有误');
    for (const key of ['contract','productAmount','serviceAmount']) {
      const v=details[key];
      if (key in details && v!==null && (typeof v!=='number' || !Number.isFinite(v) || v<0 ||
          !Number.isSafeInteger(Math.round(v*100)) || Math.abs(Math.round(v*100)/100-v)>1e-8)) throw fail(400,'金额与人天限非负数且最多两位小数');
    }
    if (details.actualEnd && (!day(details.actualEnd) || details.actualEnd>today() || project.startDate && details.actualEnd<project.startDate)) throw fail(400,'实际完成日期须介于开始日和今天之间');
    if ('actualEnd' in details && typeof details.actualEnd!=='string') throw fail(400,'实际完成日期无效');
    if ('contractStatus' in details && !['','已签','未补签','待核实','待签'].includes(details.contractStatus)) throw fail(400,'合同手续状态无效');
    if ('priority' in details && !['','高','中','低'].includes(details.priority)) throw fail(400,'项目优先级无效');
    const members=new Set(db.prepare('SELECT record_id FROM members JOIN current_import USING(version)').all().map(m=>m.record_id));
    const inactive=new Set(getRows(db).filter(r=>r.kind==='person' && r.active===0).map(r=>r.id));
    for (const key of ['developerIds','salesIds']) {
      if (key in details && (!Array.isArray(details[key]) || details[key].length!==new Set(details[key]).size ||
          details[key].some(id=>!members.has(id) || (inactive.has(id) && !(project[key]||[]).includes(id))))) throw fail(400,'新增关联须选择已启用的台账成员');
    }
    const previous=JSON.parse(db.prepare('SELECT details FROM workspace_projects WHERE id=?').get(project.id).details);
    db.prepare('UPDATE workspace_projects SET details=? WHERE id=?').run(JSON.stringify({...previous,...details}),project.id);
}
function setProjectManagement(db,actor,project,action,body) {
  if (body.revision!==project.revision) throw fail(409,'项目已被修改，请读取最新记录后再保存');
  let details;
  if (action==='details') {
    if (project.closed) throw fail(409,'项目已关闭，重新打开后可维护');
    details=body.changes;
    updateProjectDetails(db,project,details);
  } else {
    if (actor.role!=='owner') throw fail(403,'仅管理员可关闭或重新打开项目');
    if (action==='close') {
      if (project.closed) throw fail(409,'项目已经关闭');
      if (!day(body.date) || body.date>today() || !['终止','取消','重复建项','其他'].includes(body.type) ||
          typeof body.reason!=='string' || !body.reason.trim() || body.reason.length>2000) throw fail(400,'请填写关闭类型、原因和有效日期');
      details={type:body.type,reason:body.reason.trim(),date:body.date};
      db.prepare('INSERT INTO workspace_project_closures VALUES(?,?,?,?)').run(project.id,details.type,details.reason,details.date);
    } else {
      if (!project.closed) throw fail(409,'该项目当前处于开放状态');
      details=project.closed;
      db.prepare('DELETE FROM workspace_project_closures WHERE project_id=?').run(project.id);
    }
  }
  db.prepare("UPDATE workspace_projects SET revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(project.id);
  managementLog(db,actor,action,project.id,details);
  return {projectId:project.id};
}
module.exports={addProjectDetails,readWeights,updateWeights,setProjectManagement,updateProjectDetails,managementLog};
