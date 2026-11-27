'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {createApp}=require('../server');
const {TABLES}=require('../lib/backend-adapter');
const {AppError}=require('../lib/backend-store');
const owner={uni:'demo-owner',uid:'',name:'演示负责人',role:'owner'};
const pm={uni:'demo-pm-1',uid:'demo-user-1',name:'演示经理甲',role:'pm'};
const pm2={uni:'demo-pm-2',uid:'demo-user-2',name:'演示经理乙',role:'pm'};
const pid='demo-project-1',url='/api/projects/'+pid+'/workload';
function setup(t,options={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-workload-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return createApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]},...options});}
const item=(days=2,extra={})=>({id:'row-1',module:'虚构业务模块',name:'虚构需求梳理',description:'仅测试',days,role:'PM',note:'',...extra});
const file=(name='虚构清单.pdf',content='test original bytes')=>({name,mime:'application/pdf',base64:Buffer.from(content).toString('base64')});
const invalid=e=>e.status===400&&e.code==='INVALID_INPUT';
const conflict=e=>e.status===409;
const forbidden=e=>e.status===403;
async function update(app,body,actor=pm){const current=await app.workload.read(actor,pid);return app.workload.write(actor,pid,{version:current.version,...body});}
async function project(app){return (await app.service.read(owner,TABLES.projects)).find(row=>row.id===pid);}
async function call(app,route,{method='GET',body,token,raw}={}){
 const input=raw===undefined?(body===undefined?[]:[JSON.stringify(body)]):[raw];const req=Readable.from(input);
 Object.assign(req,{url:route,method,headers:{host:'localhost',...(token?{authorization:'Bearer '+token}:{})},socket:{remoteAddress:'127.0.0.1'}});
 let status,headers,buffer;await app.handler(req,{writeHead(s,h){status=s;headers=h;},end(data){buffer=Buffer.isBuffer(data)?data:Buffer.from(data||'');}});
 let json;try{json=JSON.parse(buffer.toString());}catch(_){}return {status,headers,buffer,json};
}
async function login(app,unionId='demo-pm-1'){return (await call(app,'/api/login-dev',{method:'POST',body:{unionId}})).json.token;}

test('工作量首次保存固定原始清单，后续变化保留历史和服务端身份，重启后仍在',async t=>{
 const app=setup(t),empty=await app.workload.read(pm,pid);assert.deepEqual(empty.items,[]);assert.equal(empty.baseline,null);assert.equal(empty.total,null);assert.equal(empty.knownTotal,0);assert.equal(empty.hasItems,false);assert.equal(empty.version,(await app.workload.read(pm,pid)).version);
 const saved=await app.workload.write(pm,pid,{version:empty.version,items:[item(),item(3,{id:'row-2',role:'开发'})],actor:{name:'伪造'},at:'伪造'});
 assert.equal(saved.total,5);assert.equal(saved.baseline.total,5);assert.equal(saved.baseline.actor.name,pm.name);assert.equal(saved.history[0].actor.unionId,pm.uni);assert.equal(saved.history.length,1);assert.notEqual(saved.version,empty.version);
 assert.equal((await project(app)).fields['评估人天'],20,'保存清单不能自动覆盖项目评估');
 await assert.rejects(app.workload.write(pm,pid,{version:saved.version,items:[item(6)]}),invalid);
 const revised=await app.workload.write(pm,pid,{version:saved.version,items:[item(6)],reason:'客户确认增加范围'});
 assert.equal(revised.total,6);assert.deepEqual(revised.baseline,saved.baseline);assert.equal(revised.history.length,2);assert.equal(revised.history[1].reason,'客户确认增加范围');assert.equal(revised.history[0].items.length,2);
 const same=await app.workload.write(pm,pid,{version:revised.version,items:revised.items});assert.equal(same.version,revised.version);assert.equal(same.history.length,2);
 const restarted=createApp({env:{MODE:'demo',DATA_DIR:app.config.dataDir}});assert.deepEqual(await restarted.workload.read(pm,pid),revised);
 assert.equal((await app.service.audit(pm,pid)).entries.find(entry=>entry.tableId==='workloads').actor.unionId,pm.uni);
});

