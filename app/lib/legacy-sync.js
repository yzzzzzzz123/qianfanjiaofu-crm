'use strict';
// 新系统为唯一维护入口；旧表保留原记录和专有列，仅更新明确映射的字段。
const fs = require('node:fs');
const path = require('node:path');
const {isServerRuntime} = require('./server-runtime');
const crypto = require('node:crypto');
const DEFAULT = require('../config/legacy-sync.json');
const INITIAL_PROJECT_MAP = require('../config/legacy-project-map.json');
const clone = v => JSON.parse(JSON.stringify(v));
const idOf = r => r.recordId || r.id;
const field = r => r.fields || {};
const select = v => typeof v === 'string' ? v : v?.name || '';
const n = v => {if(v===null||v===undefined||(typeof v==='string'&&!v.trim()))return null;const value=Number(v);if(!Number.isFinite(value))throw syncError('旧表投影包含无效数值，请核对源数据','LEGACY_SYNC_INVALID_SOURCE',422);return value;};
const links = v => Array.isArray(v) ? v.map(x=>typeof x==='string'?x:x.recordId||x.id).filter(Boolean) : v?.linkedRecordIds || [];
const people = v => Array.isArray(v) ? v.map(p=>p.unionId?{unionId:p.unionId}:p.userId?{userId:p.userId}:null).filter(Boolean) : [];
const day = v => {if(v==null||v==='')return null;if(typeof v==='number'||(typeof v==='string'&&/[T ].*(?:Z|[+-]\d{2}:\d{2})$/.test(v))){const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}):null;}return typeof v==='string'?v.slice(0,10):null;};
function canonical(v) { if(Array.isArray(v)) return '['+v.map(canonical).sort().join(',')+']'; if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';return JSON.stringify(v??null); }
function hash(v){return crypto.createHash('sha256').update(canonical(v)).digest('hex');}
function norm(v) {if(v==null||v==='')return null;if(Array.isArray(v)){if(!v.length)return null;return v.map(x=>x&&typeof x==='object'&&x.unionId?{unionId:String(x.unionId)}:x&&typeof x==='object'&&x.userId?{userId:String(x.userId)}:x&&typeof x==='object'&&x.name?x.name:norm(x)).sort((a,b)=>canonical(a).localeCompare(canonical(b)));}if(v&&typeof v==='object'&&v.name)return v.name;return v;}
const NUMERIC_FIELDS=new Set(['产品金额','开发&服务包金额','首付款','上线款','尾款','新系统评估人天','新系统实际人天','新系统应收金额','新系统已收金额','新系统未收金额','运维费','服务器费']);
function normalizeField(k,v){if(/日期$/.test(k))return day(v);if(NUMERIC_FIELDS.has(k)){if(v==null||v==='')return null;const num=Number(v);return Number.isFinite(num)?num:v;}return norm(v);}
function syncError(message,code='LEGACY_SYNC_CONFLICT',status=409){const error=new Error(message);error.code=code;error.status=status;return error;}
function sameFields(actual, expected){ return Object.keys(expected).every(k=>canonical(normalizeField(k,actual[k]))===canonical(normalizeField(k,expected[k]))); }
function projectProjection(project, data, now) {
  const f=field(project), id=idOf(project);
  const pays=(data.payments||[]).filter(r=>links(field(r)['项目']).includes(id));
  const ms=(data.milestones||[]).filter(r=>links(field(r)['所属项目']).includes(id)).sort((a,b)=>(day(field(a)['计划完成'])||'9999').localeCompare(day(field(b)['计划完成'])||'9999')||idOf(a).localeCompare(idOf(b)));
  // 成员有双重角色时，只要承担开发或PM就可计入；销售专属身份不计。
  const allowed=new Set([...people(f['负责PM']),...people(f['开发人员'])].flatMap(x=>[x.unionId,x.userId].filter(Boolean)));
  const ts=(data.timesheets||[]).filter(r=>links(field(r)['项目']).includes(id)&&(['项目经理','开发'].includes(field(r)['投入角色'])||(!field(r)['投入角色']&&people(field(r)['填报人']).some(x=>allowed.has(x.unionId||x.userId))))&&select(field(r)['状态'])!=='草稿');
  // 无计划或字段未核实均为未知；已填的零值才是真正的零。
  const knownSum=(rows,key)=>{if(!rows.length)return null;const values=rows.map(row=>n(field(row)[key]));return values.some(value=>value===null)?null:values.reduce((sum,value)=>sum+value,0);};
  const ar=knownSum(pays,'应收金额'),got=knownSum(pays,'实际回款金额');
  const knownPayments=ar!==null&&got!==null;
  const outstanding=knownPayments?pays.reduce((sum,row)=>sum+Math.max(0,n(field(row)['应收金额'])-n(field(row)['实际回款金额'])),0):null;
  const sumStage=stage=>knownSum(pays.filter(row=>select(field(row)['期次'])===stage),'应收金额');
  const stages=['首付款','上线款','尾款'];
  const legacyPlan=pays.some(row=>stages.includes(select(field(row)['期次'])));
  const paid=knownPayments?stages.filter(stage=>{const rows=pays.filter(row=>select(field(row)['期次'])===stage);return rows.length&&knownSum(rows,'应收金额')>0&&rows.every(row=>n(field(row)['实际回款金额'])>=n(field(row)['应收金额']));}):[];
  const hours=knownSum(ts,'工时数');
  const lines=ms.map(r=>{const x=field(r);return [x['里程碑名称'],day(x['计划完成'])||'未定日期',select(x['状态']),x['交付物']].filter(Boolean).join('｜');});
  const payLines=pays.map(r=>{const x=field(r);return `${select(x['期次'])||'期次待核实'} 应收${n(x['应收金额'])??'待核实'} 已收${n(x['实际回款金额'])??'待核实'} 应收日${day(x['应收日期'])||'未定'}`;});
  const limitText=a=>{const t=a.join('\n');return t.length<=950?t:t.slice(0,900)+'\n（明细较多，完整记录以新系统为准）';};
  const out={
    '新系统项目ID':id,'项目名称':f['项目名称']||'','客户名称':f['客户名称']||'',
    'PM/交付人员':people(f['负责PM']),'开发人员':people(f['开发人员']),'销售人员':people(f['销售']),
    '产品金额':n(f['产品金额']),'开发&服务包金额':n(f['开发服务包金额']),
    '首付款':sumStage('首付款'),'上线款':sumStage('上线款'),'尾款':sumStage('尾款'),
    '已回款情况':knownPayments&&legacyPlan?(paid.length?paid:['全部未回']):[],
    '新系统阶段':select(f['项目阶段']),'新系统合同状态':select(f['合同状态']),
    '新系统评估人天':n(f['评估人天']),
    '新系统实际人天':Object.hasOwn(project,'actualDays')?n(project.actualDays):hours===null?null:Math.round(hours/8*10000)/10000,
    '新系统应收金额':ar,'新系统已收金额':got,'新系统未收金额':outstanding,
    '新系统归档状态':select(f['关闭类型'])?'已关闭':'正常',
    '新系统关闭说明':[select(f['关闭类型']),f['关闭说明'],day(f['关闭日期'])].filter(Boolean).join('｜'),
    '新系统回款明细':pays.length?limitText(payLines):'暂无回款计划，待核实','新系统里程碑明细':limitText(lines),'新系统同步时间':now,
    '备注':f['备注']||''
  };
  // 已关闭与正常完结不同，原状态列仅用于兼容；归档以新增明确状态列为准。
  out['项目是否已完结']=select(f['项目阶段'])==='已结项'?'已完结':select(f['项目阶段'])==='运维中'?'运维中':'进行中';
  ['一','二','三','四'].forEach((x,i)=>out['项目阶段'+x]=lines[i]||'');
  return out;
}
function opsProjection(record, projects, now){const f=field(record),pid=links(f['项目'])[0]||'',p=projects.find(x=>idOf(x)===pid),pf=field(p||{});return {'新系统运维ID':idOf(record),'新系统项目ID':pid,'客户名称':f['客户名称']||'','项目名称':f['运维标题']||'','运维费':n(f['运维费']),'服务器费':n(f['服务器费']),'到期日期':day(f['运维到期日']),'备注':f['备注']||'','PM':people(f['运维负责人']),'开发':people(pf['开发人员']),'销售人员':people(pf['销售']),'新系统归档状态':select(pf['关闭类型'])?'项目已关闭':'正常','新系统同步时间':now};}
function relevant(f){const out={...f};delete out['新系统同步时间'];return out;}
class LegacySync {
  constructor({source,target,stateFile,enabled=false,readOnly=false,sourceBaseId='',config=DEFAULT,clock=()=>new Date().toISOString(),allowAutomatic=isServerRuntime,projectMap=INITIAL_PROJECT_MAP}) {
    this.allowAutomatic=allowAutomatic;
    this.source=source;this.target=target;this.config=config;this.enabled=enabled;this.readOnly=readOnly;this.clock=clock;this.stateFile=stateFile;this.running=null;this.previewing=false;this.lockToken=null;
    this.scope={sourceBaseId,targetBaseId:config.baseId||'',sourceTables:config.sourceTables,projectTable:config.projectTable,opsTable:config.opsTable};
    this.state={scope:this.scope,initialized:false,dirty:true,generation:0,lastRun:null,lastError:null,mappings:{projects:Object.fromEntries(Object.entries(projectMap).map(([oldId,newId])=>[newId,oldId])),ops:{}},baselines:{},pending:{},lastPlan:null};
    this.reload();
  }
  reload(){
    if(!this.stateFile||!fs.existsSync(this.stateFile))return;
    const saved=JSON.parse(fs.readFileSync(this.stateFile,'utf8'));
    if(!saved||!saved.mappings?.projects||!saved.mappings?.ops||!saved.pending||!saved.baselines)throw syncError('旧表同步状态文件损坏，请从备份恢复','LEGACY_SYNC_STATE_INVALID');
    if(saved.scope&&canonical(saved.scope)!==canonical(this.scope))throw syncError('旧表同步状态属于其他来源或目标，请使用独立状态目录','LEGACY_SYNC_SCOPE_MISMATCH');
    // 旧状态没有范围信息时不猜测归属；只允许尚未同步且无未决操作的初始状态。
    if(!saved.scope&&(saved.initialized||Object.keys(saved.pending).length))throw syncError('旧同步状态未绑定数据范围，请人工核对并迁移','LEGACY_SYNC_SCOPE_REQUIRED');
    this.state={...saved,scope:this.scope};
  }
  save(){
    if(!this.stateFile)return;
    fs.mkdirSync(path.dirname(this.stateFile),{recursive:true});
    const tmp=this.stateFile+'.tmp-'+process.pid+'-'+crypto.randomUUID();let fd;
    try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(this.state,null,2));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,this.stateFile);}
    finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  }
  acquireLock(){
    if(!this.stateFile)return;
    fs.mkdirSync(path.dirname(this.stateFile),{recursive:true});const file=this.stateFile+'.lock';
    try{const fd=fs.openSync(file,'wx',0o600);this.lockToken=crypto.randomUUID();try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token:this.lockToken}));}finally{fs.closeSync(fd);}return;}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      let lock;try{lock=JSON.parse(fs.readFileSync(file,'utf8'));}catch(_){throw syncError('同步锁待核对，不启动第二个写入进程','LEGACY_SYNC_BUSY');}
      let alive=true;try{process.kill(lock.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}
      // 不自动删除孤立锁：两个重启实例同时抢占会造成检查与删除之间的竞态。
      if(!alive)throw syncError('发现已退出进程的同步锁；确认无其他同步进程后由维护人员清理该锁文件','LEGACY_SYNC_LOCK_STALE');
      throw syncError('已有同步进程运行，请稍后重试','LEGACY_SYNC_BUSY');
    }
  }
  releaseLock(){
    if(!this.stateFile||!this.lockToken)return;
    const file=this.stateFile+'.lock';try{const lock=JSON.parse(fs.readFileSync(file,'utf8'));if(lock.token===this.lockToken)fs.unlinkSync(file);}finally{this.lockToken=null;}
  }
  markDirty(){
    const ownLock=Boolean(this.lockToken);if(!ownLock){this.acquireLock();try{this.reload();}catch(e){this.releaseLock();throw e;}}
    try{this.state.dirty=true;this.state.generation++;this.save();}finally{if(!ownLock)this.releaseLock();}
  }
  status(){return {enabled:this.enabled,readOnly:this.readOnly,initialized:this.state.initialized,pending:this.state.dirty,lastRun:this.state.lastRun,lastError:this.state.lastError,uncertain:Object.keys(this.state.pending).length};}
  async load(){const data=this.source.snapshot?await this.source.snapshot():{};if(!this.source.snapshot)for(const [k,t]of Object.entries(this.config.sourceTables))data[k]=await this.source.list(t);const target={projects:await this.target.list(this.config.projectTable),ops:await this.target.list(this.config.opsTable)};return {data,target};}
  keyField(kind){return kind==='projects'?'新系统项目ID':'新系统运维ID';}
  projectionKeys(kind){return Object.keys(relevant(kind==='projects'?projectProjection({id:'_',fields:{}},{},''):opsProjection({id:'_',fields:{}},[],'')));}
  baseline(kind,row){return hash(Object.fromEntries(this.projectionKeys(kind).map(k=>[k,normalizeField(k,field(row)[k])])));}
  reconcilePending(target){
    const conflicts=[];
    // 独立遍历日志，源记录变更或删除都不能绕过未知写入核对。
    for(const [key,pending] of Object.entries(this.state.pending)){
      const split=key.indexOf(':'),kind=key.slice(0,split),sourceId=key.slice(split+1);
      if(!['projects','ops'].includes(kind)||!pending.fields)throw syncError('未决写入日志结构无效','LEGACY_SYNC_STATE_INVALID');
      const kf=this.keyField(kind),identityHits=target[kind].filter(row=>field(row)[kf]===sourceId);
      const hits=pending.id?target[kind].filter(row=>idOf(row)===pending.id):identityHits;
      if(identityHits.length>1||hits.length>1){conflicts.push({kind,sourceId,reason:'未决写入存在重复身份，需人工核对'});continue;}
      const old=hits[0];
      if(old&&field(old)[kf]&&field(old)[kf]!==sourceId){conflicts.push({kind,sourceId,reason:'未决写入的旧记录身份已变化'});continue;}
      // 使用发送时保存的 payload，而不是后来发生变化的源投影。
      if(old&&sameFields(field(old),pending.fields)){
        this.state.mappings[kind][sourceId]=idOf(old);this.state.baselines[key]=this.baseline(kind,old);delete this.state.pending[key];
      }else conflicts.push({kind,sourceId,reason:'此前写入结果尚未核实，只核对原请求，不自动重放'});
    }
    return conflicts;
  }
  makePlan(data,target){
    const now=this.clock(),items=[],conflicts=[...this.reconcilePending(target),...(data.projectionConflicts || [])];
    for(const kind of ['projects','ops']){
      const kf=this.keyField(kind),tableId=kind==='projects'?this.config.projectTable:this.config.opsTable;
      for(const record of data[kind]){
        const sourceId=idOf(record),key=kind+':'+sourceId;
        if(this.state.pending[key])continue;
        const savedId=this.state.mappings[kind][sourceId], suppliedId=data.legacyMappings?.[kind]?.[sourceId];
        if(savedId && suppliedId && savedId!==suppliedId){conflicts.push({kind,sourceId,reason:'配置的旧表标识与已验证的对应关系冲突'});continue;}
        const fields=kind==='projects'?projectProjection(record,data,now):opsProjection(record,data.projects,now),mapId=savedId || suppliedId;
        let matches=target[kind].filter(row=>field(row)[kf]===sourceId);
        if(matches.length===1&&mapId&&idOf(matches[0])!==mapId){conflicts.push({kind,sourceId,reason:'稳定身份与历史映射指向不同旧记录'});continue;}
        if(!matches.length&&mapId)matches=target[kind].filter(row=>idOf(row)===mapId);
        if(!matches.length&&!mapId&&record.existingLegacy){conflicts.push({kind,sourceId,reason:'导入记录缺少可核验的旧表记录标识，请补充稳定映射后预览'});continue;}
        if(!matches.length&&!mapId&&kind==='ops')matches=target[kind].filter(row=>!field(row)[kf]&&field(row)['项目名称']===fields['项目名称']&&field(row)['客户名称']===fields['客户名称']);
        if(matches.length>1){conflicts.push({kind,sourceId,reason:'旧表存在重复身份或同名运维，请人工绑定'});continue;}
        if(mapId&&!matches.length){conflicts.push({kind,sourceId,reason:'已映射旧记录不存在，不自动重建'});continue;}
        const old=matches[0];
        if(old&&field(old)[kf]&&field(old)[kf]!==sourceId){conflicts.push({kind,sourceId,reason:'旧记录标识与历史映射不一致'});continue;}
        const targetHash=old?this.baseline(kind,old):null;
        if(old&&this.state.baselines[key]&&this.state.baselines[key]!==targetHash&&!sameFields(field(old),relevant(fields))){conflicts.push({kind,sourceId,reason:'旧表同步字段被外部修改，需核对后再覆盖'});continue;}
        if(old&&sameFields(field(old),relevant(fields))){this.state.mappings[kind][sourceId]=idOf(old);this.state.baselines[key]=targetHash;continue;}
        items.push({kind,sourceId,tableId,id:old?idOf(old):null,fields,targetHash});
      }
      const live=new Set(data[kind].map(idOf));
      for(const [sourceId,oldId] of Object.entries(this.state.mappings[kind]))if(!live.has(sourceId)){
        const key=kind+':'+sourceId;if(this.state.pending[key])continue;
        const matches=target[kind].filter(row=>field(row)[kf]===sourceId),old=target[kind].find(row=>idOf(row)===oldId);
        if(matches.length>1||(matches.length===1&&idOf(matches[0])!==oldId)||(old&&field(old)[kf]&&field(old)[kf]!==sourceId)){
          conflicts.push({kind,sourceId,reason:'归档目标身份与历史映射不一致'});continue;
        }
        if(old&&select(field(old)['新系统归档状态'])!=='源记录已删除')items.push({kind,sourceId,tableId,id:oldId,fields:{'新系统归档状态':'源记录已删除','新系统同步时间':now},targetHash:hash(field(old)),deleted:true});
      }
    }
    return {items,conflicts};
  }
  async preview(){
    if(this.running||this.previewing)throw syncError('同步处理中，请稍后预览','LEGACY_SYNC_BUSY');
    this.previewing=true;let locked=false;
    try{this.acquireLock();locked=true;this.reload();const {data,target}=await this.load(),plan=this.makePlan(data,target),digest=hash(plan.items.map(item=>({...item,fields:relevant(item.fields)})));this.state.lastPlan={id:digest,createdAt:Date.now()};this.save();return {planId:digest,...plan,counts:{create:plan.items.filter(x=>!x.id).length,update:plan.items.filter(x=>x.id).length,conflicts:plan.conflicts.length},status:this.status()};}
    finally{if(locked)this.releaseLock();this.previewing=false;}
  }
  async run({planId,automatic=false}={}){
    if(automatic && !this.allowAutomatic()){
      throw syncError('自动旧表同步仅由已登记的交付服务器运行','SERVER_RUNTIME_REQUIRED',403);
    }
    if(!this.enabled)throw syncError('旧表回写尚未启用','LEGACY_SYNC_DISABLED',403);
    if(this.readOnly)throw syncError('系统处于只读模式，不能执行旧表回写','READ_ONLY',403);
    if(this.previewing)throw syncError('同步计划正在预览，请稍后执行','LEGACY_SYNC_BUSY');
    if(this.running)return this.running;
    this.running=this.execute({planId,automatic}).finally(()=>{this.running=null;});return this.running;
  }
  async execute({planId,automatic}){
    let locked=false;
    try{
      this.acquireLock();locked=true;this.reload();
      const generation=this.state.generation,{data,target}=await this.load(),plan=this.makePlan(data,target);
      const digest=hash(plan.items.map(item=>({...item,fields:relevant(item.fields)})));
      if(!automatic&&(!planId||planId!==digest||this.state.lastPlan?.id!==planId))throw syncError('同步计划已变化，请重新预览再执行','LEGACY_SYNC_PLAN_CHANGED');
      if(automatic&&!this.state.initialized)return {...this.status(),skipped:'首次同步需要负责人预览确认'};
      if(plan.conflicts.length){const error=syncError('旧表同步存在冲突，请先核对');error.details={conflicts:plan.conflicts};throw error;}
      let applied=0;
      for(const item of plan.items){
        const key=item.kind+':'+item.sourceId,kf=this.keyField(item.kind);
        const before=await this.target.list(item.tableId),found=item.id?before.find(row=>idOf(row)===item.id):null;
        // 新建前也按稳定键复核；其他宿主刚创建时停止，不再创建第二条。
        const identityHits=before.filter(row=>field(row)[kf]===item.sourceId);
        if(identityHits.length>1||(!item.id&&identityHits.length))throw syncError('旧表出现新的稳定身份记录，请重新预览核对');
        if(item.id&&!found)throw syncError('旧记录已变化，请重新预览');
        if(found&&field(found)[kf]&&field(found)[kf]!==item.sourceId)throw syncError('旧记录身份已变化，停止写入');
        if(found){const currentHash=item.deleted?hash(field(found)):this.baseline(item.kind,found);if(currentHash!==item.targetHash)throw syncError('旧表在同步过程中发生修改，已停止');}
        this.state.pending[key]={at:this.clock(),fields:item.fields,id:item.id,deleted:Boolean(item.deleted)};this.save();
        if(item.id)await this.target.update(item.tableId,[{id:item.id,fields:item.fields}]);else await this.target.create(item.tableId,[{fields:item.fields}]);
        let confirmed;
        for(let attempt=0;attempt<4;attempt++){
          const rows=await this.target.list(item.tableId),identity=rows.filter(row=>field(row)[kf]===item.sourceId),hits=item.id?rows.filter(row=>idOf(row)===item.id):identity;
          if(identity.length>1||hits.length>1)throw syncError('写后发现重复身份，需人工核对');
          if(hits.length===1&&(!field(hits[0])[kf]||field(hits[0])[kf]===item.sourceId)&&sameFields(field(hits[0]),item.fields)){confirmed=hits[0];break;}
          if(attempt<3)await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
        }
        if(!confirmed)throw syncError('旧表写入尚未验证，已暂停；下次只核对该记录，不重复创建','LEGACY_SYNC_UNCERTAIN');
        this.state.mappings[item.kind][item.sourceId]=idOf(confirmed);this.state.baselines[key]=this.baseline(item.kind,confirmed);delete this.state.pending[key];this.save();applied++;
      }
      if(Object.keys(this.state.pending).length)throw syncError('仍有未核实的旧表写入，不能报告完成','LEGACY_SYNC_UNCERTAIN');
      this.state.initialized=true;this.state.dirty=this.state.generation!==generation;this.state.lastRun=this.clock();this.state.lastError=null;this.save();return {applied,...this.status()};
    }catch(error){if(locked){this.state.lastError=error.message;this.state.dirty=true;this.save();}throw error;}
    finally{if(locked)this.releaseLock();}
  }
}
module.exports={LegacySync,projectProjection,opsProjection,sameFields,hash};
