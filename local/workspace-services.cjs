'use strict';
const {randomUUID}=require('node:crypto');
const {parseAmount}=require('./workspace-payments.cjs');
const {inactivePeople}=require('./workspace-admin.cjs');
const serviceSelect=`SELECT id,projectId,projectName,sourceRow,revision,managerId,name,client,owner,expiresOn,scope,note,fee,serverFee,
  coalesce((SELECT json_extract(w.patch,'$.managerIds') FROM workspace_services w WHERE w.id=s.id),
    CASE WHEN managerId IS NOT NULL THEN json_array(managerId) END,
    (SELECT json_group_array(DISTINCT om.member_id) FROM ops_members om JOIN current_import USING(version)
      WHERE om.ops_id=s.id AND om.role='项目经理')) AS managerIds FROM workspace_active_services s`;
function serviceOwners(row) {
  return row?{...row,managerIds:JSON.parse(row.managerIds || '[]')}:row;
}
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
function saveService(db,actor,id,body,h) {
  const {assertKeys,checkVersion,projectOf,rememberProject,validDate,stringValue,once,requestHash}=h;
  const labels={name:'服务名称',client:'客户',owner:'负责人',scope:'服务范围',note:'备注',expiresOn:'到期日期',fee:'年运维费',serverFee:'年服务器费'};
  assertKeys(body,['version',...(id?['revision']:['projectId','requestId']),...Object.keys(labels),'managerId','managerIds']);
  checkVersion(db,body);
  const find=db.prepare(serviceSelect+' WHERE id=?'),old=id?serviceOwners(find.get(id)):null;
  if (id && !old) fail(404,'找不到当前服务记录');
  if (id && body.revision!==old.revision) fail(409,'服务记录已变更，请刷新核对');
  const pid=id?old.projectId:(body.projectId || null);
  const project=pid?projectOf(db,pid):null;
  const before=id?db.prepare('SELECT * FROM workspace_services WHERE id=?').get(id):null;
  const patch=JSON.parse(before?.patch || '{}');
  let changed=false,managerId=before?.manager_id ?? null;
  for (const [key,label] of Object.entries(labels)) {
    if (!Object.hasOwn(body,key)) continue;
    const isMoney=['fee','serverFee'].includes(key);
    let value;
    if (isMoney) value=parseAmount(body[key]);
    else {
      value=stringValue(body[key] ?? '',label,['note','scope'].includes(key)?4000:200,['name','client'].includes(key));
      if (key==='owner' && !pid && value!==(old?.owner || '')) fail(400,'请选择独立运维的成员账号');
      if (key==='expiresOn' && !validDate(value)) fail(400,'服务到期日期无效');
    }
    const prev=isMoney?(old?.[key]==null?null:Math.round(old[key]*100)):(old?.[key] || '');
    if (!id || value!==prev) {patch[key]=value;changed=true;}
  }
  if (Object.hasOwn(body,'managerIds') || Object.hasOwn(body,'managerId')) {
    if(Object.hasOwn(body,'managerIds') && Object.hasOwn(body,'managerId')) fail(400,'运维负责人名单无效');
    const ids=Object.hasOwn(body,'managerIds')?body.managerIds:body.managerId?[body.managerId]:[];
    const previous=old?.managerIds || [];
    if(!Array.isArray(ids) || ids.length>200 || new Set(ids).size!==ids.length ||
      ids.some(value=>typeof value!=='string' || !value || value.length>200)) fail(400,'运维负责人名单无效');
    if(ids.length!==previous.length || ids.some(value=>!previous.includes(value))) {
      if(actor.role==='pm' && !pid && (id || ids.length!==1 || ids[0]!==actor.memberId)) fail(403,'独立运维的负责人由部门负责人分配');
      const findPerson=db.prepare('SELECT m.name FROM current_import c JOIN members m USING(version) WHERE m.record_id=?');
      const disabled=inactivePeople(db);
      const people=ids.map(personId=>({personId,name:findPerson.get(personId)?.name}));
      if(people.some(person=>!previous.includes(person.personId) && (!person.name || disabled.has(person.personId)))) fail(400,'请选择在职的运维负责人');
      managerId=ids[0] || null;
      patch.managerIds=ids;
      patch.owner=people.map(person=>person.name || person.personId).join('、');
      changed=true;
    }
  }
  if (!id) {
    if (!patch.name || !(patch.client || project?.client)) fail(400,'请填写服务名称和客户');
    if (!pid && actor.role==='pm') {
      if(!actor.memberId) fail(403,'未绑定成员的项目经理仅可新建所属项目的运维');
      managerId=actor.memberId;patch.owner=actor.name;
    }
  }
  if (id && !changed) return {status:200,data:{ops:old}};
  function save() {
    const key=id || 'local-service-'+randomUUID();
    if (pid) rememberProject(db,pid,body.version);
    const imported=before?.imported ?? (old?1:0);
    db.prepare(`INSERT INTO workspace_services(id,project_id,imported,manager_id,patch,revision) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET manager_id=excluded.manager_id,patch=excluded.patch,revision=excluded.revision`)
      .run(key,pid,imported,managerId,JSON.stringify(patch),(old?.revision || 0)+1);
    return {ops:serviceOwners(find.get(key))};
  }
  return id?{status:200,data:save()}:once(db,body.requestId,requestHash('service',{pid,managerId,...patch}),save);
}
module.exports={serviceSelect,serviceOwners,saveService};
