'use strict';
const {randomUUID,createHash}=require('node:crypto');
const kinds=['comms','risks','customerIssues'];
const fields={
  comms:{title:'主题',date:'沟通日期',person:'沟通人',contact:'客户联系人',source:'来源',summary:'纪要摘要',mood:'客户情绪',
    keywords:'关键词',brief:'简要总结',todos:'待办事项',riskHint:'风险提示',opportunity:'商机线索',link:'听记链接'},
  risks:{description:'风险描述',category:'类型',probability:'概率',impact:'影响',mitigation:'应对措施',owner:'责任人',status:'状态'},
  customerIssues:{type:'客户问题类型',description:'客户问题说明',confirmedOn:'客户确认日期',link:'客户确认链接'}
};
const options={mood:['积极','中性','消极','待判断'],category:['进度','资源','技术','客户','商务'],probability:['低','中','高'],
  impact:['低','中','高'],status:['开放','已缓解','已关闭'],type:['客户未提供资料','客户验收争议','客户频繁变更','客户付款拖延','客户内部协调','其他']};
const required={comms:['title','date','summary'],risks:['description','category','probability','impact','owner','status'],customerIssues:['type','description']};
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
function scalar(v) {
  if (Array.isArray(v)) return v.map(scalar).filter(Boolean).join('、');
  if (v && typeof v==='object') return scalar(v.name ?? v.text ?? v.value ?? '');
  return ['string','number'].includes(typeof v)?String(v):'';
}
function safeLink(v) {
  if (!v || !URL.canParse(v)) return '';
  const u=new URL(v);
  return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';
}
function evidence(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(v=>v && typeof v==='object').map(v=>({name:scalar(v.name || v.fileName || v.filename)||'原确认材料',
    link:safeLink(v.url || v.downloadUrl || v.link)}));
}
function riskLevel(r) {
  const v={高:3,中:2,低:1};
  const score=v[r.probability]*v[r.impact];
  return score>=6?'高风险':score>=3?'中风险':score>=1?'低风险':'待判断';
}
function riskHintPresent(value) {
  const s=value?.trim();
  return Boolean(s && !/^(待(确认|判断|核实|分析)|尚未生成|生成中|分析中|无|暂无|未提及|(?:暂?无|未(?:识别到|发现|提及))(?:明确)?风险(?:线索|提示)?)[。.!！]?$/.test(s));
}
function readCustomer(db) {
  const all={comms:new Map(),risks:new Map(),customerIssues:new Map()};
  const projects=new Set(db.prepare('SELECT 项目ID AS id FROM 工作台项目').all().map(r=>r.id));
  for(const kind of kinds) {
    const isIssue=kind==='customerIssues';
    const query=isIssue?'SELECT p.record_id AS id,p.record_id AS projectId,p.record_json FROM current_import c JOIN projects p USING(version)':
      'SELECT r.record_id AS id,r.project_id AS projectId,r.record_json FROM current_import c JOIN '+kind+' r USING(version)';
    for(const rec of db.prepare(query).all()) {
      if (!projects.has(rec.projectId)) continue;
      const f=JSON.parse(rec.record_json).fields || {};
      const id=isIssue?'issue-'+rec.id:rec.id;
      const row={id,projectId:rec.projectId,revision:0};
      for(const [k,v] of Object.entries(fields[kind])) row[k]=scalar(f[v]);
      if (isIssue) {
        row.attachments=evidence(f['客户确认文件']);
        if (!row.type && !row.description && !row.link && !row.attachments.length) continue;
      } else if (kind==='risks') row.sourceCommId=scalar(f['来源沟通ID']);
      else {
        row.brief ||= scalar(f['AI简要总结']);row.riskHint ||= scalar(f['AI风险提示']);
        row.external=Boolean(f['听记ID'] || /听记/.test(row.source));
      }
      if ('link' in row) row.link=safeLink(row.link);
      all[kind].set(id,row);
    }
  }
  const minuteLinks=new Map(db.prepare('SELECT communication_id,snapshot,confirmed_at FROM workspace_project_minute_links').all().map(r=>[r.communication_id,r]));
  for (const r of db.prepare('SELECT * FROM workspace_customer_records ORDER BY rowid').all()) {
    if (!projects.has(r.project_id)) continue;
    const old=all[r.kind].get(r.id);
    const minute=minuteLinks.get(r.id);
    all[r.kind].set(r.id,{...old,...JSON.parse(r.details),...(minute && {...JSON.parse(minute.snapshot),minuteLinkedAt:minute.confirmed_at}),id:r.id,projectId:r.project_id,
      revision:r.revision,...(r.kind==='risks' && {sourceCommId:r.source_comm_id || old?.sourceCommId || ''})});
  }
  for (const tombstone of db.prepare("SELECT kind,record_id,snapshot FROM workspace_deleted_records WHERE kind IN ('comms','risks')").all()) {
    if(tombstone.kind==='risks') {
      const prior=JSON.parse(tombstone.snapshot),source=all.comms.get(prior.sourceCommId);
      if(source && source.projectId===prior.projectId) {source.convertedRiskId=prior.id;source.convertedRiskDeleted=true;}
    }
    all[tombstone.kind].delete(tombstone.record_id);
  }
  const files=db.prepare('SELECT id,project_id AS projectId,file_name AS name,length(content) AS size,checksum FROM workspace_customer_evidence ORDER BY rowid').all();
  for(const issue of all.customerIssues.values()) {
    if(issue.cleared) {all.customerIssues.delete(issue.id);continue;}
    issue.attachments=[...(issue.attachments || []),...files.filter(f=>f.projectId===issue.projectId)];
    issue.materialComplete=Boolean(issue.confirmedOn && (issue.link || issue.attachments.length));
  }
  for(const risk of all.risks.values()) {
    risk.level=riskLevel(risk);
    const source=all.comms.get(risk.sourceCommId);
    if(source && source.projectId===risk.projectId) source.convertedRiskId=risk.id;
  }
  for (const comm of all.comms.values()) comm.canConvert=riskHintPresent(comm.riskHint) && !comm.convertedRiskId;
  return Object.fromEntries(kinds.map(k=>[k,[...all[k].values()]]));
}
function writeCustomer(db,actor,kind,id,body,h) {
  const {assertKeys,checkVersion,rememberProject,once,requestHash,validDate,stringValue,authorizedProject}=h;
  if (kind==='customerIssues' && actor.role!=='owner') fail(403,'客户问题及责任材料由部门负责人维护');
  assertKeys(body,['version',...(id?['revision']:['projectId','requestId',...(kind==='risks'?['sourceCommId']:[])]),...Object.keys(fields[kind])]);
  checkVersion(db,body);
  const rows=readCustomer(db);
  const original=id && rows[kind].find(r=>r.id===id);
  if (id && !original) fail(404,'找不到此记录');
  let projectId=id?original.projectId:body.projectId;
  let sourceCommId=original?.sourceCommId || '';
  const from=body.sourceCommId;
  if (from) {
    const src=rows.comms.find(c=>c.id===from);
    if (!src) fail(404,'找不到来源沟通');
    if (projectId && projectId!==src.projectId) fail(400,'关联项目必须与来源沟通一致');
    projectId=src.projectId;sourceCommId=src.id;
  }
  if (!projectId || typeof projectId!=='string') fail(400,'请选择项目');
  authorizedProject(db,actor,projectId,true);
  if (id && original.revision!==body.revision) fail(409,'记录已变更，请核对后重试');
  const values={};
  for(const [key,label] of Object.entries(fields[kind])) {
    const supplied=Object.hasOwn(body,key);
    if (original?.external && supplied && !['mood','riskHint','opportunity'].includes(key)) fail(400,'外部沟通原文由来源维护');
    const value=supplied?stringValue(body[key]??'',label,12000):original?.[key] || '';
    if ((supplied || !id) && required[kind].includes(key) && !value) fail(400,'请填写'+label);
    if ((supplied || !id) && value) {
      if (options[key] && !options[key].includes(value)) fail(400,label+'超出选项范围');
      if (['date','confirmedOn'].includes(key) && !validDate(value)) fail(400,label+'日期无效');
      if (key==='link' && !safeLink(value)) fail(400,'请填写有效的 http 或 https 链接');
    }
    values[key]=value;
  }
  if (!id && kind==='comms') values.person ||= actor.name || '';
  function save() {
    if (from) {
      const src=rows.comms.find(c=>c.id===from);
      if (!riskHintPresent(src.riskHint)) fail(400,'该条沟通尚无明确风险提示');
      if (src.convertedRiskId) fail(409,'此沟通已经转为项目风险，请查看已有记录');
    }
    if (!id && kind==='customerIssues' && rows.customerIssues.some(r=>r.projectId===projectId)) fail(409,'已有客户问题登记，请修改原记录');
    const key=id || (kind==='customerIssues'?'issue-'+projectId:kind+'-'+randomUUID());
    rememberProject(db,projectId,body.version);
    db.prepare(`INSERT INTO workspace_customer_records(id,kind,project_id,source_comm_id,details,revision)
      VALUES(?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET details=excluded.details,revision=revision+1`)
      .run(key,kind,projectId,sourceCommId || null,JSON.stringify(values));
    return {[kind]:readCustomer(db)[kind].find(r=>r.id===key)};
  }
  if (id) {
    if (Object.keys(values).every(k=>values[k]===(original[k] || ''))) return {status:200,data:{[kind]:original}};
    return {status:200,data:save()};
  }
  return once(db,body.requestId,requestHash(kind,{projectId,...values,sourceCommId}),save);
}
function storeEvidence(db,actor,project,body,h) {
  if (actor.role!=='owner') fail(403,'确认材料由部门负责人维护');
  h.checkVersion(db,body);
  h.assertKeys(body,['version','name','base64']);
  if (!readCustomer(db).customerIssues.some(r=>r.projectId===project.id)) fail(409,'请先登记客户问题');
  const name=h.stringValue(body.name,'文件名',180,true);
  if (/[\\/\x00-\x1f]/.test(name)) fail(400,'确认文件名不合规');
  if (typeof body.base64!=='string' || !body.base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.base64)) fail(400,'确认文件内容无法读取');
  const data=Buffer.from(body.base64,'base64');
  if (data.toString('base64')!==body.base64 || data.length>8*1024*1024) fail(400,'确认文件无效或超过 8 MB');
  const checksum=createHash('sha256').update(data).digest('hex');
  h.rememberProject(db,project.id,body.version);
  const prior=db.prepare('SELECT id FROM workspace_customer_evidence WHERE project_id=? AND file_name=? AND checksum=?')
    .get(project.id,name,checksum);
  if (prior) return prior;
  const id=randomUUID();
  db.prepare('INSERT INTO workspace_customer_evidence VALUES(?,?,?,?,?)').run(id,project.id,name,data,checksum);
  db.prepare('INSERT INTO workspace_management_log(project_id,action,operator,effective_member,details) VALUES(?,?,?,?,?)')
    .run(project.id,'客户确认材料',actor.developerSubject || actor.subject || actor.name,actor.subject || actor.name,JSON.stringify({id,name}));
  return {id};
}
module.exports={kinds,readCustomer,writeCustomer,storeEvidence};
