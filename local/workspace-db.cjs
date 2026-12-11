'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const {addProjectDetails,readWeights,updateWeights,setProjectManagement,updateProjectDetails,managementLog} = require('./project-management.cjs');
const {planningRequest,updateSingleStage,stageDetails} = require('./workspace-planning.cjs');
const {applyWorkhourTotals,readWorkhours,readWorkhourAnalysis,saveWorkhours,noteWorkhours} = require('./workspace-workhours.cjs');
const {readMemberSettings,updateMemberStatus,eligibleOwnerNames,validateOwnerAssignment,inactivePeople} = require('./workspace-admin.cjs');
const { paymentSelect, attachPaymentTotals, savePayment } = require('./workspace-payments.cjs');
const customer = require('./workspace-customer.cjs');
const {serviceSelect,serviceOwners,saveService}=require('./workspace-services.cjs');
const {deleteRecord}=require('./workspace-deletions.cjs');
const {memberOf,verifyIdentity}=require('./workspace-minutes.cjs');
const {linkMinute}=require('./workspace-minute-links.cjs');

const projectColumns = {
  name: 'name', client: 'client', stage: 'stage', owner: 'owner',
  startDate: 'start_date', planEnd: 'plan_end', note: 'note'
};
const projectSelect = `SELECT w.项目ID AS id, w.项目名称 AS name, w.客户名称 AS client,
  w.项目阶段 AS stage, w.负责人 AS owner, w.开始日期 AS startDate, w.计划完成日期 AS planEnd, w.备注 AS note,
  coalesce(w."合同总额（元）",p."产品金额（元）"+p."开发服务包金额（元）") AS contract, w."已回款金额（元）" AS collected, w.原表行号 AS sourceRow,
  w.修订号 AS revision, w.维护时间 AS updatedAt, p.实际人天 AS actualDays, p.评估人天 AS estimatedDays
  ,p.合同状态 AS contractStatus,p."产品金额（元）" AS productAmount,p."开发服务包金额（元）" AS serviceAmount,
  coalesce(l.revision,0) AS workloadRevision
  FROM 工作台项目 w LEFT JOIN 当前项目 p ON p.项目记录ID=w.项目ID
  LEFT JOIN workspace_workloads l ON l.project_id=w.项目ID`;
const serviceTypes = {
  payments: {select:paymentSelect,idColumn:'id'},
  ops: {select:serviceSelect,idColumn:'id'},
  milestones: {
    table: 'workspace_milestones', result: 'milestone', idColumn: '阶段记录ID',
    columns: {status:'status', dueOn:'due_on'},
    select: `SELECT 阶段记录ID AS id, 关联项目记录ID AS projectId, 阶段名称 AS name, 阶段状态 AS status,
      计划开始日期 AS planStart, 计划完成日期 AS dueOn, 实际完成日期 AS actualDate,
      负责人ID AS ownerId, 交付物 AS deliverable,
      来源阶段原文 AS sourceText, 原表行号 AS sourceRow, 修订号 AS revision FROM 工作台阶段`
  }
};
const activitySelect = `SELECT id, project_id AS projectId, kind, body, created_at AS createdAt
  FROM workspace_activities`;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireInput(condition, message) {
  if (!condition) throw new HttpError(400, message);
}
function versionOf(db) {
  return db.prepare(`SELECT i.version, i.as_of AS asOf FROM current_import c
    JOIN import_versions i ON i.version=c.version WHERE c.singleton=1`).get() || { version: '', asOf: null };
}
function projectOf(db, id) {
  const row = db.prepare(projectSelect + ' WHERE 项目ID=?').get(id);
  if (!row) throw new HttpError(404, '找不到当前版本的项目，请刷新后重试');
  addProjectDetails(db,[row]);
  return row;
}
function readWorkspace(db) {
  const current = versionOf(db);
  const projects = db.prepare(projectSelect +
    ' ORDER BY (w.原表行号 IS NOT NULL), w.维护时间 DESC, w.原表行号, w.项目ID').all();
  addProjectDetails(db,projects);
  applyWorkhourTotals(db,projects);
  // Project tabs fetch these records separately. Include their revisions in the workspace snapshot.
  const workhourRevisions=new Map(db.prepare(`SELECT project_id,sum(changes) AS revision FROM (
    SELECT project_id,count(*) AS changes FROM workspace_workhours GROUP BY project_id
    UNION ALL SELECT project_id,sum(revision) FROM workspace_workhour_notes GROUP BY project_id
    UNION ALL SELECT project_id,count(*) FROM workspace_deleted_records WHERE kind='workhours' GROUP BY project_id
    ) GROUP BY project_id`).all().map(row=>[row.project_id,row.revision]));
  for (const project of projects) project.workhoursRevision=workhourRevisions.get(project.id) || 0;
  const ops = db.prepare(serviceSelect + ' ORDER BY sourceRow,id').all().map(serviceOwners);
  const removedPayments=db.prepare("SELECT snapshot FROM workspace_deleted_records WHERE kind='payments'").all().map(r=>JSON.parse(r.snapshot));
  const payments = attachPaymentTotals(projects,db.prepare(paymentSelect+' ORDER BY position,id').all(),undefined,removedPayments);
  const milestones = db.prepare(serviceTypes.milestones.select +
    ' ORDER BY (SELECT position FROM milestones WHERE version=? AND record_id=阶段记录ID)'
  ).all(current.version).map(stageDetails);
  const members = db.prepare('SELECT record_id AS id,name,roles AS role FROM members WHERE version=? ORDER BY position').all(current.version);
  const activities = db.prepare(activitySelect +
    " WHERE project_id IN (SELECT 项目ID FROM 工作台项目) AND id NOT IN (SELECT record_id FROM workspace_deleted_records WHERE kind='activities') ORDER BY created_at DESC, rowid DESC").all();
  return { ...current, projects, ops, payments, milestones, members, activities, ...customer.readCustomer(db) };
}