test('允许先存附件待整理，首份非空清单才建立baseline，后续附件追加不覆盖原件',async t=>{
 const app=setup(t),first=await update(app,{items:[],attachment:file()});assert.equal(first.baseline,null);assert.equal(first.total,null);assert.equal(first.attachments.length,1);
 await assert.rejects(app.workload.write(pm,pid,{version:first.version,items:[item()]}),invalid);
 const populated=await app.workload.write(pm,pid,{version:first.version,items:[item()],reason:'按原始材料整理清单'});assert.equal(populated.baseline.items.length,1);assert.equal(populated.baseline.attachments.length,1);
 await assert.rejects(app.workload.write(pm,pid,{version:populated.version,items:populated.items,attachment:file('补充.docx','additional')}),invalid);
 const appended=await app.workload.write(pm,pid,{version:populated.version,items:populated.items,reason:'补充客户材料',attachment:file('补充.docx','additional')});assert.equal(appended.attachments.length,2);assert.equal(appended.baseline.attachments.length,1);assert.equal(appended.history.at(-1).attachments.length,2);
 const sameFile=await app.workload.write(pm,pid,{version:appended.version,items:appended.items,attachment:file()});assert.equal(sameFile.version,appended.version,'相同文件不重复追加');
 const cleared=await app.workload.write(pm,pid,{version:appended.version,items:[],reason:'范围重新确认'});assert.equal(cleared.total,null);assert.equal(cleared.hasItems,false);assert.deepEqual(cleared.baseline,populated.baseline);
});

test('未知人天与零区分，最多200项、四位小数和条目内容严格校验',async t=>{
 const app=setup(t);const saved=await update(app,{items:[item(null),item(0,{id:'zero',role:undefined}),item(.1234,{id:'fraction'})]});assert.equal(saved.total,null);assert.equal(saved.knownTotal,.1234);assert.equal(saved.items[1].days,0);assert.equal(saved.items[1].role,'其他');
 const bad=[...[-1,Infinity,NaN,'2',true,.12345].map(days=>[item(days)]),[item(1,{name:'  '})],[item(1,{role:'销售'})],[item(),item(1)],Array.from({length:201},(_,i)=>item(0,{id:'r'+i}))];
 for(const items of bad)await assert.rejects(app.workload.write(pm,pid,{version:saved.version,items,reason:'无效输入'}),invalid);
 assert.equal((await app.workload.read(pm,pid)).version,saved.version);
 const zero=await app.workload.write(pm,pid,{version:saved.version,items:[item(0)],reason:'确认无需额外人天'});assert.equal(zero.total,0);assert.equal(zero.hasItems,true);
 const twoHundred=await app.workload.write(pm,pid,{version:zero.version,items:Array.from({length:200},(_,i)=>item(.1,{id:'r'+i})),reason:'完整拆分'});assert.equal(twoHundred.total,20,'以四位精度加总，不能产生浮点尾差');
});

test('工作量版本冲突只允许一个并发更新，持久化失败不改变内存数据',async t=>{
 const app=setup(t),current=await app.workload.read(pm,pid);
 const results=await Promise.allSettled([1,2].map(days=>app.workload.write(pm,pid,{version:current.version,items:[item(days)]})));
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.find(result=>result.status==='rejected').reason.status,409);
 const saved=await app.workload.read(pm,pid),mutate=app.store.mutate.bind(app.store);
 app.store.mutate=fn=>mutate(state=>{fn(state);throw new AppError(500,'STORAGE_WRITE_FAILED','模拟磁盘失败');});
 await assert.rejects(app.workload.write(pm,pid,{version:saved.version,items:[item(9)],reason:'磁盘失败测试',attachment:file()}),e=>e.code==='STORAGE_WRITE_FAILED');
 assert.deepEqual(await app.workload.read(pm,pid),saved);
 const fileId=crypto.createHash('sha256').update(Buffer.from(file().base64,'base64')).digest('hex');await assert.rejects(app.workload.download(pm,pid,fileId),e=>e.status===404,'未持久化的附件引用不能下载');
 app.store.mutate=mutate;app.store.mutate(state=>{state.workloads='broken extension';});await assert.rejects(app.workload.read(pm,pid),e=>e.code==='STORAGE_CORRUPT','结构损坏不能静默当作空清单');
});

test('清单读写和附件均受项目权限保护，只读或关闭项目不能修改',async t=>{
 const app=setup(t),saved=await update(app,{items:[item()],attachment:file()});
 for(const run of [()=>app.workload.read(pm2,pid),()=>app.workload.write(pm2,pid,{version:saved.version,items:[]}),()=>app.workload.download(pm2,pid,saved.attachments[0].id)])await assert.rejects(run(),forbidden);
 assert.equal((await app.workload.read(owner,pid)).total,2);await assert.rejects(app.workload.read(pm,'missing-project'),forbidden);
 app.config.readOnly=true;await assert.rejects(app.workload.write(pm,pid,{version:saved.version,items:[],reason:'删除'}),forbidden);assert.equal((await app.workload.read(pm,pid)).total,2);
 app.config.readOnly=false;app.store.mutate(state=>{state.records[TABLES.projects].find(row=>row.id===pid).fields['关闭类型']='其他';});
 await assert.rejects(app.workload.write(pm,pid,{version:saved.version,items:[],reason:'删除'}),forbidden);
 await assert.rejects(app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:(await project(app))._version,reason:'确认'}),forbidden);
 assert.equal((await app.workload.download(pm,pid,saved.attachments[0].id)).buffer.toString(),'test original bytes');
});

