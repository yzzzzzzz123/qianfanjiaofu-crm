'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {AppError,clone,stable,version}=require('./backend-store');
const {choice,withVersion}=require('./backend-core');
const MAX_FILE_BYTES=5*1024*1024;
const TYPES={xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',xls:'application/vnd.ms-excel',pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',doc:'application/msword',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg'};
const fail=(status,code,message)=>{throw new AppError(status,code,message);};
const invalid=message=>fail(400,'INVALID_INPUT',message);
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function text(value,label,max,required=false){
 if(value===undefined||value===null)value='';
 if(typeof value!=='string'||value.length>max||!value.isWellFormed()||/[\u0000]/.test(value))invalid(label+'格式无效或过长');
 const result=value.trim();if(required&&!result)invalid(label+'不能为空');return result;
}
function normalizeItems(items){
 if(!Array.isArray(items)||items.length>200)invalid('工作量清单须为数组，最多 200 项');
 const ids=new Set();let knownUnits=0;
 return items.map(item=>{
  if(!plain(item))invalid('工作量条目格式无效');
  const id=item.id===undefined||item.id===''?crypto.randomUUID():text(item.id,'条目编号',120,true);
  if(!/^[A-Za-z0-9_-]+$/.test(id)||ids.has(id))invalid('条目编号无效或重复');ids.add(id);
  let days=item.days===undefined||item.days===null?null:item.days;
  if(days!==null){
   if(typeof days!=='number'||!Number.isFinite(days)||days<0)invalid('人天须为非负有限数字，未知请留空');
   const units=Math.round(days*10000);
   if(!Number.isSafeInteger(units)||Math.abs(days-units/10000)>Number.EPSILON*Math.max(1,days)*4)invalid('人天最多保留 4 位小数，且不得超出可精确计算范围');
   knownUnits+=units;if(!Number.isSafeInteger(knownUnits))invalid('清单总人天超出可精确计算范围');days=units/10000;
  }
  const role=item.role===undefined||item.role===null||item.role===''?'其他':item.role;
  if(!['PM','开发','实施','其他'].includes(role))invalid('投入角色须为 PM、开发、实施或其他');
  return {id,module:text(item.module,'模块',200),name:text(item.name,'工作项名称',300,true),description:text(item.description,'工作说明',4000),days,role,note:text(item.note,'备注',2000)};
 });
}
function totals(items){const knownTotal=items.reduce((sum,item)=>sum+(item.days===null?0:Math.round(item.days*10000)),0)/10000;return {total:items.length&&items.every(item=>item.days!==null)?knownTotal:null,knownTotal,hasItems:items.length>0};}
const empty=()=>({items:[],baseline:null,history:[],attachments:[],updatedAt:null,actor:null});
function fileName(value){
 const name=text(value,'附件名称',255,true);
 if(/[\/\\\u0000-\u001f\u007f]/.test(name)||name==='.'||name==='..'||name.includes('..'))invalid('附件名称不得包含路径或控制字符');
 const extension=path.extname(name).slice(1).toLowerCase();if(!Object.hasOwn(TYPES,extension))invalid('附件仅支持 xlsx、xls、pdf、docx、doc、png、jpg、jpeg');
 return {name,mime:TYPES[extension]};
}
function decodeAttachment(input){
 if(!plain(input))invalid('附件格式无效');const info=fileName(input.name),encoded=input.base64;
 if(typeof encoded!=='string'||!encoded.length||encoded.length>Math.ceil(MAX_FILE_BYTES/3)*4||encoded.length%4!==0||/[^A-Za-z0-9+/=]/.test(encoded))invalid('附件必须使用有效的 Base64 编码，且不得超过 5 MiB');
 const buffer=Buffer.from(encoded,'base64');
 if(!buffer.length||buffer.length>MAX_FILE_BYTES||buffer.toString('base64')!==encoded)invalid('附件编码无效或大小超过 5 MiB');
 return {...info,id:crypto.createHash('sha256').update(buffer).digest('hex'),size:buffer.length,buffer};
}
function createWorkloadService({config,service,store}){
 const directory=path.join(config.dataDir,'workload-files');
 function stored(projectId){
  const all=store.get().workloads;if(all===undefined)return empty();
  if(!plain(all))fail(500,'STORAGE_CORRUPT','本地工作量数据结构损坏，请恢复备份');
  if(!Object.hasOwn(all,projectId))return empty();const value=all[projectId];
  if(!plain(value)||!Array.isArray(value.items)||!Array.isArray(value.history)||!Array.isArray(value.attachments)||!Object.hasOwn(value,'baseline'))fail(500,'STORAGE_CORRUPT','本地工作量清单结构损坏，请恢复备份');
  return value;
 }
 function view(value){return {...clone(value),...totals(value.items),version:version(value)};}
 function requireVersion(body,current){if(typeof body.version!=='string'||!body.version)invalid('保存必须携带工作量清单版本');if(body.version!==version(current))throw new AppError(409,'WORKLOAD_VERSION_CONFLICT','工作量清单已变化，请重新读取后核对',{currentVersion:version(current)});}
 async function authorize(actor,projectId,write=false){
  const project=await service.authorizeProject(actor,projectId);
  if(write){
   if(!['owner','pm'].includes(actor.role))fail(403,'FORBIDDEN','无权修改工作量清单');
   if(config.readOnly)fail(403,'FORBIDDEN','系统处于只读模式');
   if(choice(project.fields['关闭类型']))fail(403,'PROJECT_CLOSED','已关闭项目不能修改工作量清单或确认人天');
  }
  return project;
 }
 function persist(projectId,next,audit){
  store.mutate(state=>{if(state.workloads===undefined)state.workloads={};if(!plain(state.workloads))fail(500,'STORAGE_CORRUPT','本地工作量数据结构损坏');Object.defineProperty(state.workloads,projectId,{value:clone(next),enumerable:true,writable:true,configurable:true});if(audit)state.audit.push(audit);});
 }
 function ensureDirectory(){
  fs.mkdirSync(directory,{recursive:true,mode:0o700});if(!fs.lstatSync(directory).isDirectory()||fs.lstatSync(directory).isSymbolicLink())fail(500,'STORAGE_WRITE_FAILED','工作量附件目录无效');
 }
 function saveFile(file){
  let temporary;
  try{
   ensureDirectory();temporary=path.join(directory,'.'+file.id+'.'+crypto.randomUUID()+'.tmp');
   const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,file.buffer);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.renameSync(temporary,path.join(directory,file.id));temporary=null;
  }catch(error){if(temporary)try{fs.unlinkSync(temporary);}catch(_){}if(error instanceof AppError)throw error;fail(500,'STORAGE_WRITE_FAILED','工作量附件保存失败，请检查磁盘与目录权限');}
 }
 async function read(actor,projectId){return service.lock(async()=>{await authorize(actor,projectId);return view(stored(projectId));});}
 async function write(actor,projectId,body){return service.lock(async()=>{
  await authorize(actor,projectId,true);if(!plain(body))invalid('工作量请求格式无效');
  const current=stored(projectId);requireVersion(body,current);
  const items=normalizeItems(body.items),file=body.attachment===undefined||body.attachment===null?null:decodeAttachment(body.attachment);
  const newFile=file&&!current.attachments.some(existing=>existing.id===file.id),itemsChanged=stable(items)!==stable(current.items);
  if(!itemsChanged&&!newFile)return view(current);
  const reason=text(body.reason,'变更原因',2000,!!current.updatedAt),at=new Date().toISOString(),actorView=service.actorView(actor);
  const attachments=clone(current.attachments);if(newFile){saveFile(file);attachments.push({id:file.id,name:file.name,mime:file.mime,size:file.size,at,actor:actorView});}
  const metric=totals(items),entry={kind:'edit',at,actor:actorView,reason,items:clone(items),attachments:clone(attachments),total:metric.total,knownTotal:metric.knownTotal};
  const baseline=current.baseline||(!items.length?null:{items:clone(items),attachments:clone(attachments),at,actor:actorView,total:metric.total,knownTotal:metric.knownTotal});
  const next={items,attachments,baseline:clone(baseline),history:[...current.history,entry],updatedAt:at,actor:actorView};
  persist(projectId,next,{id:crypto.randomUUID(),at,actor:actorView,tableId:'workloads',kind:'update',status:'committed',projectIds:[projectId],changes:[{id:projectId,before:{items:current.items,attachments:current.attachments},after:{items,attachments}}],reason});
  return view(next);
 });}
 async function download(actor,projectId,fileId){return service.lock(async()=>{
  await authorize(actor,projectId);if(typeof fileId!=='string'||!(/^[a-f0-9]{64}$/).test(fileId))fail(404,'NOT_FOUND','附件不存在');
  const file=stored(projectId).attachments.find(item=>item.id===fileId);if(!file)fail(404,'NOT_FOUND','附件不存在或未归属于该项目');
  let buffer;
  try{
   const dir=fs.lstatSync(directory);if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('directory');
   const fd=fs.openSync(path.join(directory,fileId),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
   try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>MAX_FILE_BYTES||stat.size!==file.size)throw Error('size');buffer=fs.readFileSync(fd);}finally{fs.closeSync(fd);}
  }catch(_){fail(500,'ATTACHMENT_UNAVAILABLE','附件文件缺失或不可读，请恢复备份后重试');}
  if(crypto.createHash('sha256').update(buffer).digest('hex')!==fileId)fail(500,'STORAGE_CORRUPT','附件内容校验失败，请恢复备份');
  return {...fileName(file.name),buffer};
 });}
 async function reconcile(actor,projectId,body){return service.lock(async()=>{
  const project=await authorize(actor,projectId,true);if(!plain(body))invalid('人天确认请求格式无效');
  const current=stored(projectId);requireVersion(body,current);
  if(typeof body.projectVersion!=='string'||!body.projectVersion)invalid('确认必须携带项目版本');
  if(body.projectVersion!==version(project.fields))throw new AppError(409,'VERSION_CONFLICT','项目已变化，请重新读取后核对',{currentVersion:version(project.fields)});
  const reason=text(body.reason,'人天确认原因',2000,true),metric=totals(current.items);
  if(!metric.hasItems||metric.total===null)invalid('请先补全非空清单中每一项的人天，再确认项目评估');
  const result=await service.writeUnlocked(actor,config.tables.projects,'update',{records:[{id:projectId,version:body.projectVersion,fields:{'评估人天':metric.total},budgetReason:reason}]});
  const at=new Date().toISOString(),actorView=service.actorView(actor),entry={kind:'reconcile',at,actor:actorView,reason,items:clone(current.items),attachments:clone(current.attachments),total:metric.total,knownTotal:metric.knownTotal,projectVersion:result.records[0]._version,from:project.fields['评估人天']??null,to:metric.total};
  const next={...current,history:[...current.history,entry],updatedAt:at,actor:actorView};let warning=result.warning;
  try{persist(projectId,next);}catch(_){warning=[warning,'项目评估人天已保存，清单确认记录未能持久化，请核对项目历史，勿重复提交。'].filter(Boolean).join('；');}
  return {project:withVersion(result.records[0]),workload:view(stored(projectId)),...(warning?{warning}:{}),...(result.auditPending?{auditPending:true}:{})};
 });}
 return {read,write,download,reconcile};
}
module.exports={createWorkloadService,normalizeItems,decodeAttachment,MAX_FILE_BYTES};
