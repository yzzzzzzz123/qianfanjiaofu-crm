'use strict';
const {readWorkhours}=require('./workspace-workhours.cjs');
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const sourceTables={comms:'comms',risks:'risks',ops:'ops',payments:'payments'};
function deleteRecord(db,actor,kind,id,input,h) {
  if(actor.role!=='owner') fail(403,'仅部门负责人可以删除业务记录');
  h.checkVersion(db,input);
  h.assertKeys(input,['version','projectId','revision','confirmed']);
  if (input.confirmed!==true || !Number.isSafeInteger(input.revision) || input.revision<0 ||
      !(typeof input.projectId==='string' || input.projectId===null)) fail(400,'请核对所属项目和修订号，确认后再删除');
  if(input.projectId) h.authorizedProject(db,actor,input.projectId,true);
  const prior=kind==='customerIssues' ? db.prepare("SELECT * FROM workspace_record_deletions WHERE kind=? AND record_id=? AND source_scope=?")
    .get(kind,id,'clear:'+input.revision):db.prepare('SELECT * FROM workspace_deleted_records WHERE kind=? AND record_id=?').get(kind,id);
  if(prior) {
    if(prior.project_id!==input.projectId || prior.revision!==input.revision) fail(409,'该记录已有变化，请刷新核对');
    return {id,deleted:true};
  }
  const workspace=h.readWorkspace(db);
  const rows=kind==='workhours'?readWorkhours(db,actor,workspace.projects,new URLSearchParams({project:input.projectId || ''})).rows:workspace[kind];
  const row=rows.find(r=>r.id===id);
  if(!row || row.projectId!==input.projectId) fail(404,'记录不存在或不属于此项目');
  if(row.projectId)h.authorizedProject(db,actor,row.projectId,true);
  if((row.revision??0)!==input.revision) fail(409,'记录已修改，请核对最新内容再删除');
  if(kind==='comms' && row.convertedRiskId) fail(409,'该沟通已有风险转换记录，需保留来源供追溯');
  let sourceScope='';
  if(sourceTables[kind] && db.prepare('SELECT 1 FROM '+sourceTables[kind]+' WHERE version=? AND record_id=?').get(input.version,id)) sourceScope=input.version;
  if(kind==='workhours' && id.startsWith('source:')) sourceScope=input.version;
  if(kind==='customerIssues') {
    sourceScope='clear:'+input.revision;
    h.rememberProject(db,row.projectId,input.version);
    db.prepare(`INSERT INTO workspace_customer_records(id,kind,project_id,details,revision) VALUES(?,?,?,'{"cleared":true}',1)
      ON CONFLICT(id) DO UPDATE SET details=excluded.details,revision=revision+1`).run(row.id,kind,row.projectId);
  }
  db.prepare(`INSERT INTO workspace_record_deletions(kind,record_id,project_id,source_scope,import_version,
    revision,operator_subject,acting_subject,snapshot) VALUES(?,?,?,?,?,?,?,?,?)`).run(kind,id,row.projectId,sourceScope,input.version,
      input.revision,actor.developerSubject || actor.subject || actor.name,actor.subject || actor.name,JSON.stringify(row));
  return {id,deleted:true};
}
module.exports={deleteRecord};