test('附件扩展名与Base64受限，按hash保存并经鉴权下载原始bytes',async t=>{
 const app=setup(t),token=await login(app),other=await login(app,'demo-pm-2'),current=await app.workload.read(pm,pid),original=Buffer.from([0,255,1,13,10,128]);
 for(const attachment of [file('../secret.pdf'),file('a\\b.pdf'),file('a.exe'),file('a.pdf\r\nX-Test:x'),{...file(),base64:'ab=='},{...file(),base64:'data:application/pdf;base64,AAAA'},{...file(),base64:'AAAA\n'}])await assert.rejects(app.workload.write(pm,pid,{version:current.version,items:[],attachment}),invalid);
 const saved=await app.workload.write(pm,pid,{version:current.version,items:[],attachment:{name:'客户原始 清单.pdf',mime:'text/html',base64:original.toString('base64')}});const attachment=saved.attachments[0];
 assert.equal(attachment.id,crypto.createHash('sha256').update(original).digest('hex'));assert.equal(attachment.size,original.length);assert.equal(attachment.mime,'application/pdf');assert.equal(path.basename(fs.readdirSync(path.join(app.config.dataDir,'workload-files'))[0]),attachment.id);
 const route=url+'/attachments/'+attachment.id;assert.equal((await call(app,route)).status,401);assert.equal((await call(app,route,{token:other})).status,403);
 const got=await call(app,route,{token});assert.equal(got.status,200);assert.deepEqual(got.buffer,original);assert.equal(got.headers['X-Content-Type-Options'],'nosniff');assert.match(got.headers['Content-Disposition'],/^attachment;/);assert.match(got.headers['Content-Disposition'],/filename\*=UTF-8''/);assert.equal(got.headers['Content-Type'],'application/pdf');
 await assert.rejects(app.workload.download(pm,pid,'../backend-state.json'),e=>e.status===404);
 fs.writeFileSync(path.join(app.config.dataDir,'workload-files',attachment.id),'tampered');await assert.rejects(app.workload.download(pm,pid,attachment.id),e=>['ATTACHMENT_UNAVAILABLE','STORAGE_CORRUPT'].includes(e.code));
});

test('只有清单PUT允许8MiB JSON，附件上限5MiB，其他接口仍限1MiB',async t=>{
 const app=setup(t),token=await login(app),current=await app.workload.read(pm,pid);
 const attachment={name:'边界.pdf',mime:'application/pdf',base64:Buffer.alloc(5*1024*1024,65).toString('base64')};
 const saved=await call(app,url,{method:'PUT',token,body:{version:current.version,items:[],attachment}});assert.equal(saved.status,200);assert.equal(saved.json.attachments[0].size,5*1024*1024);
 attachment.base64=Buffer.alloc(5*1024*1024+1,65).toString('base64');assert.equal((await call(app,url,{method:'PUT',token,body:{version:saved.json.version,items:[],reason:'过大',attachment}})).status,400);
 const large=JSON.stringify({padding:'x'.repeat(1024*1024)});assert.equal((await call(app,'/api/settings',{method:'PUT',token,raw:large})).status,413);assert.equal((await call(app,url+'/reconcile',{method:'POST',token,raw:large})).status,413);
 assert.equal((await call(app,url,{method:'PUT',token,raw:JSON.stringify({padding:'x'.repeat(8*1024*1024)})})).status,413);
});

