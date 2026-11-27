'use strict';
const {createHash,randomUUID}=require('node:crypto');

function minuteVersion(record) {
  return createHash('sha256').update(JSON.stringify([record.title,record.date,record.summary,record.keywords,record.todos,record.url])).digest('hex');
}
function linkMinute(db,actor,body,h) {
  const reject=(status,message)=>{throw Object.assign(new Error(message),{status});};
  const member=h.memberOf(actor);
  h.checkVersion(db,body);
  h.assertKeys(body,['version','sourceId','recordId','recordVersion','projectId','confirmed']);
  if(body.confirmed!==true || ![body.sourceId,body.recordId,body.projectId].every(v=>typeof v==='string' && v.length>0 && v.length<=200) ||
      typeof body.recordVersion!=='string' || !/^[a-f0-9]{64}$/.test(body.recordVersion)) reject(400,'请核对听记，选择并确认一个项目');
  const row=db.prepare(`SELECT r.*,s.corp_id,s.user_id,s.union_id,s.account_name FROM minutes_records r
    JOIN minutes_sources s ON s.id=r.source_id WHERE s.owner_subject=? AND s.id=? AND r.external_id=?`).get(member.subject,body.sourceId,body.recordId);
  if(!row)reject(404,'当前业务账号中找不到这条听记');
  h.verifyIdentity({corpId:row.corp_id,userId:row.user_id,unionId:row.union_id},member);
  h.authorizedProject(db,actor,body.projectId,true);
  const existing=db.prepare('SELECT project_id,communication_id FROM workspace_project_minute_links WHERE source_id=? AND external_id=?')
    .get(body.sourceId,body.recordId);
  if(existing) {
    if(existing.project_id!==body.projectId)reject(409,'听记已有项目归属，不能重复关联到其他项目');
    if(db.prepare("SELECT 1 FROM workspace_deleted_records WHERE kind='comms' AND record_id=?").get(existing.communication_id)) {
      reject(409,'听记原关联的沟通已删除留档，不能重复创建');
    }
    return {status:200,data:{communicationId:existing.communication_id,projectId:body.projectId,created:false}};
  }
  if(minuteVersion(row)!==body.recordVersion)reject(409,'听记内容已更新，请刷新并核对后重新关联');
  const id='comms-'+randomUUID();
  const source={title:row.title,date:row.date,person:row.account_name || member.name,source:'钉钉个人听记',summary:row.summary,
    keywords:row.keywords,todos:row.todos,link:row.url,minuteId:row.external_id,external:true};
  h.rememberProject(db,body.projectId,body.version);
  db.prepare("INSERT INTO workspace_customer_records(id,kind,project_id,details,revision) VALUES(?,'comms',?,'{}',1)").run(id,body.projectId);
  db.prepare(`INSERT INTO workspace_project_minute_links(source_id,external_id,project_id,communication_id,
    confirmed_by,operated_by,snapshot) VALUES(?,?,?,?,?,?,?)`).run(body.sourceId,body.recordId,body.projectId,id,member.subject,
    actor.developerSubject || member.subject,JSON.stringify(source));
  return {status:201,data:{communicationId:id,projectId:body.projectId,created:true}};
}
module.exports={minuteVersion,linkMinute};
