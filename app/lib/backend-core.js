'use strict';
const crypto = require('node:crypto');
const {AppError,clone,stable,version,createLock} = require('./backend-store');
const {validatePlan} = require('./plan-validation');
const rid = r => r.recordId || r.id;
function day(value) {
  if(value===null||value===undefined||value==='') return '';
  if(typeof value==='number'||(/^\d{13}$/.test(String(value)))) {const d=new Date(Number(value)+8*3600000);return Number.isFinite(d.getTime())?d.toISOString().slice(0,10):String(value);}
  const text=String(value);if(/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const timestamp=Date.parse(text);return Number.isFinite(timestamp)?new Date(timestamp+8*3600000).toISOString().slice(0,10):text;
}
function numeric(value) {return value===null||value===undefined||value===''?null:Number(value);} 
function choice(v) { if(Array.isArray(v)) return choice(v[0]); return v && typeof v==='object' ? v.name || v.value || '' : v || ''; }
function people(v) {
  if(!v) return [];
  const a=Array.isArray(v)?v:(Array.isArray(v.value)?v.value:[v]);
  return [...new Set(a.flatMap(x => typeof x==='string'?[x]:[x?.unionId,x?.unionid,x?.userId,x?.userid,x?.id].filter(Boolean)).map(String))];
}
function links(v) {
  if(!v) return [];
  if(Array.isArray(v)) return [...new Set(v.flatMap(x=> typeof x==='string'?[x]:links(x)))];
  if(v.linkedRecordIds) return [...new Set(v.linkedRecordIds.map(String))];
  if(v.recordId || v.id) return [String(v.recordId || v.id)];
  return v.value?links(v.value):[];
}
const active = f => !['停用','禁用','已停用','离职','已离职','inactive','disabled'].includes(String(choice(f['状态'])).toLowerCase());
const forbidden = (message='无权执行此操作') => new AppError(403,'FORBIDDEN',message);
const bad = message => new AppError(400,'INVALID_INPUT',message);
function withVersion(r) { return {...clone(r),id:rid(r),recordId:rid(r),_version:version(r.fields)}; }
function safeObject(obj) {
  if(!obj || typeof obj!=='object' || Array.isArray(obj)) return false;
  for(const [k,v] of Object.entries(obj)) {
    if(['__proto__','prototype','constructor'].includes(k)) return false;
    if(v && typeof v==='object') {
      if(Array.isArray(v)) {if(v.some(x=>x && typeof x==='object' && !Array.isArray(x) && !safeObject(x))) return false;}
      else if(!safeObject(v)) return false;
    }
  }
  return true;
}
function createService({config,adapter,store,afterWrite}) {
  const t=config.tables, allowed=new Set(Object.values(t));
  const linkField = {[t.milestones]:'所属项目',[t.timesheets]:'项目',[t.risks]:'项目',[t.comms]:'项目',[t.payments]:'项目',[t.ops]:'项目'};
  const sensitive=new Set(['关闭类型','关闭说明','关闭日期','客户问题类型','客户问题说明','客户确认文件','客户确认日期','客户确认链接','负责PM']);
  const pmCreateFields=new Set(['项目名称','客户名称','负责PM','销售','开发人员','项目阶段','优先级','合同状态','备注','开始日期','计划完成','实际完成','产品金额','开发服务包金额','评估人天','人天单价','项目资料链接']);
  const emptyDefault=value=>value===null||value===undefined||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&value.length===0);
  const lock=createLock();
  function assertTable(tableId) {if(!allowed.has(tableId)) throw new AppError(404,'UNKNOWN_TABLE','未知数据表');}
  async function listRaw(tableId) {assertTable(tableId); const rows=await adapter.list(tableId); if(!Array.isArray(rows) || rows.some(r=>!rid(r)||!safeObject(r.fields))) throw new AppError(502,'UPSTREAM_INVALID_RESPONSE','数据记录格式异常'); return rows;}
  function actorView(actor) {return {userId:actor.uid,unionId:actor.uni,name:actor.name,role:actor.role};}
  async function resolveUser(identity) {
    const members=await listRaw(t.members);
    const matched=members.find(r=>{const f=r.fields;return (identity.uni && String(f['钉钉UnionId']||'')===identity.uni)||(identity.uid&&String(f['钉钉UserId']||'')===identity.uid);});
    if(matched && !active(matched.fields)) throw forbidden('该成员已停用，不能登录或继续操作');
    if(config.owners.includes(identity.uni)) return {...identity,role:'owner',name:config.demo?'演示负责人':identity.name||'部门负责人'};
    if(!matched || choice(matched.fields['角色'])!=='项目经理') throw forbidden('仅负责人及在职项目经理可以登录');
    return {...identity,uni:String(matched.fields['钉钉UnionId']||identity.uni||''),uid:String(matched.fields['钉钉UserId']||identity.uid||''),name:String(matched.fields['姓名']||identity.name||''),role:'pm'};
  }
  function visible(actor,projects) {return actor.role==='owner'?null:new Set(projects.filter(p=>people(p.fields['负责PM']).some(x=>[actor.uni,actor.uid].includes(x))).map(rid));}
  function permittedProjectIds(ids,vis) {return ids.length>0 && ids.every(id=>vis===null || vis.has(id));}
  function rowProjects(tableId,row) {return tableId===t.projects?[rid(row)]:links(row?.fields?.[linkField[tableId]]);}
  function initializeHistory(projects,actor) {
    const existing=store.get().history;
    const missing=projects.filter(r=>!existing[rid(r)]);
    if(!missing.length) return;
    store.mutate(s=>missing.forEach(r=>{s.history[rid(r)]={originalEstDays:numeric(r.fields['评估人天']),capturedAt:new Date().toISOString(),captureSource:'首次受保护读取时建立基线',entries:[]};}));
  }
  async function read(actor,tableId) {
    assertTable(tableId);
    const rows=await listRaw(tableId);
    const projects=tableId===t.projects?rows:await listRaw(t.projects);
    const vis=visible(actor,projects);
    if(tableId===t.projects) initializeHistory(projects,actor);
    const filtered=rows.filter(r=>{
      if(vis===null || tableId===t.members) return true;
      const ids=rowProjects(tableId,r);
      if(tableId===t.comms && !ids.length) return true;
      return permittedProjectIds(ids,vis);
    });
    return filtered.map(withVersion);
  }
  async function authorizeProject(actor,projectId) {
    const projects=await listRaw(t.projects);
    const project=projects.find(r=>rid(r)===projectId);
    if(!project || !permittedProjectIds([projectId],visible(actor,projects))) throw forbidden('无权访问该项目');
    return project;
  }
  function aliases(members,projects=[]) {
    const map=new Map();
    members.forEach(r=>{const f=r.fields, canonical=String(f['钉钉UnionId']||f['钉钉UserId']||rid(r)); [f['钉钉UnionId'],f['钉钉UserId'],rid(r)].filter(Boolean).forEach(id=>map.set(String(id),canonical));});
    // 旧项目已关联的销售/开发不一定在成员表，仅纳入人员目录，不授予登录资格。
    projects.forEach(project=>['负责PM','销售','开发人员'].forEach(field=>{
      const value=project.fields[field];const refs=Array.isArray(value)?value:(value?.value&&Array.isArray(value.value)?value.value:(value?[value]:[]));
      refs.forEach(ref=>{const ids=people([ref]);if(!ids.length) return;const canonical=ids.map(id=>map.get(id)).find(Boolean)||ids[0];ids.forEach(id=>map.set(id,canonical));});
    }));
    return map;
  }
  function comparable(field,value,aliasMap) {
    if(['项目','所属项目'].includes(field)) return links(value).sort();
    if(['负责PM','销售','开发人员','负责人','填报人','责任人','沟通人','运维负责人'].includes(field)) return [...new Set(people(value).map(x=>aliasMap.get(x)||x))].sort();
    if(['角色','状态','项目阶段','优先级','来源','期次','类型','概率','影响','工作类型','关闭类型','客户问题类型','合同状态'].includes(field)) return choice(value);
    if(['评估人天','人天单价','工时数','产品金额','开发服务包金额','应收金额','实际回款金额','运维费','服务器费'].includes(field)) return numeric(value);
    if(/日期|计划完成|实际完成|计划开始|运维到期日/.test(field)) {
      return day(value);
    }
    return value ?? '';
  }
  function patchMatches(fields,patch,aliasMap) {return Object.entries(patch).every(([k,v])=>stable(comparable(k,fields[k],aliasMap))===stable(comparable(k,v,aliasMap)));}
  async function verifyWrite(tableId,kind,requested,before,aliasMap) {
    const beforeIds=new Set(before.map(rid));
    for(const delay of config.verifyDelays) {
      if(delay) await new Promise(resolve=>setTimeout(resolve,delay));
      let rows;
      try {rows=await listRaw(tableId);} catch(err) {if(delay===config.verifyDelays.at(-1)) throw err;continue;}
      if(kind==='delete' && requested.every(id=>!rows.some(r=>rid(r)===id))) return [];
      if(kind==='update') {
        const found=requested.map(req=>rows.find(r=>rid(r)===req.id));
        if(found.every((r,i)=>r&&patchMatches(r.fields,requested[i].fields,aliasMap))) return found;
      }
      if(kind==='create') {
        const available=rows.filter(r=>!beforeIds.has(rid(r))),found=[];
        for(const req of requested) {const idx=available.findIndex(r=>patchMatches(r.fields,req.fields,aliasMap));if(idx<0) break;found.push(available.splice(idx,1)[0]);}
        if(found.length===requested.length) return found;
      }
    }
    throw new AppError(504,'WRITE_UNVERIFIED','写入请求已提交，但回读尚未确认，请刷新核对后再操作，勿重复新增',{writeOutcomeUnknown:true});
  }
  async function write(actor,tableId,kind,body) {
    return lock(()=>writeUnlocked(actor,tableId,kind,body));
  }
  // 仅供同一 service 的内部服务在已持有 lock 时调用；HTTP 路由始终走 write。
  async function writeUnlocked(actor,tableId,kind,body) {
      assertTable(tableId);
      if(config.readOnly) throw forbidden('系统处于只读模式');
      if(!['owner','pm'].includes(actor.role)) throw forbidden();
      if(!['create','update','delete'].includes(kind)) throw bad('不支持的写操作');
      if(!safeObject(body)) throw bad('请求数据格式不正确');
      let requested=kind==='delete'?body.recordIds:body.records;
      if(!Array.isArray(requested)||requested.length<1||requested.length>100) throw bad('每次须提交 1 至 100 条记录');
      requested=clone(requested);
      if(kind!=='delete' && requested.some(r=>!safeObject(r)||!safeObject(r.fields)||!Object.keys(r.fields).length)) throw bad('记录字段不能为空');
      if(kind==='delete' && requested.some(id=>typeof id!=='string')) throw bad('记录编号格式错误');
      const ids=kind==='delete'?requested:requested.map(r=>r.id);
      if(kind!=='create' && (ids.some(id=>!id)||new Set(ids).size!==ids.length)) throw bad('记录编号缺失或重复');
      const before=await listRaw(tableId),projects=tableId===t.projects?before:await listRaw(t.projects),members=tableId===t.members?before:await listRaw(t.members);
      const vis=visible(actor,projects),aliasMap=aliases(members,projects);
      const current=new Map(before.map(r=>[rid(r),r]));
      if(kind!=='create') {
        const conflicts={};
        for(let i=0;i<ids.length;i++) {
          const row=current.get(ids[i]);
          if(!row) throw new AppError(404,'NOT_FOUND','记录不存在或已删除');
          const supplied=kind==='delete'?body.versions?.[ids[i]]:requested[i].version;
          if(typeof supplied!=='string'||!supplied) throw bad('修改和删除必须带读取时的记录版本');
          if(supplied!==version(row.fields)) conflicts[ids[i]]=version(row.fields);
        }
        if(Object.keys(conflicts).length) throw new AppError(409,'VERSION_CONFLICT','数据已被其他人修改，请刷新并核对差异后重新保存',{currentVersions:conflicts});
      }
      if(actor.role==='pm') {
        if(kind==='delete'||tableId===t.members) throw forbidden('项目经理不能执行此操作');
        for(const req of requested) {
          if(tableId===t.projects&&kind==='create') {
            // 兼容旧表单发送的空敏感默认值；不允许借建项写入定责、确认材料或关闭状态。
            for(const key of Object.keys(req.fields)) {
              if(sensitive.has(key)&&key!=='负责PM'&&emptyDefault(req.fields[key])) delete req.fields[key];
              else if(!pmCreateFields.has(key)) throw forbidden('项目经理新建项目不能填写敏感或未授权字段：'+key);
            }
            const actorIds=[actor.uni,actor.uid].filter(Boolean).map(String);
            const canonicalActor=new Set(actorIds.map(id=>aliasMap.get(id)||id));
            if(!actorIds.length||canonicalActor.size!==1) throw forbidden('项目经理身份无法确定，不能新建项目');
            if(Object.hasOwn(req.fields,'负责PM')&&!emptyDefault(req.fields['负责PM'])) {
              const assigned=people(req.fields['负责PM']);
              const assignedPeople=new Set(assigned.map(id=>aliasMap.get(id)||id));
              if(!assigned.length||assignedPeople.size!==1||[...assignedPeople][0]!==[...canonicalActor][0]) throw forbidden('项目经理只能为自己新建项目，不能指定其他负责人或多人');
            }
            // 所有客户端身份格式都归一为当前登录者，移除传入的昵称和额外属性。
            req.fields['负责PM']=actor.uni?[{unionId:String(actor.uni)}]:[{userId:String(actor.uid)}];
            continue;
          }
          if(Object.keys(req.fields).some(k=>sensitive.has(k))) throw forbidden('项目经理不能修改负责人或敏感字段');
          if(tableId===t.projects) {if(!vis.has(req.id)) throw forbidden('只能修改自己负责的项目');continue;}
          const lf=linkField[tableId],old=kind==='update'?current.get(req.id):null;
          const oldIds=old?links(old.fields[lf]):[];
          const merged={...(old?.fields||{}),...req.fields},newIds=links(merged[lf]);
          if(old && tableId===t.comms && !oldIds.length) {
            if(Object.keys(req.fields).some(k=>k!==lf) || !permittedProjectIds(newIds,vis)) throw forbidden('待复核沟通只能一次认领到自己负责的项目');
          } else if(old && !permittedProjectIds(oldIds,vis)) throw forbidden('只能修改自己项目下的记录');
          if(!permittedProjectIds(newIds,vis)) throw forbidden('所有关联项目都必须属于自己');
        }
      }
      const changes=kind==='delete'?requested.map(id=>({id,before:clone(current.get(id).fields),after:null})):requested.map(req=>({id:req.id||null,before:kind==='update'?clone(current.get(req.id).fields):null,after:{...(kind==='update'?clone(current.get(req.id).fields):{}),...clone(req.fields)}}));
      // Archive is a read-only boundary for both the project and every linked record.
      // Check the whole batch before any adapter call; moving a record must protect both ends.
      const closedProjectIds=new Set(projects.filter(p=>choice(p.fields['关闭类型'])).map(rid));
      const archiveFields=new Set(['关闭类型','关闭说明','关闭日期']);
      for(let i=0;i<changes.length;i++) {
        const change=changes[i];
        if(tableId===t.projects&&change.before&&closedProjectIds.has(change.id)) {
          const fields=kind==='update'?requested[i].fields:null;
          const reopening=actor.role==='owner'&&fields&&Object.hasOwn(fields,'关闭类型')&&
            Object.keys(fields).every(key=>archiveFields.has(key))&&
            [...archiveFields].every(key=>emptyDefault(change.after[key]));
          if(!reopening) throw new AppError(403,'PROJECT_CLOSED','已关闭留档项目只供查看；请先由负责人单独重新打开项目后再修改');
        } else if(linkField[tableId]) {
          const related=[...links(change.before?.[linkField[tableId]]),...links(change.after?.[linkField[tableId]])];
          if(related.some(id=>closedProjectIds.has(id))) throw new AppError(403,'PROJECT_CLOSED','已关闭留档项目的关联记录只供查看；请先由负责人重新打开项目后再修改');
        }
      }
      // The service lock makes conversion uniqueness apply across concurrent requests.
      const riskSources=new Set();
      const sourceComms=tableId===t.risks&&kind!=='delete'&&changes.some(c=>c.after?.['来源沟通ID'])?await listRaw(t.comms):[];
      const reasonById=new Map();
      for(let i=0;i<changes.length;i++) {
        const change=changes[i],req=requested[i];
        if(!change.after) continue;
        const f=change.after;
        for(const field of ['产品金额','开发服务包金额','首付款','上线款','尾款','应收金额','实际回款金额','运维费','服务器费']) {
          const value=f[field];
          if(value!==null&&value!==undefined&&value!==''&&(typeof value==='boolean'||!Number.isFinite(Number(value))||Number(value)<0)) throw bad(field+'必须是非负有限数字，未知金额请留空');
        }
        for(const field of ['项目资料链接','客户确认链接','听记链接']) {
          if(Object.hasOwn(req.fields,field)&&f[field]!==null&&f[field]!==undefined&&f[field]!=='') {
            const value=typeof f[field]==='string'?f[field].trim():f[field]?.url;
            let parsed;try{parsed=new URL(value);}catch(_){throw bad(field+'必须是有效的 http 或 https 网址');}
            if(!['http:','https:'].includes(parsed.protocol)) throw bad(field+'只允许 http 或 https 网址');
            if(typeof f[field]==='string') req.fields[field]=f[field]=value;
          }
        }
        if(tableId!==t.projects&&tableId!==t.members) {
          const linked=links(f[linkField[tableId]]);
          if(linked.some(id=>!projects.some(p=>rid(p)===id))) throw bad('关联项目不存在');
          if(!linked.length&&tableId!==t.comms) throw bad('必须关联项目');
        }
        if(tableId===t.risks) {
          const source=String(f['来源沟通ID']||'').trim(),previous=String(change.before?.['来源沟通ID']||'').trim();
          if(previous&&(source!==previous||stable(links(change.before['项目']).sort())!==stable(links(f['项目']).sort()))) throw bad('已转换风险的来源沟通和所属项目不能更改');
          if(source) {
            if(typeof f['来源沟通ID']!=='string') throw bad('来源沟通ID格式错误');
            if(!previous) {
              const comm=sourceComms.find(c=>rid(c)===source),projectIds=links(f['项目']);
              if(!comm||projectIds.length!==1||stable(links(comm.fields['项目']).sort())!==stable(projectIds.sort())) throw bad('来源沟通不存在或与风险项目不一致');
            }
            if(riskSources.has(source)||before.some(r=>rid(r)!==change.id&&String(r.fields['来源沟通ID']||'').trim()===source)) throw new AppError(409,'RISK_ALREADY_CONVERTED','这条沟通已转为项目风险，请刷新查看已有记录，勿重复新增');
            riskSources.add(source);
            req.fields['来源沟通ID']=f['来源沟通ID']=source;
          }
          if(kind==='create'&&source) {
            const assigned=[...new Set(people(f['责任人']).map(id=>aliasMap.get(id)||id))];
            if(!String(f['风险描述']||'').trim()||!['进度','资源','技术','客户','商务'].includes(choice(f['类型']))||!['高','中','低'].includes(choice(f['概率']))||!['高','中','低'].includes(choice(f['影响']))||assigned.length!==1||!people(f['责任人']).every(id=>aliasMap.has(id))) throw bad('请确认风险说明、类别、发生概率、影响程度和有效责任人');
          }
        }
        if(tableId===t.projects) {
          for(const name of ['项目名称','客户名称']) {
            if(kind==='create'||Object.hasOwn(req.fields,name)) {
              if(typeof f[name]!=='string'||!f[name].trim()) throw bad(name+'不能为空');
              req.fields[name]=f[name]=f[name].trim();
            }
          }
          validatePlan({type:'project',fields:f,patch:req.fields,create:kind==='create',normalizeDate:day,choice});
          const pmCanonical=[...new Set(people(f['负责PM']).map(x=>aliasMap.get(x)||x))];
          if(pmCanonical.length>1) throw bad('一个项目只允许一位负责项目经理');
          for(const field of ['评估人天','人天单价']) if(f[field]!==undefined&&(!Number.isFinite(Number(f[field]))||Number(f[field])<0)) throw bad(field+'必须是非负数字');
          if(f['客户确认文件']!==undefined && !Array.isArray(f['客户确认文件'])) throw bad('客户确认文件须使用附件数组，网址请填写客户确认链接');
          if(change.before&&numeric(change.before['评估人天'])!==numeric(f['评估人天'])) {
            if(typeof req.budgetReason!=='string'||!req.budgetReason.trim()) throw bad('调整评估人天必须填写调整原因');
            reasonById.set(change.id,req.budgetReason.trim());
          }
          for(const field of ['负责PM','销售','开发人员']) {
            if(Object.hasOwn(req.fields,field)) {
              const assigned=people(f[field]);
              if(assigned.some(id=>!aliasMap.has(id))) throw bad(field+'包含未知人员，请先由负责人登记成员');
              if(field==='开发人员'&&assigned.some(id=>members.some(m=>String(choice(m.fields['角色'])).includes('销售')&&people([{unionId:m.fields['钉钉UnionId'],userId:m.fields['钉钉UserId'],id:rid(m)}]).includes(id)))) throw bad('销售成员不能列为开发投入人员');
              if(field==='负责PM'&&assigned.some(id=>!members.some(m=>active(m.fields)&&choice(m.fields['角色'])==='项目经理'&&[m.fields['钉钉UnionId'],m.fields['钉钉UserId'],rid(m)].includes(id)))) throw bad('负责PM必须是在职项目经理');
            }
          }
        }
        if(tableId===t.milestones) {
          const projectIds=links(f['所属项目']);
          if(projectIds.length!==1) throw bad('每个阶段必须且只能关联一个项目');
          const project=projects.find(p=>rid(p)===projectIds[0]);
          validatePlan({type:'milestone',fields:f,patch:req.fields,create:kind==='create',project:project.fields,normalizeDate:day,choice});
        }
        if(tableId===t.timesheets) {
          const hours=Number(f['工时数']);
          if(!Number.isFinite(hours)||hours<=0||hours>24) throw bad('工时须大于 0 且不超过 24 小时');
          const date=day(f['日期']);
          if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date) throw bad('工时日期无效');
          const projectIds=links(f['项目']);if(projectIds.length!==1) throw bad('每条工时必须关联一个项目');
          const person=[...new Set(people(f['填报人']).map(x=>aliasMap.get(x)||x))];if(person.length!==1) throw bad('每条工时必须选择一位实际投入人员');
          const project=projects.find(p=>rid(p)===projectIds[0]);
          const pmPeople=new Set(people(project.fields['负责PM']).map(x=>aliasMap.get(x)||x));
          const devPeople=new Set(people(project.fields['开发人员']).map(x=>aliasMap.get(x)||x));
          const currentRole=pmPeople.has(person[0])?'项目经理':devPeople.has(person[0])?'开发':'';
          const oldPerson=change.before?[...new Set(people(change.before['填报人']).map(x=>aliasMap.get(x)||x))]:[];
          const sameAssignment=change.before&&stable(oldPerson)===stable(person)&&stable(links(change.before['项目']))===stable(projectIds);
          const historicalRole=sameAssignment&&['项目经理','开发'].includes(change.before['投入角色'])?change.before['投入角色']:'';
          const annotationOnly=change.before&&Object.keys(req.fields).every(k=>['工作内容','录入人ID','录入人姓名','投入角色'].includes(k));
          const registered=members.filter(m=>aliasMap.get(String(m.fields['钉钉UnionId']||m.fields['钉钉UserId']||rid(m)))===person[0]);
          const knownPerson=[...aliasMap.values()].includes(person[0]);
          const memberActive=knownPerson&&registered.every(m=>active(m.fields)&&!String(choice(m.fields['角色'])).includes('销售'));
          if((!currentRole||!memberActive)&&!(historicalRole&&annotationOnly)) throw bad('工时投入人员必须是在职项目经理或关联开发人员；历史人员移出后只允许修改工作内容');
          const recordedRole=historicalRole||currentRole;
          // 投入角色是历史快照；实际人/项目不变时保留，客户端不得伪造。
          req.fields['投入角色']=recordedRole;f['投入角色']=recordedRole;
          // 录入人取自已验证的登录身份，客户端传入值一律覆盖。
          req.fields['录入人ID']=change.before?.['录入人ID']||actor.uni||actor.uid;req.fields['录入人姓名']=change.before?.['录入人姓名']||actor.name;
          f['录入人ID']=req.fields['录入人ID'];f['录入人姓名']=req.fields['录入人姓名'];
        }
      }
      if(tableId===t.timesheets&&kind!=='delete') {
        const future=before.filter(r=>!ids.includes(rid(r))).map(r=>r.fields).concat(changes.map(c=>c.after));
        const totals=new Map();
        future.forEach(f=>{const who=[...new Set(people(f['填报人']).map(x=>aliasMap.get(x)||x))][0];const key=who+'|'+day(f['日期']);totals.set(key,(totals.get(key)||0)+Number(f['工时数']||0));});
        for(const c of changes) {const who=[...new Set(people(c.after['填报人']).map(x=>aliasMap.get(x)||x))][0];if(totals.get(who+'|'+day(c.after['日期']))>24+1e-9) throw bad('同一人员同一天的总工时不能超过 24 小时');}
      }
      if(tableId===t.projects) initializeHistory(before,actor);
      const operationId=crypto.randomUUID(),at=new Date().toISOString();
      const projectIds=[...new Set(changes.flatMap(c=>tableId===t.projects?(c.id?[c.id]:[]):[...links(c.before?.[linkField[tableId]]),...links(c.after?.[linkField[tableId]])]))];
      store.mutate(s=>s.audit.push({id:operationId,at,actor:actorView(actor),tableId,kind,status:'pending',projectIds,changes:clone(changes),budgetReasons:Object.fromEntries(reasonById)}));
      let verified,acknowledged=false;
      try {
        if(kind==='delete') await adapter.delete(tableId,requested);
        else await adapter[kind](tableId,requested.map(r=>({...((kind==='update')?{id:r.id}:{}),fields:r.fields})));
        acknowledged=true;
        verified=await verifyWrite(tableId,kind,requested,before,aliasMap);
      } catch(error) {
        if(acknowledged || ['UPSTREAM_UNAVAILABLE','UPSTREAM_INVALID_RESPONSE'].includes(error.code)) {
          error=new AppError(504,'WRITE_UNVERIFIED','写入结果尚未确认，请刷新核对后再操作，勿重复新增',{writeOutcomeUnknown:true,operationId});
        }
        try {store.mutate(s=>{const a=s.audit.find(x=>x.id===operationId);a.status=error.details?.writeOutcomeUnknown?'unverified':'failed';a.errorCode=error.code||'WRITE_FAILED';});} catch(_) {}
        if(error.details) error.details.operationId=operationId;
        throw error;
      }
      if(kind!=='delete') verified.forEach((r,i)=>{changes[i].id=rid(r);changes[i].after=clone(r.fields);});
      const finalProjectIds=[...new Set(changes.flatMap(c=>tableId===t.projects?[c.id]:[...links(c.before?.[linkField[tableId]]),...links(c.after?.[linkField[tableId]])]))];
      let warning,auditPending=false;
      try {store.mutate(s=>{
        const a=s.audit.find(x=>x.id===operationId);Object.assign(a,{status:'committed',changes:clone(changes),projectIds:finalProjectIds,committedAt:new Date().toISOString()});
        if(tableId===t.projects) changes.forEach(c=>{
          if(!s.history[c.id]&&c.after) s.history[c.id]={originalEstDays:numeric(c.after['评估人天']),capturedAt:at,captureSource:'系统新建项目时建立基线',entries:[]};
          if(reasonById.has(c.id)) s.history[c.id].entries.push({date:at,actor:actorView(actor),from:numeric(c.before['评估人天']),to:numeric(c.after['评估人天']),reason:reasonById.get(c.id),operationId});
        });
      });} catch(_) {auditPending=true;warning='业务数据已保存，审计完成状态暂未落盘，请联系负责人处理';}
      if(afterWrite) {try {await afterWrite({actor:actorView(actor),tableId,kind,changes:clone(changes),operationId});}catch(_){warning=warning?warning+'；旧表同步也待处理':'业务数据已保存，旧表同步待处理';try{store.mutate(s=>{s.audit.find(x=>x.id===operationId).replicationState='pending';});}catch(_){}}}
      return {operationId,...(auditPending?{auditPending:true}:{}),...(warning?{warning}:{}),...(kind==='delete'?{deleted:requested}:{records:verified.map(withVersion)})};
  }
  async function audit(actor,projectId) {
    let entries=store.get().audit;
    if(projectId) {if(actor.role!=='owner'||!entries.some(e=>e.projectIds.includes(projectId))) await authorizeProject(actor,projectId);entries=entries.filter(e=>e.projectIds.includes(projectId));}
    else if(actor.role!=='owner') {const vis=visible(actor,await listRaw(t.projects));entries=entries.filter(e=>e.projectIds.length&&e.projectIds.every(id=>vis.has(id)));}
    return {entries:entries.slice().reverse()};
  }
  async function history(actor,id) {const stored=store.get().history[id];if(actor.role==='owner'&&stored) return clone(stored);const project=await authorizeProject(actor,id);initializeHistory([project],actor);return clone(store.get().history[id]);}
  function settings() {const settings=store.get().settings;return {settings,version:version(settings)};}
  async function updateSettings(actor,body) {return lock(async()=>{
    if(actor.role!=='owner') throw forbidden('仅负责人可以修改设置');if(config.readOnly) throw forbidden('系统处于只读模式');
    const current=settings();if(body.version!==current.version) throw new AppError(409,'VERSION_CONFLICT','设置已被修改，请刷新后重试');
    if(!safeObject(body.settings)||!safeObject(body.settings.weights)) throw bad('设置格式错误');
    const allowedWeights=['progress','cost','risk','customer','business'];
    const weights=body.settings.weights;
    if(Object.keys(weights).length!==5||allowedWeights.some(k=>!Number.isFinite(weights[k])||weights[k]<0)||Math.abs(Object.values(weights).reduce((a,b)=>a+b,0)-100)>0.0001) throw bad('五项健康度权重必须非负且合计为 100');
    store.mutate(s=>{const before=clone(s.settings);s.settings={weights:clone(weights)};s.audit.push({id:crypto.randomUUID(),at:new Date().toISOString(),actor:actorView(actor),tableId:'settings',kind:'update',status:'committed',projectIds:[],changes:[{id:'settings',before,after:clone(s.settings)}]});});return settings();
  });}
  return {read,write,writeUnlocked,audit,history,settings,updateSettings,resolveUser,authorizeProject,listRaw,lock,actorView};
}
module.exports = {createService,people,links,choice,active,rid,withVersion,day,numeric};
