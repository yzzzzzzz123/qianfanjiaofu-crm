'use strict';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const inactive=new Set(['停用','禁用','已停用','离职','已离职','inactive','disabled']);
function getRows(db) {
  const rows=db.prepare('SELECT kind,entity_id AS id,active,revision FROM workspace_member_status ORDER BY kind,entity_id').all();
  const staff=db.prepare("SELECT record_id AS id,json_extract(record_json,'$.fields.状态') AS status FROM members m JOIN current_import c ON m.version=c.version").all();
  for (const p of staff) if (inactive.has(String(p.status || '').toLowerCase())) rows.push({kind:'person',id:p.id,active:0,revision:-1});
  return rows;
}
function overlayRoster(roster,status) {
  if (!roster) return null;
  const states=new Map(status.map(row=>[row.kind+':'+row.id,row]));
  const accounts=roster.members.map(m=>{
    const a=states.get('account:'+m.accountId),p=m.memberId?states.get('person:'+m.memberId):null;
    return {...m,directoryEnabled:m.enabled!==false,enabled:m.enabled!==false && a?.active!==0 && p?.active!==0,
      accessVersion:[a?.revision||0,p?.revision||0].join('.'),accountEnabled:a?.active!==0};
  });
  return {...roster,members:accounts};
}
function owner(actor) {if (actor?.role!=='owner' || !actor?.subject) fail(403,'成员管理仅对已登录的管理员开放');}
function inactivePeople(db) {
  return new Set(getRows(db).filter(row=>row.kind==='person' && row.active===0).map(row=>row.id));
}
function readMemberSettings(db,actor) {
  owner(actor);
  const states=new Map(getRows(db).map(r=>[r.kind+':'+r.id,r]));
  const accounts=(actor.directoryAccounts || []).filter(m=>m.role!=='developer');
  const people=db.prepare("SELECT m.record_id AS id,m.name,m.roles AS role,json_extract(m.record_json,'$.fields.状态') AS sourceStatus FROM members m JOIN current_import c ON m.version=c.version ORDER BY m.position").all();
  const peopleRows=people.map(p=>{
    const change=states.get('person:'+p.id);
    const locked=inactive.has(String(p.sourceStatus || '').toLowerCase());
    return {id:p.id,name:p.name,role:p.role,active:!locked && change?.active!==0,locked,revision:change?.revision || 0};
  });
  return {accounts:accounts.map(a=>{
    const change=states.get('account:'+a.id),person=peopleRows.find(p=>p.id===a.memberId);
    return {id:a.id,name:a.name,role:a.role,personName:person?.name || '',memberId:a.memberId || '',
      active:a.directoryEnabled && change?.active!==0,usable:a.directoryEnabled && change?.active!==0 && person?.active!==false,
      locked:!a.directoryEnabled,revision:change?.revision || 0,self:a.id===actor.subject};
  }),people:peopleRows};
}
function updateMemberStatus(db,actor,body) {
  owner(actor);
  if (!body || Object.keys(body).some(k=>!['kind','id','active','revision'].includes(k)) ||
      !['account','person'].includes(body.kind) || typeof body.id!=='string' || typeof body.active!=='boolean' || !Number.isSafeInteger(body.revision)) fail(400,'成员状态参数无效');
  const data=readMemberSettings(db,actor);
  const row=(body.kind==='person'?data.people:data.accounts).find(r=>r.id===body.id);
  if (!row) fail(404,'找不到已登记的成员');
  if (row.locked) fail(403,'此人员已在来源中停用，不能在工作台启用');
  if (row.revision!==body.revision) fail(409,'成员状态已变更，请重新读取');
  if (!body.active && (row.self || (body.kind==='person' && actor.memberId===row.id))) fail(400,'不能停用当前正在操作的管理员');
  if (row.active===body.active) return data;
  const at=new Date().toISOString(),next=row.revision+1,active=Number(body.active);
  db.prepare('INSERT INTO workspace_member_status VALUES(?,?,?,?,?,?) ON CONFLICT(kind,entity_id) DO UPDATE SET '+
    'active=excluded.active,revision=excluded.revision,edited_by=excluded.edited_by,updated_at=excluded.updated_at')
    .run(body.kind,row.id,active,next,actor.subject,at);
  db.prepare('INSERT INTO workspace_member_status_log(kind,entity_id,active,revision,actor,operator,occurred_at) VALUES(?,?,?,?,?,?,?)')
    .run(body.kind,row.id,active,next,actor.subject,actor.developerSubject || actor.subject,at);
  return readMemberSettings(db,actor);
}
function eligibleOwnerNames(db,actor) {
  if (!Array.isArray(actor.directoryAccounts) || actor.role!=='owner') return null;
  const directory=readMemberSettings(db,actor);
  const active=directory.people.filter(person=>person.active).map(person=>person.name);
  active.push(...directory.accounts.filter(account=>account.usable && !account.memberId).map(account=>account.name));
  const counts=new Map();
  for(const name of active) counts.set(name,(counts.get(name)||0)+1);
  return [...counts].filter(([name,count])=>name && count===1).map(([name])=>name);
}
function validateOwnerAssignment(db,actor,value,previous='') {
  if (typeof value!=='string') return;
  const eligible=eligibleOwnerNames(db,actor);
  if (!eligible) return;
  const names=v=>v.split(/[、,，;；\n]/).map(s=>s.trim()).filter(Boolean);
  const old=new Set(names(previous || '')),next=names(value);
  if (!next.length || next.some(n=>!old.has(n) && !eligible.includes(n))) fail(400,'请选择已启用的工作台负责人，原有历史关联可保留');
}
module.exports={getRows,overlayRoster,readMemberSettings,updateMemberStatus,eligibleOwnerNames,validateOwnerAssignment,inactivePeople};
