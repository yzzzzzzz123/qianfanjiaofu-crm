'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {LegacySync}=require('../app/lib/legacy-sync');
const {isServerRuntime}=require('../app/lib/server-runtime');
const {createNotableAdapter}=require('../app/lib/backend-adapter');
const mappings=require('../app/config/legacy-sync.json');
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
function sourceSnapshot(data,memberMap) {
  if (!data?.version) fail(503,'当前没有已导入的业务版本，不能生成写回计划');
  const split=value=>String(value || '').split(/[、，,；;\n]/).map(s=>s.trim()).filter(Boolean);
  const names=new Map(data.members.map(m=>[m.name,m.id]));
  const conflicts=[];
  function people(ids,kind,id,field) {
    const values=ids.map(k=>memberMap.get(k));
    if (values.some(p=>!p || (!p.userId && !p.unionId))) conflicts.push({kind,sourceId:id,reason:field+'有人员尚未绑定旧表可用的钉钉身份'});
    return values.filter(v=>v && (v.userId || v.unionId)).map(v=>v.unionId?{unionId:v.unionId}:{userId:v.userId});
  }
  const projects=data.projects.map(p=>({id:p.id,existingLegacy:p.sourceRow!=null,actualDays:p.actualDays,fields:{'项目名称':p.name,'客户名称':p.client,'备注':p.note,'合同状态':p.contractStatus,
    '产品金额':p.productAmount,'开发服务包金额':p.serviceAmount,'项目阶段':p.stage,'评估人天':p.estimatedDays,'关闭类型':p.closed?.type,'关闭说明':p.closed?.reason,'关闭日期':p.closed?.date,
    '负责PM':people(split(p.owner).map(n=>names.get(n)),'projects',p.id,'负责PM'),'销售':people(p.salesIds || [],'projects',p.id,'销售'),
    '开发人员':people(p.developerIds || [],'projects',p.id,'开发人员')}}));
  const link=id=>({linkedRecordIds:id?[id]:[]});
  const ops=data.ops.map(o=>({id:o.id,existingLegacy:o.sourceRow!=null,fields:{'运维标题':o.name,'客户名称':o.client,'运维负责人':people(split(o.owner).map(n=>names.get(n)),'ops',o.id,'运维负责人'),
    '项目':link(o.projectId),'运维费':o.fee,'服务器费':o.serverFee,'运维到期日':o.expiresOn,'备注':o.note}}));
  const payments=data.payments.map(p=>({id:p.id,fields:{'期次':p.stage,'项目':link(p.projectId),'应收日期':p.dueDate,'应收金额':p.due,'实际回款金额':p.received}}));
  const milestones=data.milestones.map(m=>({id:m.id,fields:{'里程碑名称':m.name,'所属项目':link(m.projectId),'状态':m.status,'计划完成':m.dueOn,'交付物':m.deliverable}}));
  return {projects,ops,payments,milestones,timesheets:[],projectionConflicts:conflicts};
}
function createWorkspaceLegacy({projectRoot,readWorkspaceSnapshot,env=process.env,serverRuntime=isServerRuntime,targetAdapter,memberMap=new Map()}) {
  const stateFile=path.join(projectRoot,'.private','data','workspace-legacy.json');
  const config={...mappings,baseId:env.LEGACY_BASE_ID || mappings.baseId,projectTable:env.LEGACY_PROJECT_TABLE || mappings.projectTable,opsTable:env.LEGACY_OPS_TABLE || mappings.opsTable};
  const real=id=>typeof id==='string' && Boolean(id.trim()) && !id.startsWith('EXAMPLE_');
  const configured=[config.baseId,config.projectTable,config.opsTable,env.DINGTALK_APP_KEY,env.DINGTALK_APP_SECRET,env.OPERATOR_UNION].every(real);
  const reason=()=>!serverRuntime()?'当前实例未开放旧表写回':env.LEGACY_SYNC_ENABLED!=='true'?'旧表写回尚未启用':!configured?'旧表目标或钉钉连接尚未配置':env.READ_ONLY!=='false'?'旧表连接处于只读状态':'';
  let engine,busy=false,operator=null;
  function check() {
    const message=reason();
    if(message) fail(403,message);
    if(!operator || operator.verifyView?.()===false) fail(403,'管理员会话已变更，请重新预览');
  }
  function readBindings() {
    let bindings={};
    try {bindings=JSON.parse(fs.readFileSync(path.join(projectRoot,'.private','legacy-bindings.json'),'utf8'));}
    catch(err) {if (err.code!=='ENOENT') fail(503,'旧表稳定标识配置无法读取');}
    if (!bindings || typeof bindings!=='object' || Array.isArray(bindings)) fail(503,'旧表稳定标识配置无效');
    return bindings;
  }
  function syncEngine() {
    if(engine) return engine;
    const target=targetAdapter || createNotableAdapter({baseId:config.baseId,operator:env.OPERATOR_UNION,appKey:env.DINGTALK_APP_KEY,appSecret:env.DINGTALK_APP_SECRET});
    const guarded={};
    for(const method of ['list','create','update']) guarded[method]=(...args)=>{check();return target[method](...args);};
    engine=new LegacySync({source:{snapshot:()=>{
      check();
      const bindings=readBindings();
      const people=new Map([...Object.entries(bindings.members || {}),...memberMap]);
      for (const m of operator.legacyIdentities || []) if (m.memberId) people.set(m.memberId,{userId:m.userId,unionId:m.unionId});
      return {...sourceSnapshot(readWorkspaceSnapshot(),people),legacyMappings:{projects:bindings.projects || {},ops:bindings.ops || {}}};
    }},target:guarded,stateFile,enabled:true,config,projectMap:{},sourceBaseId:'workspace-sqlite',allowAutomatic:()=>false});
    return engine;
  }
  return async function legacy(action,actor,body={}) {
    if (actor?.role!=='owner' || !actor?.subject) fail(403,'仅管理员可查看、确认旧表写回');
    if (action==='status') {
      const blocked=reason();
      return blocked?{enabled:false,message:blocked}:{...syncEngine().status(),message:'已启用旧表写回'};
    }
    if (!['preview','confirm'].includes(action)) fail(404,'未知的旧表操作');
    if (Object.keys(body).some(k=>action!=='confirm' || k!=='planId') ||
        (action==='confirm' && !/^[0-9a-f]{64}$/.test(body.planId || ''))) fail(400,'请先核对预览计划');
    if (busy) fail(409,'旧表操作进行中，请稍后重试');
    busy=true; operator=actor;
    try {
      check();const sync=syncEngine();
      if (action==='preview') return await sync.preview();
      return await sync.run({planId:body.planId});
    } finally {busy=false;operator=null;}
  };
}
module.exports={createWorkspaceLegacy,sourceSnapshot};
