'use strict';
const {randomUUID}=require('node:crypto');
const types=['需求','开发','交付实施','客户沟通','项目管理','其他'];
const fields='id,project_id AS projectId,member_id AS memberId,member_name AS memberName,contribution_role AS contributionRole,'+
  'work_date AS date,hours,work_type AS workType,content,recorder_name AS recorderName,created_at AS createdAt';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const splitNames=value=>String(value || '').split(/[、，,；;\n]/).map(s=>s.trim()).filter(Boolean);
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const inactive=new Set(['停用','禁用','已停用','离职','已离职','inactive','disabled']);
const choices=(v)=>typeof v==='string'?v:(v?.name || v?.text || v?.value || '');
const deliveryRole=role=>['项目经理','PM','开发'].includes(role);
function assertKeys(body,allowed) {
  if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!allowed.includes(k))) fail(400,'工时请求字段无效');
}
function catalog(db) {
  const members=db.prepare('SELECT m.record_id AS id,m.name,m.roles,m.record_json FROM members m JOIN current_import i ON i.version=m.version ORDER BY m.position').all();
  const byId=new Map(), byName=new Map();
  const disabled=new Set(db.prepare("SELECT entity_id FROM workspace_member_status WHERE kind='person' AND active=0").all().map(r=>r.entity_id));
  for (const record of members) {
    const f=JSON.parse(record.record_json).fields;
    const roles=record.roles || '';
    const role=/项目经理|\bPM\b/i.test(roles)?'项目经理':roles.includes('开发')?'开发':roles.includes('销售')?'销售':'';
    const member={id:record.id,name:record.name,role,active:!disabled.has(record.id) && !inactive.has(String(choices(f['状态'])).toLowerCase())};
    byId.set(member.id,member);
    byName.set(member.name,member);
    for (const key of ['userId','unionId','钉钉UserID','钉钉UnionID']) if (typeof f[key]==='string' && f[key]) byId.set(f[key],member);
  }
  const assignments=new Map();
  const rows=db.prepare('SELECT project_id AS projectId,member_id AS memberId,role FROM project_members pm JOIN current_import i ON pm.version=i.version ORDER BY pm.position').all();
  for (const row of rows) {
    if (!assignments.has(row.projectId)) assignments.set(row.projectId,new Map());
    const roles=assignments.get(row.projectId);
    if (!roles.has(row.memberId) || row.role==='项目经理' || (roles.get(row.memberId)==='销售' && row.role==='开发')) roles.set(row.memberId,row.role);
  }
  const knownRoles=new Map();
  for(const roles of assignments.values()) for(const [id,role] of roles) {
    if(!['项目经理','开发','销售'].includes(role)) continue;
    if(!knownRoles.has(id) || role==='项目经理' || (role==='开发' && knownRoles.get(id)==='销售'))knownRoles.set(id,role);
  }
  const people=members.map(({id})=>byId.get(id)).filter(member=>member.active).map(({id,name,role})=>({id,name,role:role || knownRoles.get(id) || '其他'}));
  return {byId,byName,assignments,people};
}
function eligible(project,cat) {
  const people=new Map();
  function add(person,role) {
    if (person && person.active!==false && !people.has(person.id)) people.set(person.id,{id:person.id,name:person.name,role});
  }
  for (const name of splitNames(project.owner)) add(cat.byName.get(name) || {id:'name:'+name,name},'项目经理');
  const assigned=cat.assignments.get(project.id) || new Map();
  const developerIds=Array.isArray(project.developerIds)?project.developerIds:[...assigned].filter(([,role])=>role==='开发').map(([id])=>id);
  for (const id of developerIds) add(cat.byId.get(id),'开发');
  return [...people.values()];
}
function contributors(project,cat) {
  const people=new Map(cat.people.map(person=>[person.id,person]));
  const sales=Array.isArray(project.salesIds)?project.salesIds:[...(cat.assignments.get(project.id) || [])]
    .filter(([,role])=>role==='销售').map(([id])=>id);
  for(const id of sales) if(people.has(id)) people.set(id,{...people.get(id),role:'销售'});
  for(const person of eligible(project,cat))people.set(person.id,person);
  return [...people.values()];
}
function loadImported(db,cat,scope=null,all=false) {
  const select='SELECT t.record_id AS id,t.project_id AS projectId,t.record_json FROM '+(all?'timesheets':'workspace_active_imported_hours')+' t JOIN current_import i ON i.version=t.version';
  const records=scope===null ? db.prepare(select).all() : db.prepare(select+' WHERE t.project_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...scope]));
  return records.map(row=>{
    const f=JSON.parse(row.record_json).fields;
    const field=f['填报人'], raw=Array.isArray(field)?field[0]:field;
    const member=cat.byId.get(raw?.unionId) || cat.byId.get(raw?.userId) || cat.byId.get(raw?.id || raw) || cat.byName.get(raw?.name || raw);
    const memberName=member?.name || raw?.name || (typeof raw==='string'?raw:'');
    const memberId=member?.id || raw?.unionId || raw?.userId || (memberName?'name:'+memberName:'');
    const role=choices(f['投入角色']) || cat.assignments.get(row.projectId)?.get(memberId) || '';
    let date=f['日期'];
    if (!validDate(date) && date!=null && date!=='') {
      const time=typeof date==='number' || /^\d{13}$/.test(date)?Number(date):Date.parse(date);
      date=Number.isFinite(time)?new Date(time+8*3600000).toISOString().slice(0,10):'';
    }
    return {id:'source:'+row.id,projectId:row.projectId,memberId,memberName,contributionRole:role,date:date || '',
      hours:Number(f['工时数']),workType:choices(f['工作类型']),content:f['工作内容'] || '',recorderName:f['录入人姓名'] || '',createdAt:null};
  });
}
function currentVersion(db) {return db.prepare('SELECT version FROM current_import WHERE singleton=1').get()?.version || '';}
function applyWorkhourTotals(db,projects) {
  if (!projects.length) return;
  const added=new Map(db.prepare("SELECT project_id,sum(hours) AS hours FROM workspace_active_workhours WHERE contribution_role IN ('项目经理','开发') GROUP BY project_id").all().map(r=>[r.project_id,r.hours]));
  const base=new Map(db.prepare('SELECT record_id,actual_days FROM projects p JOIN current_import i ON p.version=i.version').all().map(r=>[r.record_id,r.actual_days]));
  const needed=new Set(projects.filter(p=>base.get(p.id)==null).map(p=>p.id)),historical=new Map();
  const removed=db.prepare("SELECT project_id,snapshot FROM workspace_deleted_records WHERE kind='workhours' AND source_scope<>''").all();
  const changed=new Set(removed.map(r=>r.project_id)),original=new Map();
  const excluded=new Map();
  if(changed.size) {
    for(const r of loadImported(db,catalog(db),changed,true)){
      if(deliveryRole(r.contributionRole) && Number.isFinite(r.hours) && r.hours>0) original.set(r.projectId,(original.get(r.projectId)||0)+r.hours);
    }
    for(const row of removed) {
      const r=JSON.parse(row.snapshot);
      if(deliveryRole(r.contributionRole) && Number.isFinite(r.hours) && r.hours>0) excluded.set(r.projectId,(excluded.get(r.projectId)||0)+r.hours);
    }
  }
  if (needed.size) for (const row of loadImported(db,catalog(db),needed)) {
    if (deliveryRole(row.contributionRole) && Number.isFinite(row.hours) && row.hours>0) historical.set(row.projectId,(historical.get(row.projectId) || 0)+row.hours);
  }
  for (const project of projects) {
    project.historicalDays=base.get(project.id) ?? (historical.has(project.id)?historical.get(project.id)/8:null);
    if(base.get(project.id)!=null && excluded.has(project.id)) {
      project.reportedHistoricalDays=project.historicalDays;
      if(Math.abs(project.historicalDays*8-(original.get(project.id) || 0))<1e-8) project.historicalDays-=excluded.get(project.id)/8;
      else {project.workhoursNeedReview=true;project.historicalDays=null;}
    }
    project.loggedHours=added.get(project.id) || 0;
    project.actualDays=project.workhoursNeedReview || project.historicalDays==null && !project.loggedHours?null:(project.historicalDays || 0)+project.loggedHours/8;
  }
}
function getRows(db,projects,cat) {
  const scope=new Set(projects.map(p=>p.id));
  const ids=JSON.stringify([...scope]);
  const saved=db.prepare('SELECT '+fields+' FROM workspace_active_workhours WHERE project_id IN (SELECT value FROM json_each(?))').all(ids);
  const notes=new Map(db.prepare('SELECT row_id,content,revision FROM workspace_workhour_notes WHERE project_id IN (SELECT value FROM json_each(?))').all(ids).map(r=>[r.row_id,r]));
  const labels=new Map(projects.map(p=>[p.id,p.name]));
  return [...saved,...loadImported(db,cat,scope)].map(row=>{
    const note=notes.get(row.id);
    if (row.memberId.startsWith('name:')) row.memberId=cat.byName.get(row.memberName)?.id || row.memberId;
    return {...row,projectName:labels.get(row.projectId),content:note?.content ?? row.content,revision:note?.revision || 0};
  }).sort((a,b)=>b.date.localeCompare(a.date) || (b.createdAt||'').localeCompare(a.createdAt||'') || a.id.localeCompare(b.id));
}
function readWorkhours(db,actor,projects,query=new URLSearchParams()) {
  for (const key of query.keys()) if (!['project','member','from','to','kind','requestId'].includes(key) || query.getAll(key).length>1) fail(400,'工时筛选字段无效');
  const from=query.get('from'),to=query.get('to'),pid=query.get('project'),mid=query.get('member'),kind=query.get('kind');
  if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from>to)) fail(400,'请选择有效且顺序正确的工作日期');
  if (kind && !types.includes(kind)) fail(400,'工作类型无效');
  if (pid && !projects.some(p=>p.id===pid)) fail(403,'仅可查看授权项目的工时');
  const cat=catalog(db);
  const projectChoices=projects.map(p=>({id:p.id,name:p.name,actualDays:p.actualDays ?? null,estimatedDays:p.estimatedDays ?? null,
    closed:Boolean(p.closed || p.closeType || p.closedType || p.closedAt),people:eligible(p,cat),contributors:contributors(p,cat)}));
  const receipt=query.get('requestId');
  if (receipt && !/^[A-Za-z0-9_.-]{6,128}$/.test(receipt)) fail(400,'工时请求标识无效');
  const found=receipt && new Set(db.prepare('SELECT id FROM workspace_workhours WHERE recorder_subject=? AND request_id=?').all(actor.subject,receipt).map(r=>r.id));
  const rows=getRows(db,pid?projects.filter(p=>p.id===pid):projects,cat).filter(r=>
    (!receipt || found.has(r.id)) && (!mid || mid===r.memberId) && (!from || r.date>=from) && (!to || r.date<=to) && (!kind || r.workType===kind));
  return {projects:projectChoices,rows,types,version:currentVersion(db)};
}
function getProject(projects,id) {
  const p=projects.find(item=>item.id===id);
  if (!p) fail(403,'仅可维护授权项目的工时');
  if (p.closed || p.closeType || p.closedType || p.closedAt) fail(403,'已关闭项目的工时只读');
  return p;
}
function checkVersion(db,value) {
  if (typeof value!=='string' || value!==currentVersion(db)) fail(409,'台账版本已变更，请刷新后重新核对');
}
function workContent(text) {
  if (typeof text!=='string' || !text.trim() || text.trim().length>4000) fail(400,'请填写 1 至 4000 字的工作内容');
  return text.trim();
}
function saveWorkhours(db,actor,projects,body) {
  assertKeys(body,['version','requestId','projectId','memberId','memberIds','date','hours','workType','content']);
  const p=getProject(projects,body.projectId);
  const batch=Object.hasOwn(body,'memberIds'),ids=batch?body.memberIds:[body.memberId];
  if (batch && Object.hasOwn(body,'memberId') || !Array.isArray(ids) || !ids.length || ids.length>200 ||
      ids.some(id=>typeof id!=='string' || !id) || new Set(ids).size!==ids.length) fail(400,'请选择 1 至 200 位不同的实际投入人员');
  if (typeof body.requestId!=='string' || !/^[a-zA-Z0-9_.-]{6,128}$/.test(body.requestId)) fail(400,'工时请求标识无效');
  if (!validDate(body.date)) fail(400,'请选择有效的工作日期');
  if (!Number.isFinite(body.hours) || body.hours<=0 || body.hours>24) fail(400,'每条工时须大于 0 且不超过 24 小时');
  if (!types.includes(body.workType)) fail(400,'请选择有效的工作类型');
  const content=workContent(body.content);
  const read=db.prepare('SELECT '+fields+' FROM workspace_workhours WHERE recorder_subject=? AND request_id=? ORDER BY member_id');
  const result=(status,rows)=>({status,data:batch?{workhours:rows}:{workhour:rows[0]}});
  const existing=read.all(actor.subject,body.requestId);
  if (existing.length) {
    if(existing.some(row=>db.prepare("SELECT 1 FROM workspace_deleted_records WHERE kind='workhours' AND record_id=?").get(row.id))) fail(409,'该请求登记的工时已由负责人删除');
    if (existing.length!==ids.length || existing.some(row=>row.projectId!==p.id || !ids.includes(row.memberId) ||
      ['date','hours','workType'].some(k=>row[k]!==body[k]) || row.content!==content)) fail(409,'相同工时请求已用于其他内容');
    return result(200,existing);
  }
  checkVersion(db,body.version);
  const cat=catalog(db);
  const available=new Map(contributors(p,cat).map(person=>[person.id,person]));
  const people=ids.map(id=>available.get(id));
  if (people.some(person=>!person)) fail(400,'请选择在职的成员');
  const total=db.prepare('SELECT coalesce(sum(hours),0) AS hours FROM workspace_active_workhours WHERE work_date=? AND member_id IN (?,?)');
  const imported=loadImported(db,cat).filter(row=>row.date===body.date && row.hours>0);
  for(const person of people) {
    const local=total.get(body.date,person.id,'name:'+person.name).hours;
    const historical=imported.filter(row=>row.memberId===person.id).reduce((hours,row)=>hours+row.hours,0);
    if(local+historical+body.hours>24+1e-9)fail(400,person.name+'同日跨项目累计工时不能超过 24 小时');
  }
  db.prepare('INSERT INTO workspace_projects(id,source_version) SELECT record_id,version FROM projects WHERE record_id=? AND version=? ON CONFLICT(id) DO NOTHING').run(p.id,body.version);
  const insert=db.prepare('INSERT INTO workspace_workhours(id,project_id,member_id,member_name,contribution_role,work_date,hours,work_type,content,'+
    'recorder_subject,recorder_name,operator_subject,operator_name,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const person of people) insert.run('hours-'+randomUUID(),p.id,person.id,person.name,person.role,body.date,body.hours,body.workType,content,
    actor.subject,actor.name,actor.developerSubject || actor.subject,actor.developerName || actor.name,body.requestId);
  return result(201,read.all(actor.subject,body.requestId));
}
function noteWorkhours(db,actor,projects,id,body) {
  assertKeys(body,['version','revision','content','projectId']);
  const p=getProject(projects,body.projectId);
  checkVersion(db,body.version);
  const row=getRows(db,[p],catalog(db)).find(r=>r.id===id);
  if (!row) fail(404,'找不到此项目的工时记录');
  const content=workContent(body.content);
  if (!Number.isInteger(body.revision) || body.revision!==row.revision) fail(409,'工作说明已被更新，请刷新后重新核对');
  const rev=row.revision+1;
  db.prepare('INSERT INTO workspace_workhour_notes VALUES(?,?,?,?,?,?,?) ON CONFLICT(row_id) DO UPDATE SET content=excluded.content,'+
    'revision=excluded.revision,editor_subject=excluded.editor_subject,operator_subject=excluded.operator_subject,updated_at=excluded.updated_at').run(
      id,p.id,content,rev,actor.subject,actor.developerSubject || actor.subject,new Date().toISOString());
  return {status:200,data:{workhour:{...row,content,revision:rev}}};
}
const DailyWorkload=require('../app/public/daily-workload.js');
const WorkloadCharts=require('../app/public/workload-charts.js');
const dayMillis=86400000;
const offset=(date,count)=>new Date(Date.parse(date)+count*dayMillis).toISOString().slice(0,10);
function readWorkhourAnalysis(db,actor,projects,query=new URLSearchParams()) {
  for (const key of query.keys()) if (!['date','manager','scope','from','to','weekFrom','weekTo','project','scopeProject'].includes(key) ||
    (key!=='scopeProject' && query.getAll(key).length>1)) fail(400,'投入分析筛选参数无效');
  const date=query.get('date') || new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  if (!validDate(date)) fail(400,'请选择有效的分析日期');
  const from=query.get('from') || offset(date,-13),to=query.get('to') || date;
  const weekFrom=query.get('weekFrom') || offset(date,-27),weekTo=query.get('weekTo') || date;
  if (![from,to,weekFrom,weekTo].every(validDate) || from>to || weekFrom>weekTo) fail(400,'投入区间须为顺序正确的有效日期');
  if ((Date.parse(to)-Date.parse(from))/dayMillis>=62) fail(400,'日热力图最多选择 62 天');
  const scope=query.get('scope') || 'personal';
  if (!['personal','team'].includes(scope)) fail(400,'请选择本人或团队投入');
  const id=query.get('project');
  if (id && !projects.some(p=>p.id===id)) fail(403,'仅可查看授权项目的投入');
  const scopeIds=query.has('scopeProject')?new Set(query.getAll('scopeProject').filter(Boolean)):null;
  if (scopeIds && [...scopeIds].some(id=>!projects.some(p=>p.id===id))) fail(403,'仅可查看授权项目的投入');
  const input=readWorkhours(db,actor,projects.filter(p=>(!id || p.id===id) && (!scopeIds || scopeIds.has(p.id))));
  const active=input.projects.filter(p=>!p.closed),byProject=new Map(active.map(p=>[p.id,p]));
  const timesheets=input.rows.filter(r=>byProject.has(r.projectId) && deliveryRole(r.contributionRole) && r.hours>0 && Number.isFinite(r.hours));
  const managers=new Map(),people=new Map();
  for (const p of active) for (const m of p.people) {
    if (m.role==='项目经理') managers.set(m.id,m);
    if (!people.has(m.id) || m.role==='项目经理') people.set(m.id,m);
  }
  for (const r of timesheets) {
    const m={id:r.memberId,name:r.memberName || r.memberId,role:r.contributionRole};
    if (!people.has(m.id)) people.set(m.id,m);
    if (['项目经理','PM'].includes(m.role) && !managers.has(m.id)) managers.set(m.id,m);
  }
  const managerId=query.get('manager') || 'all';
  if (managerId!=='all' && !managers.has(managerId)) fail(400,'所选经理不在当前项目范围内');
  const selected=[...managers.values()].filter(m=>managerId==='all' || m.id===managerId);
  const members=[...people.values()];
  const owners=new Map(active.map(p=>[p.id,p.people.filter(m=>m.role==='项目经理').map(m=>m.id)]));
  function asProject(p,id) {
    const ids=owners.get(p.id);
    return {id:p.id,name:p.name,pmId:ids.includes(id)?id:ids[0],developerIds:p.people.filter(m=>m.role==='开发').map(m=>m.id)};
  }
  const days=[];
  for (let t=Date.parse(from);t<=Date.parse(to);t+=dayMillis) days.push(new Date(t).toISOString().slice(0,10));
  const heat=new Map(selected.map(m=>[m.id,new Map()]));
  for (const row of timesheets) {
    if (row.date<from || row.date>to) continue;
    const managerIds=scope==='personal'?[row.memberId]:owners.get(row.projectId);
    for (const id of managerIds) {
      const cells=heat.get(id);
      if (!cells) continue;
      let cell=cells.get(row.date);
      if (!cell) {
        cell={hours:0,projects:new Map(),people:new Set()};
        cells.set(row.date,cell);
      }
      cell.hours+=row.hours;
      cell.people.add(row.memberId);
      cell.projects.set(row.projectId,(cell.projects.get(row.projectId) || 0)+row.hours);
    }
  }
  const daily=selected.map(m=>{
    const result=DailyWorkload.summarize({projects:active.map(p=>asProject(p,m.id)),members,timesheets,date,managerId:m.id});
    const row=result.rows[0];
    return {id:m.id,name:m.name,personal:row?.entries || [],team:row?.team.entries || []};
  });
  // The legacy weekly matrix accepts one owner per project. Add co-managers to
  // assigned IDs so a week with no entries also displays each assigned person.
  const weekProjects=active.filter(p=>managerId==='all' || owners.get(p.id).includes(managerId)).map(p=>{
    const project=asProject(p,managerId);
    project.developerIds.push(...owners.get(p.id).filter(id=>id!==project.pmId));
    return project;
  });
  const weekly=WorkloadCharts.weeklyModel({members,projects:weekProjects,timesheets:timesheets.filter(row=>row.date>=weekFrom && row.date<=weekTo),from:weekFrom,to:weekTo});
  const chart={scope,dates:days,rows:selected.map(m=>{
    const cells=days.map(date=>{
      const value=heat.get(m.id).get(date),hours=value?.hours || 0;
      const projects=value?[...value.projects].map(([id,hours])=>({id,name:byProject.get(id).name,hours})):[];
      return {date,hours,days:hours/8,hasEntries:Boolean(value),projects,projectCount:projects.length,personCount:value?.people.size || 0};
    });
    const hours=cells.reduce((sum,cell)=>sum+cell.hours,0);
    return {id:m.id,name:m.name,cells,hours,hasEntries:hours>0};
  })};
  return {date,from,to,scope,managerId,managers:[...managers.values()],weekly,daily,days,
    chart,heat:chart.rows.map(row=>({id:row.id,name:row.name,hours:row.cells.map(cell=>cell.hasEntries?cell.hours:null)}))};
}
module.exports={readWorkhours,saveWorkhours,noteWorkhours,applyWorkhourTotals,readWorkhourAnalysis};