test('人天确认必须完整非空且显式带原因和双版本，沿用项目原值、审计和写后钩子',async t=>{
 const events=[],app=setup(t,{afterWrite:event=>events.push(event)}),p=await project(app),initial=await app.workload.read(pm,pid);
 await assert.rejects(app.workload.reconcile(pm,pid,{version:initial.version,projectVersion:p._version,reason:'空清单'}),invalid);
 const unknown=await update(app,{items:[item(null)]});await assert.rejects(app.workload.reconcile(pm,pid,{version:unknown.version,projectVersion:p._version,reason:'未知人天'}),invalid);
 const saved=await update(app,{items:[item(2),item(3,{id:'second'})],reason:'补全估算'});assert.equal((await project(app)).fields['评估人天'],20);
 await assert.rejects(app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:p._version}),invalid);
 await assert.rejects(app.workload.reconcile(pm,pid,{version:unknown.version,projectVersion:p._version,reason:'旧清单'}),conflict);
 await assert.rejects(app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:'stale',reason:'旧项目'}),conflict);
 const confirmed=await app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:p._version,reason:'确认按逐项估算调整'});
 assert.equal(confirmed.project.fields['评估人天'],5);assert.ok(confirmed.project._version);assert.equal(confirmed.workload.total,5);assert.equal(confirmed.workload.history.at(-1).kind,'reconcile');assert.equal(events.length,1);
 const history=await app.service.history(pm,pid);assert.equal(history.originalEstDays,20);assert.equal(history.entries.at(-1).from,20);assert.equal(history.entries.at(-1).to,5);assert.equal(history.entries.at(-1).reason,'确认按逐项估算调整');assert.equal(history.entries.at(-1).actor.unionId,pm.uni);
 const zero=await update(app,{items:[item(0)],reason:'明确零人天'});const zeroResult=await app.workload.reconcile(pm,pid,{version:zero.version,projectVersion:confirmed.project._version,reason:'确认本次零投入'});assert.equal(zeroResult.project.fields['评估人天'],0);
});

test('清单修改与人天确认使用同一把锁，不能确认并发修改前的旧清单',async t=>{
 const app=setup(t),saved=await update(app,{items:[item(3)]}),p=await project(app);
 const [edit,confirmation]=await Promise.allSettled([app.workload.write(pm,pid,{version:saved.version,items:[item(4)],reason:'先更新清单'}),app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:p._version,reason:'试图确认旧清单'})]);
 assert.equal(edit.status,'fulfilled');assert.equal(confirmation.status,'rejected');assert.equal(confirmation.reason.status,409);assert.equal((await project(app)).fields['评估人天'],20);
 const current=await app.workload.read(pm,pid);
 const [confirmed,lateEdit]=await Promise.allSettled([app.workload.reconcile(pm,pid,{version:current.version,projectVersion:p._version,reason:'先确认当前清单'}),app.workload.write(pm,pid,{version:current.version,items:[item(6)],reason:'迟到编辑'})]);
 assert.equal(confirmed.status,'fulfilled');assert.equal(lateEdit.status,'rejected');assert.equal(lateEdit.reason.status,409);assert.equal((await project(app)).fields['评估人天'],4);
});

test('项目确认成功但清单确认日志持久失败时返回警告，不将已写项目谎报成失败',async t=>{
 const app=setup(t),saved=await update(app,{items:[item(5)]}),p=await project(app),mutate=app.store.mutate.bind(app.store);
 app.store.mutate=fn=>mutate(state=>{fn(state);if(state.workloads?.[pid]?.history.at(-1)?.kind==='reconcile')throw new AppError(500,'STORAGE_WRITE_FAILED','模拟清单确认落盘失败');});
 const result=await app.workload.reconcile(pm,pid,{version:saved.version,projectVersion:p._version,reason:'确认清单'});assert.equal(result.project.fields['评估人天'],5);assert.match(result.warning,/已保存.*未能持久化/);assert.equal(result.workload.version,saved.version);
 assert.equal((await app.service.history(pm,pid)).entries.at(-1).to,5);
});

test('工作量HTTP接口返回约定数据与版本，人天确认路由保持鉴权和冲突响应',async t=>{
 const app=setup(t),token=await login(app);assert.equal((await call(app,url)).status,401);
 const initial=await call(app,url,{token});assert.equal(initial.status,200);assert.equal(initial.json.baseline,null);
 const saved=await call(app,url,{method:'PUT',token,body:{version:initial.json.version,items:[item(7)]}});assert.equal(saved.status,200);assert.equal(saved.json.total,7);
 const stale=await call(app,url,{method:'PUT',token,body:{version:initial.json.version,items:[item(8)],reason:'旧版本'}});assert.equal(stale.status,409);assert.equal(stale.json.code,'WORKLOAD_VERSION_CONFLICT');
 const p=await project(app),confirmed=await call(app,url+'/reconcile',{method:'POST',token,body:{version:saved.json.version,projectVersion:p._version,reason:'显式确认工作量'}});
 assert.equal(confirmed.status,200);assert.equal(confirmed.json.project.fields['评估人天'],7);assert.equal(confirmed.json.workload.history.at(-1).kind,'reconcile');assert.ok(confirmed.json.project._version);
 const refreshed=await call(app,url,{token});assert.equal(refreshed.json.version,confirmed.json.workload.version);assert.equal(refreshed.json.baseline.total,7);
});