function checkVersion(db, payload) {
  requireInput(typeof payload.version === 'string', '请提供当前工作台版本');
  if (payload.version !== versionOf(db).version) {
    throw new HttpError(409, '导入数据已经更新，请刷新后重新核对');
  }
}
function assertKeys(payload, keys) {
  requireInput(Object.keys(payload).every(k => keys.includes(k)), '提交内容含无法识别的字段');
}
function stringValue(value, label, maxLength, required = false) {
  requireInput(typeof value === 'string', label + '格式不正确');
  const text = value.trim();
  requireInput(!required || text.length > 0, '请填写' + label);
  requireInput(text.length <= maxLength, label + '超过长度限制');
  requireInput(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text), label + '含无效字符');
  return text;
}
function validDate(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function projectFields(payload, creating) {
  const result = {};
  const labels = {name:'项目名称', client:'客户名称', stage:'项目阶段', owner:'负责人',
    startDate:'开始日期', planEnd:'计划完成日期', note:'备注'};
  for (const key of Object.keys(projectColumns)) {
    if (!(key in payload)) continue;
    const required = ['name','client','stage','owner'].includes(key);
    // Legacy imported projects can have missing fields. Editing unrelated information
    // preserves those gaps. A supplied empty optional text or date can clear a value.
    result[key] = stringValue(payload[key] ?? '', labels[key], key === 'note' ? 4000 : key === 'stage' ? 60 : 200, required);
  }
  for (const key of ['startDate','planEnd']) {
    if (key in result) requireInput(validDate(result[key]), labels[key] + '须为有效的年月日');
  }
  if (creating) {
    for (const key of ['name','client','owner','startDate','planEnd']) requireInput(result[key], '请填写' + labels[key]);
    result.stage ||= '立项';
    result.note ??= '';
  }
  return result;
}
function checkDateOrder(project) {
  requireInput(!project.startDate || !project.planEnd || project.startDate <= project.planEnd, '计划完成日期不能早于开始日期');
}
function requestHash(action, values) {
  const sorted = Object.keys(values).sort().map(key => [key, values[key]]);
  return createHash('sha256').update(JSON.stringify([action, sorted])).digest('hex');
}
function once(db, key, hash, callback) {
  requireInput(typeof key === 'string' && /^[a-zA-Z0-9_.-]{6,128}$/.test(key), '请求标识无效，请重新打开表单');
  const prior = db.prepare('SELECT payload_hash,result_json FROM workspace_requests WHERE id=?').get(key);
  if (prior) {
    if (prior.payload_hash !== hash) throw new HttpError(409, '此请求标识已用于其他内容，请核对后重新提交');
    const data=JSON.parse(prior.result_json),[type,row]=Object.entries(data)[0];
    const parentId=type==='project'?row.id:row.projectId;
    if ((parentId && db.prepare('SELECT 1 FROM workspace_excluded_project_ids WHERE id=?').get(parentId)) ||
        (type==='ops' && db.prepare('SELECT 1 FROM workspace_excluded_service_ids WHERE id=?').get(row.id))) {
      throw new HttpError(404,'该记录已移出交付工作台范围');
    }
    const kind=({activity:'activities',payment:'payments',ops:'ops',risks:'risks',comms:'comms',customerIssues:'customerIssues'})[type];
    if(kind && db.prepare("SELECT 1 FROM workspace_record_deletions WHERE kind=? AND record_id=? AND (source_scope='' OR source_scope=? OR (kind='customerIssues' AND revision>=?)) LIMIT 1")
      .get(kind,row.id,versionOf(db).version,row.revision || 0)) throw new HttpError(409,'该请求登记的记录已被删除，请刷新核对');
    return { status: 200, data };
  }
  const data = callback();
  db.prepare('INSERT INTO workspace_requests(id,payload_hash,result_json) VALUES(?,?,?)').run(key, hash, JSON.stringify(data));
  return { status: 201, data };
}
function rememberProject(db, id, version) {
  db.prepare(`INSERT INTO workspace_projects(id,source_version)
    SELECT record_id,version FROM projects WHERE version=? AND record_id=?
    ON CONFLICT(id) DO NOTHING`).run(version,id);
}
function createProject(db, payload) {
  assertKeys(payload, ['version','requestId','estimatedDays',...Object.keys(projectColumns)]);
  const fields = projectFields(payload, true);
  const initialDays=payload.estimatedDays;
  if (initialDays!=null) requireInput(typeof initialDays==='number' && initialDays>=0 && Number.isSafeInteger(Math.round(initialDays*100)) &&
    Math.abs(Math.round(initialDays*100)/100-initialDays)<1e-9,'预计人天须为非负数，最多两位小数');
  checkDateOrder(fields);
  return once(db,payload.requestId,requestHash('project',initialDays==null?fields:{...fields,estimatedDays:initialDays}),() => {
    checkVersion(db,payload);
    const id = 'local-project-' + randomUUID();
    db.prepare(`INSERT INTO workspace_projects(id,name,client,stage,owner,start_date,plan_end,note,revision,updated_at)
      VALUES(?,?,?,?,?,?,?,?,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(
      id, fields.name, fields.client, fields.stage, fields.owner, fields.startDate, fields.planEnd, fields.note);
    if (initialDays!=null) db.prepare('INSERT INTO workspace_estimates(project_id,days) VALUES(?,?)').run(id,initialDays);
    return { project: projectOf(db,id) };
  });
}
function editProject(db,id,payload,actor) {
  assertKeys(payload,['version','revision','details',...Object.keys(projectColumns)]);
  checkVersion(db,payload);
  const before = projectOf(db,id);
  requireInput(Number.isSafeInteger(payload.revision) && payload.revision >= 0, '缺少正确的项目修订号');
  if (before.revision !== payload.revision) throw new HttpError(409, '项目已被修改，请刷新查看最新记录后再保存');
  const fields = projectFields(payload,false);
  const hasDetails=Object.hasOwn(payload,'details');
  requireInput(Object.keys(fields).length > 0 || hasDetails, '请选择需要修改的项目字段');
  const next={...before,...fields};
  checkDateOrder(next);
  const actualEnd=hasDetails && payload.details && Object.hasOwn(payload.details,'actualEnd')?payload.details.actualEnd:before.actualEnd;
  if ('startDate' in fields && fields.startDate && actualEnd) requireInput(fields.startDate<=actualEnd,'开始日期不能晚于实际完成日期');
  const changed = Object.keys(fields).filter(k => fields[k] !== (before[k] ?? ''));
  if (changed.length || hasDetails) {
    rememberProject(db,id,payload.version);
    if(hasDetails) {
      updateProjectDetails(db,next,payload.details);
      managementLog(db,actor,'details',id,payload.details);
    }
    const assignments = changed.map(k => projectColumns[k] + '=?,').join('');
    db.prepare(`UPDATE workspace_projects SET ${assignments}revision=revision+1,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(...changed.map(k => fields[k]),id);
    if(changed.includes('stage'))recordWeeklyProgress(db,actor,id,'项目阶段',(before.stage || '未设置')+' → '+fields.stage);
    if (changed.includes('owner')) db.prepare('DELETE FROM workspace_project_creators WHERE project_id=?').run(id);
  }
  return {status:200,data:{project:projectOf(db,id)}};
}
function addActivity(db,payload,actor) {
  assertKeys(payload,['version','projectId','requestId','kind','body']);
  requireInput(typeof payload.projectId === 'string' && payload.projectId.length <= 128, '请选择项目');
  requireInput(['跟进','沟通','风险'].includes(payload.kind), '请选择有效的跟进类型');
  const body = stringValue(payload.body,'跟进内容',4000,true);
  const {projectId,kind} = payload;
  return once(db,payload.requestId,requestHash('activity',{projectId,kind,body}),() => {
    checkVersion(db,payload);
    projectOf(db,projectId);
    rememberProject(db,projectId,payload.version);
    const id = 'activity-' + randomUUID();
    db.prepare('INSERT INTO workspace_activities(id,project_id,kind,body,created_at) VALUES(?,?,?,?,?)').run(id,projectId,kind,body,weeklyWriteTime());
    recordWeeklyProgress(db,actor,projectId,'activity','',id);
    return {activity:db.prepare(activitySelect + ' WHERE id=?').get(id)};
  });
}

function editService(db, spec, id, payload) {
  assertKeys(payload, ['version','revision',...Object.keys(spec.columns)]);
  checkVersion(db,payload);
  const find = db.prepare(spec.select + ' WHERE ' + spec.idColumn + '=?');
  const before = find.get(id);
  if (!before) throw new HttpError(404,'当前版本未找到该记录，请刷新后重试');
  requireInput(Number.isSafeInteger(payload.revision) && payload.revision >= 0,'缺少正确的修订号');
  if (before.revision !== payload.revision) throw new HttpError(409,'记录已被修改，请刷新核对后再保存');
  const supplied = Object.keys(spec.columns).filter(key => key in payload);
  requireInput(supplied.length > 0,'请选择需要修改的字段');
  const changes = [];
  for (const key of supplied) {
    let value;
    if (key === 'status') {
      value = stringValue(payload[key], '阶段状态', 60, true);
    } else if (key === 'note') {
      value = stringValue(payload[key] ?? '', '运维备注', 4000);
    } else {
      value = stringValue(payload[key] ?? '', '日期', 10);
      requireInput(validDate(value), '日期须为有效的年月日');
    }
    if (value !== (before[key] ?? '')) changes.push([spec.columns[key], value]);
  }
  if (changes.length) {
    const names = changes.map(([field]) => field);
    const columns = names.join(', ');
    const values = names.map(() => '?').join(', ');
    const assignments = names.map(field => field + '=excluded.' + field).join(', ');
    db.prepare(`INSERT INTO ${spec.table} (id,source_version,revision,updated_at,${columns})
      VALUES(?,?,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),${values})
      ON CONFLICT(id) DO UPDATE SET ${assignments}, revision=revision+1, updated_at=excluded.updated_at`
    ).run(id,payload.version,...changes.map(([,value]) => value));
  }
  return {status:200, data:{[spec.result]:find.get(id)}};
}
async function readBody(req, origin, maxBytes=32768) {
  if (req.headers.origin !== origin ||
      req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    throw new HttpError(403, '请从当前交付工作台提交修改');
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, '请求须使用 JSON 格式');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw new HttpError(413, '提交内容过长');
    }
    chunks.push(chunk);
  }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400,'无法读取 JSON 内容'); }
  requireInput(payload && typeof payload === 'object' && !Array.isArray(payload),'提交内容须为对象');
  return payload;
}
function withDb(file, write, callback) {
  if (!fs.existsSync(file) || path.relative(file,fs.realpathSync(file)) !== '') throw new HttpError(503,'交付数据库尚未就绪');
  const db = new DatabaseSync(file,{readOnly:!write,allowExtension:false,timeout:3000});
  try {
    if (db.prepare('PRAGMA application_id').get().application_id !== 0x514a4643) throw new HttpError(503,'交付数据库标识有误');
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const result = callback(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}
function managerScope(db,actor) {
  const projects = new Set(actor.projectIds);
  const standaloneOps = new Set();
  const created = db.prepare('SELECT project_id FROM workspace_project_creators WHERE subject=?').all(actor.subject);
  for (const row of created) projects.add(row.project_id);
  if (!actor.memberId) return {projects,standaloneOps,name:actor.name};

  const member = db.prepare(`SELECT m.name FROM current_import c JOIN members m ON m.version=c.version
    WHERE m.record_id=?`).get(actor.memberId);
  if (!member?.name) throw new HttpError(403,'当前台账找不到已绑定的成员，请联系管理员核对');
  const managed = db.prepare(`SELECT pm.project_id FROM current_import c JOIN project_members pm ON pm.version=c.version
    LEFT JOIN workspace_projects w ON w.id=pm.project_id
    WHERE pm.member_id=? AND pm.role='项目经理' AND w.owner IS NULL`).all(actor.memberId);
  for (const row of managed) projects.add(row.project_id);

  // Local transfers carry the manager names selected by the department owner.
  // Creator-assigned projects retain their individual account binding until transferred.
  const assigned = db.prepare(`SELECT w.id,w.owner FROM workspace_projects w
    LEFT JOIN workspace_project_creators c ON c.project_id=w.id
    WHERE w.owner IS NOT NULL AND c.project_id IS NULL`).all();
  for (const row of assigned) {
    const names = row.owner.split(/[、，,；;]/).map(name => name.trim());
    if (names.includes(member.name)) projects.add(row.id);
  }
  const services = db.prepare(`SELECT om.ops_id FROM current_import c JOIN ops_members om ON om.version=c.version
    JOIN ops o ON o.version=om.version AND o.record_id=om.ops_id
    LEFT JOIN workspace_services w ON w.id=o.record_id
    WHERE om.member_id=? AND om.role='项目经理' AND o.project_id IS NULL AND w.manager_id IS NULL
      AND json_type(w.patch,'$.managerIds') IS NULL
    UNION SELECT id FROM workspace_services w WHERE w.project_id IS NULL AND (w.manager_id=? OR
      EXISTS (SELECT 1 FROM json_each(w.patch,'$.managerIds') WHERE value=?))`).all(actor.memberId,actor.memberId,actor.memberId);
  for (const row of services) standaloneOps.add(row.ops_id);
  return {projects,standaloneOps,name:member.name};
}
function authorizedWorkspace(db,actor) {
  const result = readWorkspace(db);
  result.assignableOwners=eligibleOwnerNames(db,actor);
  const disabled=inactivePeople(db);
  result.directory=result.members.map(({id,name,role})=>({id,name,role,active:!disabled.has(id)}));
  if (actor.role === 'owner') return result;
  const scope = managerScope(db,actor);
  result.projects = result.projects.filter(p => scope.projects.has(p.id));
  for (const key of ['ops','milestones','payments','activities','comms','risks','customerIssues'].filter(key=>Array.isArray(result[key]))) {
    result[key] = result[key].filter(row => scope.projects.has(row.projectId) ||
      (key === 'ops' && row.projectId == null && scope.standaloneOps.has(row.id)));
    // Managers receive no global workbook or location from which to fetch it.
    for (const row of result[key]) row.sourceRow = null;
  }
  for (const row of result.projects) row.sourceRow = null;
  result.members = [{id:actor.memberId || actor.subject,name:scope.name,role:'项目经理'}];
  return result;
}
function viewWorkspace(db,actor,archiveId) {
  const result=authorizedWorkspace(db,actor);
  const archived=new Set(result.projects.filter(p=>p.closed).map(p=>p.id));
  result.archived=result.projects.filter(p=>p.closed).map(({id,name,client,owner,closed,revision})=>({id,name,client,owner,closed,revision}));
  const visible=id=>archiveId ? id===archiveId && archived.has(id) : !archived.has(id);
  result.projects=result.projects.filter(p=>visible(p.id));
  for (const key of ['ops','activities','milestones','payments','comms','risks','customerIssues'].filter(key=>Array.isArray(result[key]))) result[key]=result[key].filter(r=>visible(r.projectId));
  if (archiveId && !result.projects.length) throw new HttpError(404,'找不到有权查看的留档项目');
  result.settings=readWeights(db);
  return result;
}
function assertCurrent(actor) {
  if (actor.verifyView?.()===false) throw Object.assign(new HttpError(409,'当前身份已变更，请刷新后重试'),{code:'VIEW_CHANGED'});
}
function authorizedProject(db,actor,id,write=false) {
  if (actor.role==='pm' && !managerScope(db,actor).projects.has(id)) throw new HttpError(403,'当前成员无权访问该项目');
  const p=projectOf(db,id);
  if (write && p.closed) throw new HttpError(409,'项目已关闭，重新打开后可维护');
  return p;
}
function scopedAction(db,actor,editMatch,route,payload) {
  if ((route==='/api/workspace/projects' || route==='/api/workspace/ops' || ['projects','ops'].includes(editMatch?.[1]))
      && typeof payload.client==='string'
      && db.prepare('SELECT 1 FROM workspace_excluded_client_prefixes WHERE instr(trim(?),prefix)=1').get(payload.client)) {
    throw new HttpError(400,'此客户标记的业务不纳入交付工作台');
  }
  if (!editMatch && 'requestId' in payload && actor.subject) {
    requireInput(typeof payload.requestId === 'string' && /^[a-zA-Z0-9_.-]{6,128}$/.test(payload.requestId),
      '请求标识无效，请重新打开表单');
    payload.requestId = hashRequest(actor.subject,payload.requestId);
  }
  const scope = actor.role==='pm' ? managerScope(db,actor) : null;
  if (!editMatch && route === '/api/workspace/projects') {
    if (scope) payload.owner = scope.name;
    else validateOwnerAssignment(db,actor,payload.owner);
    return;
  }
  let projectId = payload.projectId;
  if (!editMatch && route==='/api/workspace/ops' && !projectId && (!scope || actor.memberId)) return;
  if (editMatch) {
    const [,kind,id] = editMatch;
    if (kind === 'projects') {
      projectId = id;
      if (!scope && 'owner' in payload) validateOwnerAssignment(db,actor,payload.owner,projectOf(db,id).owner);
    } else {
      const spec = serviceTypes[kind];
      projectId = db.prepare(spec.select + ' WHERE ' + spec.idColumn + '=?').get(id)?.projectId;
      if (kind === 'ops' && projectId == null && (!scope || scope.standaloneOps.has(id))) return;
    }
  }
  if (scope && !scope.projects.has(projectId)) throw new HttpError(403,'仅可维护获授权项目的资料');
  if (projectId && db.prepare('SELECT 1 FROM workspace_project_closures WHERE project_id=?').get(projectId)) throw new HttpError(409,'项目已关闭，重新打开后可维护');
  if (scope && editMatch?.[1] === 'projects' && 'owner' in payload) {
    const existing = projectOf(db,projectId);
    if (payload.owner !== existing.owner) throw new HttpError(403,'项目转交由部门负责人处理');
  }
}
function hashRequest(subject,id) {
  return createHash('sha256').update(JSON.stringify([subject,id])).digest('hex');
}
function auditDeveloperWrite(db,actor,result,editMatch,payload) {
  if (!actor.developerSubject) return;
  const [type,record] = Object.entries(result.data)[0];
  const changed = editMatch ? record.revision > payload.revision : result.status === 201;
  if (!changed) return;
  db.prepare(`INSERT INTO workspace_developer_actions
    (developer_subject,developer_name,acting_subject,acting_name,entity_type,entity_id,operation,source_version,revision)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(actor.developerSubject,actor.developerName,actor.subject,actor.name,
      type,record.id,editMatch ? 'update' : 'create',payload.version,record.revision ?? null);
}
const weeklyColumns='manager_id AS managerId, manager_name AS managerName, week, status, entries, revision, updated_at AS updatedAt';
function weeklyCategory(value) {
  return value==='资料整理'?'客户资料整理':value;
}
function unpackWeekly(row) {
  if(!row)return null;
  const entries=JSON.parse(row.entries).map(entry=>entry.kind==='work'?{...entry,category:weeklyCategory(entry.category)}:entry);
  return {...row,entries};
}
function weeklyWriteTime() { return new Date(Math.floor(performance.timeOrigin+performance.now())).toISOString(); }
function recordWeeklyProgress(db,actor,projectId,kind,body,sourceId=null) {
  if(actor.role!=='pm')return;
  const id=kind==='activity'?sourceId:randomUUID();
  db.prepare('INSERT INTO workspace_weekly_progress(id,manager_id,project_id,kind,body,source_id,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(id,actor.memberId || actor.subject,projectId,kind,body,sourceId,weeklyWriteTime());
}
function weeklySources(db,actor,week,workspace) {
  const manager=actor.memberId || actor.subject,allowed=new Map(workspace.projects.map(p=>[p.id,p.name]));
  const end=new Date(Date.parse(week+'T00:00:00Z')+6*86400000).toISOString().slice(0,10);
  const byProject=new Map();
  function append(id,item) {
    if(!allowed.has(id))return;
    if(!byProject.has(id))byProject.set(id,{projectId:id,projectName:allowed.get(id),logs:[],hours:0});
    const group=byProject.get(id);
    group.logs.push(item);
    if(item.hours!=null)group.hours+=item.hours;
  }
  const hours=readWorkhours(db,actor,workspace.projects,new URLSearchParams({member:manager,from:week,to:end})).rows;
  for(const row of hours)append(row.projectId,{id:row.id,date:row.date,kind:'工时',hours:row.hours,body:row.content});
  const authors=new Map(db.prepare("SELECT entity_id AS id,acting_subject AS author FROM workspace_developer_actions WHERE entity_type='activity' AND operation='create' AND acting_subject=?").all(actor.subject).map(r=>[r.id,r.author]));
  const events=db.prepare(`SELECT id,project_id AS projectId,kind,body,date(created_at,'+8 hours') AS day
    FROM workspace_weekly_progress WHERE manager_id=? AND date(created_at,'+8 hours') BETWEEN ? AND ?
    AND (kind<>'里程碑' OR source_id IN (SELECT 阶段记录ID FROM 工作台阶段)) ORDER BY created_at,id`).all(manager,week,end);
  for(const event of events) {
    if(event.kind==='activity')authors.set(event.id,actor.subject);
    else append(event.projectId,{id:event.id,date:event.day,kind:event.kind,body:event.body});
  }
  for(const row of workspace.activities) {
    if(!authors.has(row.id))continue;
    const date=new Date(Date.parse(row.createdAt)+8*3600000).toISOString().slice(0,10);
    if(date>=week && date<=end)append(row.projectId,{id:row.id,date,kind:'项目'+row.kind,body:row.body});
  }
  for(const group of byProject.values()) {
    group.hours=Math.round(group.hours*10000)/10000;
    group.logs.sort((a,b)=>b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind,'zh-CN') || a.id.localeCompare(b.id));
  }
  return [...byProject.values()].sort((a,b)=>a.projectName.localeCompare(b.projectName,'zh-CN'));
}
function storedWeek(db,manager,week) {
  return unpackWeekly(db.prepare('SELECT '+weeklyColumns+' FROM workspace_weekly_reports WHERE manager_id=? AND week=?').get(manager,week));
}
function readWeekly(db,actor,week) {

  if(actor.role==='pm') {
    const key=actor.memberId || actor.subject;
    const workspace=authorizedWorkspace(db,actor),report=storedWeek(db,key,week);
    const allowed=new Set(workspace.projects.map(p=>p.id));
    if(report)report.entries=report.entries.filter(entry=>!entry.projectId || allowed.has(entry.projectId));
    return {report,sources:weeklySources(db,actor,week,workspace)};
  }
  const roster=new Map();
  for(const account of actor.directoryAccounts || []) {
    if(account.role==='pm' && account.enabled!==false) {
      const id=account.memberId || account.id;
      roster.set(id,{id,name:account.name,report:null});
    }
  }
  {
    const reports=db.prepare('SELECT '+weeklyColumns+" FROM workspace_weekly_reports WHERE week=? AND status='submitted'").all(week);
    const accounts=new Map((actor.directoryAccounts || []).filter(a=>a.role==='pm').map(a=>[a.memberId || a.id,a]));
    const workspace=reports.length?authorizedWorkspace(db,actor):null;
    for(const row of reports) {
      const account=accounts.get(row.managerId);
      let sources=[];
      if(account && account.enabled!==false && (!account.memberId || workspace.members.some(m=>m.id===account.memberId))) {
        const pm={...account,subject:account.id,projectIds:account.projectIds || []};
        const scope=managerScope(db,pm).projects;
        sources=weeklySources(db,pm,week,{projects:workspace.projects.filter(p=>scope.has(p.id)),activities:workspace.activities});
      }
      roster.set(row.managerId,{id:row.managerId,name:roster.get(row.managerId)?.name || row.managerName,report:unpackWeekly(row),sources});
    }
  }
  return {managers:[...roster.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))};
}
function saveWeekly(db,actor,week,body) {
  assertKeys(body,['revision','status','entries']);
  requireInput(Number.isSafeInteger(body.revision) && body.revision>=0,'请刷新周报后重新填写');
  requireInput(['draft','submitted'].includes(body.status),'周报状态无效');
  requireInput(Array.isArray(body.entries),'周报分项格式无效');
  const manager=actor.memberId || actor.subject;
  const before=storedWeek(db,manager,week);
  const workspace=authorizedWorkspace(db,actor),sources=weeklySources(db,actor,week,workspace);
  const linked=new Set(sources.map(row=>row.projectId));
  requireInput(body.entries.length>0 || sources.length>0,'请至少添加一个项目或一项其他工作');
  const existing=new Map((before?.entries || []).filter(entry=>entry.projectId).map(entry=>[entry.projectId,entry]));
  const allowed=new Map(workspace.projects.map(p=>[p.id,p]));
  const retained=(before?.entries || []).filter(entry=>entry.projectId && !allowed.has(entry.projectId));
  const visible=(before?.entries || []).filter(entry=>!entry.projectId || allowed.has(entry.projectId));
  const seen=new Set();
  const submitted=body.status==='submitted';
  const entries=body.entries.map(item=>{
    requireInput(item && typeof item==='object' && !Array.isArray(item),'项目分项格式无效');
    if(item.kind==='work') {
      assertKeys(item,['kind','category','title','progress','plan']);
      const category=weeklyCategory(item.category);
      requireInput(['样板间案例制作','公司内部支持事项','客户资料整理','其他'].includes(category),'请选择有效的工作类型');
      return {kind:'work',category,title:stringValue(item.title,'事项名称',150,submitted && category==='其他'),
        progress:stringValue(item.progress,'工作内容与产出',3000,submitted),plan:stringValue(item.plan,'后续安排',3000)};
    }
    assertKeys(item,['projectId','progress','risks','plan']);
    const id=item.projectId;
    requireInput(typeof id==='string' && id.length>0 && !seen.has(id),'每个项目在周报中只能填写一次');
    seen.add(id);
    const project=allowed.get(id),prior=existing.get(id);
    if(!project || (project.closed && !linked.has(id) && !prior))throw new HttpError(403,'该项目不在当前项目经理的可填范围内，请刷新后重试');
    return {projectId:id,projectName:project?.name || prior?.projectName || '未命名项目',
      progress:stringValue(item.progress,'本周进展',3000,submitted && !linked.has(id)),
      risks:stringValue(item.risks,'风险与协助',3000),
      plan:stringValue(item.plan,'下周计划',3000,submitted && !linked.has(id))};
  });
  if(before && before.status===body.status && JSON.stringify(visible)===JSON.stringify(entries))return {report:{...before,entries:visible},sources};
  if((before?.revision || 0)!==body.revision) throw new HttpError(409,'该周报已在其他窗口更新，请保留当前文字并重新打开最新周报');
  if(before?.status==='submitted' && !submitted)throw new HttpError(409,'已提交的周报请通过“提交更新”保存');
  const revision=body.revision+1,updatedAt=weeklyWriteTime();
  db.prepare(`INSERT INTO workspace_weekly_reports(manager_id,week,manager_name,status,entries,revision,updated_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(manager_id,week) DO UPDATE SET
    manager_name=excluded.manager_name,status=excluded.status,entries=excluded.entries,
    revision=excluded.revision,updated_at=excluded.updated_at`).run(manager,week,actor.name,body.status,JSON.stringify([...entries,...retained]),revision,updatedAt);
  return {report:{managerId:manager,managerName:actor.name,week,status:body.status,entries,revision,updatedAt},sources};
}

async function handleWorkspace(req,res,database,actor,minutes,legacy) {
  const send = (status,data) => {
    const text = JSON.stringify(data);
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(text),
      'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
    res.end(req.method === 'HEAD' ? undefined : text);
  };
  try {
    if (!actor || !['owner','pm'].includes(actor.role) || !actor.origin) throw new HttpError(401,'请先登录交付工作台');
    const route = req.url.split('?')[0];
    const receipt=/^\/api\/workspace\/saves\/([a-zA-Z0-9_.-]{6,128})$/.exec(route);
    if (receipt) {
      if (req.method!=='GET') throw new HttpError(405,'操作方式不正确');
      if (!actor.subject) throw new HttpError(403,'请以已绑定的业务成员核对保存结果');
      return send(200,withDb(database,false,db=>{
        const written=db.prepare('SELECT result_json FROM workspace_requests WHERE id=?').get(hashRequest(actor.subject,receipt[1]));
        if (!written) return {status:'missing'};
        const [type,row]=Object.entries(JSON.parse(written.result_json))[0];
        const dataset={project:'projects',activity:'activities',payment:'payments',ops:'ops',comms:'comms',risks:'risks',customerIssues:'customerIssues'}[type];
        const data=authorizedWorkspace(db,actor);
        const current=dataset && data[dataset]?.find(item=>item.id===row.id);
        if (!current) return {status:'unavailable'};
        return {status:'saved',type,record:current};
      }));
    }
    const removal=/^\/api\/workspace\/deletions\/(activities|comms|risks|payments|ops|workhours|customerIssues)\/([A-Za-z0-9_:-]{1,180})$/.exec(route);
    if (removal) {
      if(req.method!=='POST') throw new HttpError(405,'请使用确认删除入口');
      const input=await readBody(req,actor.origin);
      return send(200,withDb(database,true,db=>{
        assertCurrent(actor);
        return deleteRecord(db,actor,removal[1],removal[2],input,{checkVersion,assertKeys,authorizedProject,rememberProject,readWorkspace});
      }));
    }
    const legacyRoute=/^\/api\/workspace\/settings\/legacy(?:\/(preview|confirm))?$/.exec(route);
    if (legacyRoute) {
      if (actor.role!=='owner' || !actor.subject) throw new HttpError(403,'仅管理员可管理旧表写回');
      if (req.method!==(legacyRoute[1]?'POST':'GET')) throw new HttpError(405,'操作方式不正确');
      const body=legacyRoute[1]?await readBody(req,actor.origin):{};
      assertCurrent(actor);
      if (!legacy) {
        if (!legacyRoute[1]) return send(200,{enabled:false,message:'旧表写回服务尚未配置'});
        throw new HttpError(503,'旧表写回服务尚未配置');
      }
      return send(200,await legacy(legacyRoute[1] || 'status',actor,body));
    }
    const customerEvidence=/^\/api\/workspace\/projects\/([A-Za-z0-9_-]{1,128})\/customer-evidence(?:\/([A-Za-z0-9_-]{1,128}))?$/.exec(route);
    if (customerEvidence) {
      const [,projectId,fileId]=customerEvidence;
      if (fileId) {
        if (!['GET','HEAD'].includes(req.method)) throw new HttpError(405,'请通过下载查看材料');
        const f=withDb(database,false,db=>{
          assertCurrent(actor);
          authorizedProject(db,actor,projectId);
          return db.prepare('SELECT file_name,content FROM workspace_customer_evidence WHERE id=? AND project_id=?').get(fileId,projectId);
        });
        if (!f) throw new HttpError(404,'找不到此项目的确认文件');
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':f.content.byteLength,
          'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(f.file_name).replace(/'/g,'%27'),
          'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        return res.end(req.method==='HEAD'?undefined:Buffer.from(f.content));
      }
      if (req.method!=='POST') throw new HttpError(405,'请使用上传材料入口');
      if (actor.role!=='owner') throw new HttpError(403,'确认材料由部门负责人维护');
      withDb(database,false,db=>authorizedProject(db,actor,projectId,true));
      const input=await readBody(req,actor.origin,12*1024*1024);
      return send(200,withDb(database,true,db=>{
        assertCurrent(actor);
        const project=authorizedProject(db,actor,projectId,true);
        return customer.storeEvidence(db,actor,project,input,{assertKeys,checkVersion,stringValue,rememberProject});
      }));
    }
    const customerRoute=/^\/api\/workspace\/(comms|risks|customerIssues)(?:\/([A-Za-z0-9_-]{1,160}))?$/.exec(route);
    if (customerRoute) {
      const [,kind,id]=customerRoute;
      if (req.method!==(id?'PATCH':'POST')) throw new HttpError(405,'操作方式不正确');
      const input=await readBody(req,actor.origin,131072);
      const result=withDb(database,true,db=>{
        assertCurrent(actor);
        if(!id && actor.subject) {
          requireInput(typeof input.requestId==='string' && /^[a-zA-Z0-9_.-]{6,128}$/.test(input.requestId),'请提供有效的请求标识');
          input.requestId=hashRequest(actor.subject,input.requestId);
        }
        const saved=customer.writeCustomer(db,actor,kind,id,input,{assertKeys,checkVersion,rememberProject,once,requestHash,validDate,stringValue,authorizedProject});
        auditDeveloperWrite(db,actor,saved,id?[null,kind,id]:null,input);
        return saved;
      });
      return send(result.status,result.data);
    }
    const hours=/^\/api\/workspace\/workhours(?:\/((?:source(?::|%3[aA]))?[A-Za-z0-9_-]{1,160}))?$/.exec(route);
    if (hours) {
      const part=hours[1] && decodeURIComponent(hours[1]);
      const query=new URLSearchParams(req.url.split('?')[1]);
      if (req.method==='GET' && (!part || part==='analysis')) {
        return send(200,withDb(database,false,db=>{
          const scope=viewWorkspace(db,actor).projects;
          return part==='analysis'?readWorkhourAnalysis(db,actor,scope,query):readWorkhours(db,actor,scope,query);
        }));
      }
      if (part==='analysis' || req.method!==(part?'PATCH':'POST')) throw new HttpError(405,'操作方式不正确');
      const input=await readBody(req,actor.origin);
      const saved=withDb(database,true,db=>{
        assertCurrent(actor);checkVersion(db,input);
        const projects=viewWorkspace(db,actor).projects;
        return part?noteWorkhours(db,actor,projects,part,input):saveWorkhours(db,actor,projects,input);
      });
      return send(saved.status,saved.data);
    }
    const planning=/^\/api\/workspace\/projects\/([A-Za-z0-9_-]{1,128})\/(plan|workload)(?:\/(reconcile|files)(?:\/([a-f0-9]{64}))?)?$/.exec(route);
    if (planning) {
      const [,projectId,section,action,fileId]=planning;
      const write=req.method!=='GET';
      const payload=write?await readBody(req,actor.origin,section==='workload'?8*1024*1024:1024*1024):{};
      const result=withDb(database,write,db=>{
        assertCurrent(actor);authorizedProject(db,actor,projectId,write);
        return planningRequest(db,{projectId,section,action,fileId,method:req.method,payload,actor},{projectOf,rememberProject,checkVersion,onProgress:(id,body,stageId)=>recordWeeklyProgress(db,actor,id,'里程碑',body,stageId)});
      });
      if (result.file) {
        const file=result.file;
        const name=encodeURIComponent(file.name).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16));
        res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.buffer.length,'Content-Disposition':"attachment; filename*=UTF-8''"+name,
          'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(file.buffer);
      }
      return send(200,result);
    }
    const archive = /^\/api\/workspace\/archive\/([A-Za-z0-9_-]{1,128})$/.exec(route);
    if (archive) {
      if (req.method!=='GET') throw new HttpError(405,'操作方式不正确');
      return send(200,withDb(database,false,db=>{
        const data=viewWorkspace(db,actor,archive[1]);
        data.hours=readWorkhours(db,actor,data.projects).rows;
        return data;
      }));
    }
    if (route==='/api/workspace/settings/members') {
      if (req.method==='GET') return send(200,withDb(database,false,db=>readMemberSettings(db,actor)));
      if (req.method!=='PUT') throw new HttpError(405,'操作方式不正确');
      const body=await readBody(req,actor.origin);
      return send(200,withDb(database,true,db=>{assertCurrent(actor);return updateMemberStatus(db,actor,body);}));
    }
    if (route==='/api/workspace/settings') {
      if (req.method==='GET') return send(200,withDb(database,false,db=>readWeights(db)));
      if (req.method!=='PUT') throw new HttpError(405,'操作方式不正确');
      const input=await readBody(req,actor.origin);
      return send(200,withDb(database,true,db=>{assertCurrent(actor);return updateWeights(db,actor,input);}));
    }
    const management=/^\/api\/workspace\/projects\/([A-Za-z0-9_-]{1,128})\/(details|close|reopen)$/.exec(route);
    if (management) {
      if (req.method!=='POST') throw new HttpError(405,'操作方式不正确');
      const body=await readBody(req,actor.origin);
      return send(200,withDb(database,true,db=>{
        assertCurrent(actor);checkVersion(db,body);
        const project=authorizedProject(db,actor,management[1]);
        rememberProject(db,project.id,body.version);
        return setProjectManagement(db,actor,project,management[2],body);
      }));
    }
    const editMatch = /^\/api\/workspace\/(projects|milestones|ops|payments)\/([A-Za-z0-9_-]{1,128})$/.exec(route);
    if(route==='/api/workspace/weekly-reports') {
      const query=new URLSearchParams(req.url.split('?')[1]),week=query.get('week');
      requireInput([...query.keys()].length===1 && week && validDate(week) && new Date(week+'T00:00:00Z').getUTCDay()===1,'请选择有效的周报周期');
      if(req.method==='GET')return send(200,withDb(database,false,db=>readWeekly(db,actor,week)));
      if(req.method!=='PUT')throw new HttpError(405,'周报只支持读取和保存');
      if(actor.role!=='pm' || !(actor.memberId || actor.subject))throw new HttpError(403,'请使用项目经理身份填写本人周报');
      const body=await readBody(req,actor.origin,2*1024*1024);
      return send(200,withDb(database,true,db=>{assertCurrent(actor);return saveWeekly(db,actor,week,body);}));
    }
    if (route === '/api/workspace') {
      if (!['GET','HEAD'].includes(req.method)) throw new HttpError(405,'操作方式不正确');
      return send(200,withDb(database,false,db => viewWorkspace(db,actor)));
    }
    if (route === '/api/workspace/minutes') {
      if (!['GET','HEAD'].includes(req.method)) throw new HttpError(405,'操作方式不正确');
      const query = new URLSearchParams(req.url.split('?')[1]);
      if ([...query.keys()].some(key => key !== 'owner') || query.getAll('owner').length > 1) {
        throw new HttpError(400,'听记筛选参数无效');
      }
      return send(200,minutes.read(actor,{owner:query.get('owner') || ''},db=>new Set(viewWorkspace(db,actor).comms.map(c=>c.id))));
    }
    if(route==='/api/workspace/minutes/link') {
      if(req.method!=='POST')throw new HttpError(405,'请在听记详情中关联项目');
      const body=await readBody(req,actor.origin);
      const result=withDb(database,true,db=>{
        assertCurrent(actor);
        return linkMinute(db,actor,body,{memberOf,verifyIdentity,authorizedProject,checkVersion,assertKeys,rememberProject});
      });
      return send(result.status,result.data);
    }
    const action = /^\/api\/workspace\/minutes\/(authorize|poll|cancel|sync|disconnect|delete)$/.exec(route);
    if (action) {
      if (req.method !== 'POST') throw new HttpError(405,'操作方式不正确');
      const body = await readBody(req,actor.origin);
      const operation = ({authorize:'begin',delete:'remove'})[action[1]] || action[1];
      return send(200,await minutes[operation](actor,body));
    }
    if (route !== '/api/workspace/projects' && route !== '/api/workspace/activities' && route !== '/api/workspace/payments' && route!=='/api/workspace/ops' && !editMatch) {
      throw new HttpError(404,'工作台接口不存在');
    }
    if (req.method !== (editMatch ? 'PATCH' : 'POST')) throw new HttpError(405,'操作方式不正确');
    const payload = await readBody(req,actor.origin);
    const result = withDb(database,true,db => {
      if (actor.verifyView?.() === false) {
        return {status:409,data:{code:'VIEW_CHANGED',error:'操作身份已变更，请刷新后重新提交'}};
      }
      scopedAction(db,actor,editMatch,route,payload);
      let saved;
      if (editMatch?.[1] === 'ops' || route === '/api/workspace/ops') {
        saved=saveService(db,actor,editMatch?.[2],payload,{assertKeys,checkVersion,projectOf,rememberProject,validDate,stringValue,once,requestHash});
        if (!editMatch && actor.role==='pm' && saved.status===200 && !saved.data.ops.projectId &&
            !managerScope(db,actor).standaloneOps.has(saved.data.ops.id)) throw new HttpError(403,'此服务已转交其他成员');
      } else if (editMatch?.[1] === 'payments' || route === '/api/workspace/payments') {
        saved = savePayment(db,editMatch?.[2],payload,{assertKeys,checkVersion,projectOf,rememberProject,
          validDate,stringValue,once,requestHash});
      } else if (editMatch) {
        const [, kind, id] = editMatch;
        if (kind==='milestones') saved=updateSingleStage(db,id,payload,{projectOf,rememberProject,checkVersion,onProgress:(pid,body,stageId)=>recordWeeklyProgress(db,actor,pid,'里程碑',body,stageId)});
        else saved = kind === 'projects' ? editProject(db,id,payload,actor) : editService(db,serviceTypes[kind],id,payload);
      } else if (route === '/api/workspace/activities') {
        saved = addActivity(db,payload,actor);
      } else {
        saved = createProject(db,payload);
        if (actor.role === 'pm' && saved.status === 201) {
          db.prepare('INSERT INTO workspace_project_creators(project_id,subject) VALUES(?,?)').run(saved.data.project.id,actor.subject);
        } else if (actor.role === 'pm' && !managerScope(db,actor).projects.has(saved.data.project.id)) {
          throw new HttpError(403,'当前成员未获该项目授权');
        }
      }
      auditDeveloperWrite(db,actor,saved,editMatch,payload);
      return saved;
    });
    return send(result.status,result.data);
  } catch (err) {
    return send(err.status || 503,{error:err.status ? err.message : '工作台数据暂时不可用，请稍后刷新重试',
      ...(err.code === 'VIEW_CHANGED' && {code:err.code})});
  }
}

module.exports = { handleWorkspace, withDb, readWorkspace };
