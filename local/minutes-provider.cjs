'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify, isDeepStrictEqual}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {createDws,fail,invalid,mismatch,expired,verifyAccount,directoryVerifier}=require('./minutes-dws.cjs');
const execute=promisify(execFile);
const registry={version:2,currentProfile:'',orgCurrentProfiles:{},profiles:[]};
const sha=value=>createHash('sha256').update(value).digest('hex');
const artifactKinds=['summary','keywords','todos'];

async function protectDirectory(dir) {
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  if ((await fs.lstat(dir)).isSymbolicLink()) throw fail(500,'MINUTES_STORAGE','听记凭据目录无效');
  if (process.platform!=='win32') return fs.chmod(dir,0o700);
  const ps=[
    "$ErrorActionPreference='Stop'",
    '$d=New-Object System.IO.DirectoryInfo($env:DELIVERY_MINUTES_PRIVATE_DIRECTORY)',
    // Load and persist only the DACL. A new descriptor passed to Set-Acl also
    // touches the SACL and fails with SeSecurityPrivilege on an already protected directory.
    '$a=$d.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)',
    '$a.SetAccessRuleProtection($true,$false)',
    'foreach ($r in @($a.GetAccessRules($true,$false,[System.Security.Principal.SecurityIdentifier]))) { $a.RemoveAccessRuleSpecific($r) }',
    '$s=[System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    "$system=New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')",
    "foreach ($p in @($s,$system)) { $r=New-Object System.Security.AccessControl.FileSystemAccessRule($p,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $a.AddAccessRule($r) }",
    '$d.SetAccessControl($a)'
  ].join(';');
  try {
    await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],
      {env:{...process.env,DELIVERY_MINUTES_PRIVATE_DIRECTORY:dir},windowsHide:true,timeout:12000});
  } catch {throw fail(503,'MINUTES_STORAGE','无法设置听记凭据目录的访问权限');}
}
function dateOf(value) {
  if (value==null || value==='') return '';
  const date=new Date(Number(value)+8*3600*1000);
  if (!Number.isFinite(date.getTime())) throw invalid();
  return date.toISOString().slice(0,10);
}
function normalize(row) {
  if (typeof row?.uuid!=='string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(row.uuid) ||
      row.title!=null && typeof row.title!=='string') throw invalid();
  const url=typeof row.url==='string' && URL.canParse(row.url)?new URL(row.url):null;
  return {id:row.uuid,title:row.title || '未命名听记',date:dateOf(row.startTime),
    url:url && url.protocol==='https:' && !url.username && !url.password && /(^|\.)dingtalk\.com$/.test(url.hostname)
      ?url.href:'https://shanji.dingtalk.com/app/transcribes/'+encodeURIComponent(row.uuid)};
}
function artifactText(data,kind) {
  if (!data || data.ok===false || [false,'false'].includes(data.success) || data.complete===false) throw invalid();
  const raw=data.result ?? data.data ?? data;
  const state=raw?.state ?? data.state;
  if (state==='known_empty') return '';
  if (!raw || /failed|unsupported|pending|processing/.test(state || '')) throw invalid();
  if (kind==='summary') {
    const value=raw.fullSummary ?? raw.summary;
    if (typeof value!=='string') throw invalid();
    return value;
  }
  const values=kind==='keywords'?raw.keywords:raw.items?.map(x=>typeof x==='string'?x:x?.content ?? x?.text ?? x?.title);
  if (!Array.isArray(values) || !values.every(x=>typeof x==='string')) throw invalid();
  return values.join(kind==='keywords'?'、':'\n');
}
function detailOf(data,id,{kinds=artifactKinds,allowPending=false}={}) {
  if (!data || typeof data!=='object') throw invalid();
  const envelope=data.data ?? data.result ?? data;
  const partial=envelope.complete===false || data.complete===false || data.outcome==='partial_success';
  if (data.ok===false && !(allowPending && partial) || partial && !allowPending ||
    data.outcome && !['success','partial_success'].includes(data.outcome)) throw invalid();
  const entries=envelope.results ?? envelope.items;
  if (entries!=null && !Array.isArray(entries)) throw invalid();
  const body=entries?.filter(x=>x?.taskUuid===id);
  if (body && body.length!==1) throw invalid();
  const item=body?.[0] ?? envelope;
  if (item.taskUuid && item.taskUuid!==id || (item.complete===false || item.ok===false) &&
    (!allowPending || !Array.isArray(item.failures) || !item.failures.length)) throw invalid();
  const artifacts=item.artifacts ?? item;
  return Object.fromEntries(kinds.map(kind=>{
    if (allowPending && item.complete===false && item.failures.some(failure=>failure?.artifact===kind)) return [kind,null];
    return [kind,artifactText(artifacts[kind],kind)];
  }));
}
function retryRead(call) {
  return async args=>{
    for (let attempt=0;;attempt++) {
      try {return await call(args);}
      catch(error) {
        if (error.code!=='MINUTES_UPSTREAM' || attempt===2) throw error;
        await delay(500*(attempt+1));
      }
    }
  };
}
async function readPage(read,{cursor='',from,to}={}) {
  const page=(await read(['minutes','list','mine','--limit','20',...(from?['--start',from]:[]),
    ...(to?['--end',to]:[]),...(cursor?['--cursor',cursor]:[])])).result;
  if (!Array.isArray(page?.itemList) || typeof page.hasMore!=='boolean') throw invalid();
  const next=page.hasMore?page.nextToken:'';
  if (page.hasMore && (typeof next!=='string' || !next || next===cursor)) throw invalid();
  const rows=new Map();
  for (const item of page.itemList) {
    const row=normalize(item),previous=rows.get(row.id);
    if (previous && !isDeepStrictEqual(previous,row)) throw invalid();
    rows.set(row.id,row);
  }
  return {rows:[...rows.values()],next};
}
async function fillDetails(read,target,kinds) {
  const batchSize=10;
  for (let offset=0;offset<target.length;offset+=batchSize) {
    const batch=target.slice(offset,offset+batchSize),ids=batch.map(row=>row.id);
    const result=await read(['minutes','+detail',ids.length===1?'--id':'--ids',ids.join(','),'--artifacts',kinds.join(',')]);
    const envelope=result?.data ?? result?.result ?? result, entries=envelope?.results ?? envelope?.items;
    if (ids.length>1 && (!Array.isArray(entries) || entries.length!==ids.length)) throw invalid();
    for (const row of batch) Object.assign(row,detailOf(result,row.id,{kinds,allowPending:true}));
  }
}
async function fillPending(read,rows,{keepPendingOnInvalid=false}={}) {
  const pending=new Map();
  for (const row of rows) {
    const fields=artifactKinds.filter(kind=>row[kind]===null).join(',');
    if (!fields) continue;
    if (!pending.has(fields)) pending.set(fields,[]);
    pending.get(fields).push(row);
  }
  for (const [fields,target] of pending) {
    try {await fillDetails(read,target,fields.split(','));}
    catch (error) {
      if (error.code!=='MINUTES_UPSTREAM' && !(keepPendingOnInvalid && error.code==='MINUTES_RESPONSE')) throw error;
    }
  }
}
async function readRecords(call) {
  const records=new Map(),cursors=new Set(),read=retryRead(call);
  let cursor='';
  do {
    const {rows,next}=await readPage(read,{cursor});
    for (const row of rows) {
      const previous=records.get(row.id);
      if (previous && !isDeepStrictEqual(previous,row)) throw invalid();
      records.set(row.id,row);
    }
    cursor=next;
    if (cursors.has(cursor)) throw invalid();
    if (cursor) cursors.add(cursor);
  } while (cursor);
  const rows=[...records.values()];
  await fillDetails(read,rows,artifactKinds);
  await fillPending(read,rows);
  return {complete:true,records:rows};
}
function carryArtifacts(row,stored) {
  for (const kind of artifactKinds) row[kind]=!stored || stored.pendingArtifacts.includes(kind)?null:stored[kind];
  return row;
}
async function readIncremental(call,{cursor,from,to,loadRecords}) {
  const read=retryRead(call),{rows,next}=await readPage(read,{cursor,from,to});
  const {existing,pending,excluded}=loadRecords(rows.map(row=>row.id));
  const records=rows.filter(row=>!excluded?.has(row.id)).map(row=>carryArtifacts(row,existing.get(row.id)));
  const retries=pending.map(row=>carryArtifacts({...row},row));
  await fillPending(read,[...records,...retries],{keepPendingOnInvalid:true});
  return {complete:true,records:[...records,...retries],next};
}
function createMinutesProvider({projectRoot=path.join(__dirname,'..'),dws=createDws({projectRoot}),privateDir,
  resolveDirectory=directoryVerifier(projectRoot)}={}) {
  const root=path.resolve(privateDir || path.join(projectRoot,'.private','enterprise','minutes'));
  const flows=new Map();
  let ready;
  function address(member,id) {
    if (!member || !['pm','owner'].includes(member.role) || !member.subject ||
        typeof member.corpId!=='string' || !member.corpId || typeof member.userId!=='string' || !member.userId) throw mismatch();
    if (typeof id!=='string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(id)) throw fail(400,'MINUTES_FLOW','听记授权标识无效');
    return path.join(root,sha(JSON.stringify([member.subject,member.corpId,member.userId])),id);
  }
  async function prepare(dir) {
    if (!ready) ready=protectDirectory(root).catch(e=>{ready=null;throw e;});
    await ready;
    await fs.mkdir(path.dirname(dir),{recursive:true,mode:0o700});
    if ((await fs.lstat(path.dirname(dir))).isSymbolicLink()) throw invalid();
    await fs.mkdir(dir,{mode:0o700});
    await fs.writeFile(path.join(dir,'profiles.json'),JSON.stringify(registry),{mode:0o600,flag:'wx'});
  }
  async function safeDirectory(dir) {
    try {const real=await fs.realpath(dir),rootReal=await fs.realpath(root);
      if (path.relative(rootReal,real)!==path.relative(root,dir)) throw invalid();
      return true;
    } catch (error) {if (error.code==='ENOENT') return false;throw error;}
  }
  function pinned(dir,session) {
    return async args=>{
      const result=await dws.command(dir,[...args,'--profile',session.corpId+':'+session.dwsId]);
      if (args[0]==='auth') return result;
      if (args[1]==='+detail') return result;
      if (![true,'true'].includes(result?.success)) throw invalid();
      return result;
    };
  }
  async function remove(dir) {
    const flow=flows.get(dir);
    if (flow) {
      flow.controller.abort();
      await flow.task;
      flows.delete(dir);
    }
    if (!await safeDirectory(dir)) return;
    // DWS on Windows uses a DPAPI registry subkey derived from DWS_KEYCHAIN_DIR.
    // Clear that namespace before removing its local profile registry.
    if (await fs.access(path.join(dir,'connector-ready')).then(()=>true,()=>false)) {
      await dws.command(dir,['auth','reset','--yes']);
    }
    await fs.rm(dir,{recursive:true,force:true});
  }
  async function begin({flowId,member}) {
    const dir=address(member,flowId);
    await prepare(dir);
    // Windows builds before this version have no verified per-directory DPAPI isolation.
    const versionResult=await dws.command(dir,['version']);
    const v=/^v?(\d+)\.(\d+)\.(\d+)/.exec(versionResult?.version);
    if (!v || !(+v[1]>1 || +v[1]===1 && (+v[2]>0 || +v[3]>=69))) throw fail(503,'MINUTES_DWS_VERSION','请安装 1.0.69 或更新的钉钉听记连接工具');
    await fs.writeFile(path.join(dir,'connector-ready'),'1',{mode:0o600,flag:'wx'});
    const controller=new AbortController(),flow={controller};
    let accept,refuse;
    const offer=new Promise((resolve,reject)=>{accept=resolve;refuse=reject;});
    let timer=setTimeout(()=>controller.abort(),25000);
    timer.unref();
    flows.set(dir,flow);
    flow.task=Promise.resolve().then(()=>dws.login(dir,prompt=>{
      clearTimeout(timer);
      timer=setTimeout(()=>controller.abort(),Math.max(1,Date.parse(prompt.expiresAt)-Date.now()));
      timer.unref();
      accept(prompt);
    },controller.signal)).then(async session=>{
      if (controller.signal.aborted) throw expired();
      const temporary=path.join(dir,'session.new');
      await fs.writeFile(temporary,JSON.stringify(session),{mode:0o600,flag:'wx'});
      await fs.rename(temporary,path.join(dir,'session.json'));
    }).catch(e=>{flow.error=e;refuse(e);}).finally(()=>clearTimeout(timer));
    return offer;
  }
  async function saved(dir) {
    if (!await safeDirectory(dir)) return null;
    try {
      const session=JSON.parse(await fs.readFile(path.join(dir,'session.json'),'utf8'));
      if (!/^ding[a-zA-Z0-9]+$/.test(session.corpId) || !/^[\w-]{1,160}$/.test(session.dwsId)) throw invalid();
      return session;
    } catch(e) {if (e.code==='ENOENT') return null;throw e;}
  }
  async function poll({member,flowId}) {
    const dir=address(member,flowId),flow=flows.get(dir);
    if (flow?.error) throw flow.error;
    const session=await saved(dir);
    if (!session) {if (flow) return null;throw fail(410,'MINUTES_FLOW_ENDED','听记授权已结束，请重新连接');}
    const identity=await verifyAccount(pinned(dir,session),session,member,resolveDirectory);
    flows.delete(dir);
    return {credentialRef:flowId,identity};
  }
  async function verifiedCall({member,identity,credentialRef}) {
    const dir=address(member,credentialRef), session=await saved(dir);
    if (!session) throw expired();
    const userId=session.corpId===member.corpId?member.userId:session.dwsId;
    if (identity?.corpId!==session.corpId || identity.userId!==userId) throw mismatch();
    const call=pinned(dir,session),actual=await verifyAccount(call,session,member,resolveDirectory);
    if (identity.unionId && actual.unionId && identity.unionId!==actual.unionId) throw mismatch();
    return call;
  }
  return {begin,poll,read:async input=>readRecords(await verifiedCall(input)),
    readIncremental:async input=>readIncremental(await verifiedCall(input),input),
    cancel:({flowId,member})=>remove(address(member,flowId)),
    release:({credentialRef,member})=>remove(address(member,credentialRef))};
}
module.exports={createMinutesProvider,readRecords,readIncremental,detailOf};
