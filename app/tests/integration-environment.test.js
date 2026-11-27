'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const http=require('node:http');
const {once}=require('node:events');
const {Readable}=require('node:stream');
const {createReadOnlyEnvironment,createSnapshotAdapter}=require('../lib/integration-environment');
const {TABLES,demoRecords}=require('../lib/backend-adapter');

// Every fixture is fictional and local. This suite never invokes DWS or DingTalk.
function setup(t,extra={}){
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-integration-test-'));
 t.after(()=>fs.rmSync(runtime,{recursive:true,force:true}));
 fs.mkdirSync(path.join(runtime,'release','public'),{recursive:true});
 fs.writeFileSync(path.join(runtime,'release','public','index.html'),'<title>fictional integration test</title>');
 const rows=demoRecords();
 rows[TABLES.payments]=[
  {id:'payment-1',fields:{'项目':{linkedRecordIds:['demo-project-1']},'应收金额':100,'实际回款金额':null}},
  {id:'payment-2',fields:{'项目':{linkedRecordIds:['demo-project-2']},'应收金额':200,'实际回款金额':0}}
 ];
 const config={host:'127.0.0.1',port:18094,baseId:'fictional-integration-base',instanceId:crypto.randomUUID(),...extra};
 const snapshot={format:1,baseId:config.baseId,capturedAt:'2026-10-19T00:00:00.000Z',tables:Object.fromEntries(Object.entries(TABLES).map(([key,id])=>[key,{id,records:rows[id]}]))};
 const app=createReadOnlyEnvironment({runtime,config,snapshot});
 return {runtime,config,snapshot,app};
}
async function call(env,url,{method='GET',body,cookie,token,remote='127.0.0.1',host,headers={}}={}){
 const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);
 Object.assign(req,{url,method,headers:{host:host??`127.0.0.1:${env.config.port}`,...headers,...(cookie?{cookie}:{}),...(token?{authorization:'Bearer '+token}:{})},socket:{remoteAddress:remote}});
 let status,data='';const responseHeaders={};
 const res={setHeader:(name,value)=>{responseHeaders[name.toLowerCase()]=value;},writeHead:(s,h)=>{status=s;for(const [k,v] of Object.entries(h||{}))responseHeaders[k.toLowerCase()]=v;},end:value=>{data=value===undefined?'':String(value);}};
 await env.app.handler(req,res);let json;try{json=JSON.parse(data);}catch(_){}
 return {status,headers:responseHeaders,data,json};
}
function capability(env,{key=crypto.randomBytes(32).toString('hex'),expiresAt=Date.now()+60000}={}){
 fs.writeFileSync(path.join(env.runtime,'access.json'),JSON.stringify({key,expiresAt}),{mode:0o600});return key;
}
async function enter(env){
 const key=capability(env),response=await call(env,'/integration/access',{method:'POST',body:{key}});
 assert.equal(response.status,200);const cookie=response.headers['set-cookie'].split(';')[0];return {cookie,key,response};
}
async function login(env,cookie,unionId='local-integration-reviewer'){
 const response=await call(env,'/api/login-dev',{method:'POST',cookie,body:{unionId}});
 assert.equal(response.status,200);assert.ok(response.json.token);return response.json.token;
}

test('入口一次性凭据、HttpOnly Cookie、过期与错误凭据 fail closed',async t=>{
 const env=setup(t);
 const landing=await call(env,'/');assert.equal(landing.status,200);assert.match(landing.data,/本机专属入口/);assert.doesNotMatch(landing.data,/fictional integration test/);
 const key=capability(env);
 assert.equal((await call(env,'/integration/access',{method:'POST',body:{key:'not-a-capability'}})).status,401);
 assert.equal(fs.existsSync(path.join(env.runtime,'access.json')),true);
 const entered=await call(env,'/integration/access',{method:'POST',body:{key}});
 assert.equal(entered.status,200);assert.match(entered.headers['set-cookie'],/HttpOnly/);assert.match(entered.headers['set-cookie'],/SameSite=Strict/);
 assert.equal(fs.existsSync(path.join(env.runtime,'access.json')),false);
 assert.equal((await call(env,'/integration/access',{method:'POST',body:{key}})).status,401);
 const expired=capability(env,{expiresAt:Date.now()-1});assert.equal((await call(env,'/integration/access',{method:'POST',body:{key:expired}})).status,401);
 const cookie=entered.headers['set-cookie'].split(';')[0];assert.match((await call(env,'/',{cookie})).data,/fictional integration test/);
 assert.match((await call(env,'/integration/enter',{cookie})).data,/本机专属入口/,'再次打开仍消费并移除一次性入口');
});

test('固定本机地址和端口：错误 Host、跨源请求与代理头一律拒绝',async t=>{
 const env=setup(t),{cookie}=await enter(env);
 for(const options of [
  {host:'localhost:'+env.config.port},{host:'127.0.0.1:8086'},{host:'malicious.invalid:'+env.config.port},
  {remote:'10.0.0.5'},{headers:{origin:'https://malicious.invalid'}},{headers:{origin:'http://127.0.0.1:8086'}},
  {headers:{'x-forwarded-for':'127.0.0.1'}},{headers:{forwarded:'for=127.0.0.1'}},
  {headers:{'x-forwarded-host':'127.0.0.1'}},{headers:{'x-forwarded-proto':'http'}}
 ])assert.equal((await call(env,'/api/config',{cookie,...options})).status,403,JSON.stringify(options));
 assert.equal((await call(env,'/api/config',{cookie,headers:{origin:`http://127.0.0.1:${env.config.port}`}})).status,200);
});

test('访问入口与业务登录分层保护，未授权身份及遗留凭据文件不外露',async t=>{
 const env=setup(t),projectURL='/api/tables/'+TABLES.projects+'/records';
 for(const url of ['/api/config','/api/dev-identities',projectURL,'/api/settings','/app.js','/access.json','/.env','/data/backend-state.json']){
  const response=await call(env,url);assert.equal(response.status,401,url);assert.equal(response.json.code,'INTEGRATION_ACCESS_REQUIRED');
 }
 const {cookie}=await enter(env);
 const config=await call(env,'/api/config',{cookie});assert.equal(config.json.integration,true);assert.equal(config.json.demo,false);assert.equal(config.json.readOnly,true);assert.equal(config.json.corpId,'');
 for(const url of [projectURL,'/api/settings'])assert.equal((await call(env,url,{cookie})).status,401,url);
 assert.equal((await call(env,'/api/login-dev',{method:'POST',cookie,body:{unionId:'unregistered-person'}})).status,403);
 for(const url of ['/access.json','/.env','/data/backend-state.json'])assert.equal((await call(env,url,{cookie})).status,404,url);
 const token=await login(env,cookie);
 assert.equal((await call(env,projectURL,{token})).status,401,'Bearer alone must not bypass local gate');
});

test('负责人可核对全表，PM 仅见负责项目和待认领沟通，金额未知与零保留',async t=>{
 const env=setup(t),{cookie}=await enter(env),owner=await login(env,cookie),pm=await login(env,cookie,'demo-pm-1');
 const projects='/api/tables/'+TABLES.projects+'/records',payments='/api/tables/'+TABLES.payments+'/records';
 assert.equal((await call(env,projects,{cookie,token:owner})).json.records.length,2);
 assert.deepEqual((await call(env,projects,{cookie,token:pm})).json.records.map(r=>r.id),['demo-project-1']);
 assert.equal((await call(env,'/api/tables/'+TABLES.comms+'/records',{cookie,token:pm})).json.records.length,1);
 const rows=(await call(env,payments,{cookie,token:owner})).json.records;
 assert.equal(rows[0].fields['实际回款金额'],null);assert.equal(rows[1].fields['实际回款金额'],0);
 assert.deepEqual((await call(env,payments,{cookie,token:pm})).json.records.map(r=>r.id),['payment-1']);
 assert.equal(env.app.config.demo,false);assert.equal(env.app.config.readOnly,true);assert.equal(env.app.config.dataDir,path.join(env.runtime,'data','app'));
 assert.equal(env.app.legacy,undefined);assert.equal(env.app.startSyncWorker,undefined);
});

test('所有业务修改与旧表路径拒绝，适配器和本地存储都不发生写入',async t=>{
 const env=setup(t),{cookie}=await enter(env),token=await login(env,cookie);
 const stateBefore=fs.readFileSync(env.app.store.filename,'utf8'),snapshotBefore=JSON.stringify(env.snapshot);let adapterWrites=0;
 for(const name of ['create','update','delete'])env.app.adapter[name]=async()=>{adapterWrites++;throw Error('must never call adapter writes');};
 const table='/api/tables/'+TABLES.projects+'/records';
 for(const [url,method] of [[table,'POST'],[table,'PUT'],[table+'/delete','POST'],['/api/settings','PUT'],['/api/login','POST'],['/api/projects/demo-project-1/workload','PUT'],['/api/projects/demo-project-1/workload/reconcile','POST']]){
  const result=await call(env,url,{method,cookie,token,body:{records:[{fields:{'项目名称':'should never persist'}}]}});
  assert.ok([403,503].includes(result.status),url+': '+result.status);
  assert.ok(['INTEGRATION_READ_ONLY','INTEGRATION_PENDING'].includes(result.json.code),url);
 }
 for(const [url,method] of [['/api/legacy-sync/status','GET'],['/api/legacy-sync/preview','POST'],['/api/legacy-sync/run','POST']]){
  const result=await call(env,url,{method,cookie,token,body:method==='GET'?undefined:{}});assert.equal(result.status,403);assert.equal(result.json.code,'INTEGRATION_SYNC_DISABLED');
 }
 assert.equal(adapterWrites,0);assert.equal(fs.readFileSync(env.app.store.filename,'utf8'),stateBefore);assert.equal(JSON.stringify(env.snapshot),snapshotBefore);
});

test('未知表明确拒绝，未接入模块明确提示而不是成功返回伪空数据',async t=>{
 const env=setup(t),{cookie}=await enter(env),token=await login(env,cookie);
 const unknown=await call(env,'/api/tables/not-an-allowed-table/records',{cookie,token});assert.equal(unknown.status,404);assert.equal(unknown.json.code,'UNKNOWN_TABLE');
 for(const url of ['/api/projects/demo-project-1/workload','/api/projects/demo-project-1/workload/attachments/file','/api/project-history/demo-project-1','/api/audit']){
  const response=await call(env,url,{cookie,token});assert.equal(response.status,503,url);assert.equal(response.json.code,'INTEGRATION_PENDING');assert.equal(response.json.records,undefined);
 }
});

test('退出后的 Bearer 不可重放，其他会话保留',async t=>{
 const env=setup(t),{cookie}=await enter(env),token=await login(env,cookie),second=await login(env,cookie),url='/api/tables/'+TABLES.projects+'/records';
 assert.equal((await call(env,url,{cookie,token})).status,200);
 assert.equal((await call(env,'/api/logout',{method:'POST',cookie,token,body:{}})).status,200);
 assert.equal((await call(env,url,{cookie,token})).status,401);
 assert.equal((await call(env,url,{cookie,token:second})).status,200);
});

test('独立环境的 Cookie、Bearer、持久目录互不通用',async t=>{
 const first=setup(t),second=setup(t,{port:18095}),one=await enter(first),two=await enter(second);
 const token=await login(first,one.cookie),url='/api/tables/'+TABLES.projects+'/records';
 assert.notEqual(one.cookie.split('=')[0],two.cookie.split('=')[0]);assert.notEqual(first.app.store.filename,second.app.store.filename);
 assert.equal((await call(second,'/api/config',{cookie:one.cookie})).status,401);
 assert.equal((await call(second,url,{cookie:two.cookie,token})).status,401);
 assert.equal((await call(first,url,{cookie:one.cookie,token})).status,200);
});

test('快照适配器只读、克隆返回，错误 Base/核心表/监听地址拒绝启动',async t=>{
 const env=setup(t),adapter=createSnapshotAdapter(env.snapshot),before=JSON.stringify(env.snapshot);
 const rows=await adapter.list(TABLES.projects);rows[0].fields['项目名称']='local caller mutation';assert.equal(JSON.stringify(env.snapshot),before);
 for(const operation of ['create','update','delete','login'])await assert.rejects(adapter[operation](TABLES.projects,[]),e=>e.status===403&&e.code==='INTEGRATION_READ_ONLY');
 await assert.rejects(adapter.list('unknown-table'),e=>e.status===404);
 const broken=structuredClone(env.snapshot);delete broken.tables.projects;assert.throws(()=>createSnapshotAdapter(broken),/缺少完整核心表/);
 assert.throws(()=>createReadOnlyEnvironment({...env,snapshot:{...env.snapshot,baseId:'different-base'}}),/Base 不一致/);
 assert.throws(()=>createReadOnlyEnvironment({...env,config:{...env.config,host:'0.0.0.0'}}),/本机独立端口/);
});

test('真实本机 HTTP 监听确实绑定入口保护 wrapper，而非原 createApp handler',async t=>{
 const env=setup(t),server=env.app.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const port=server.address().port;
 function get(url,host=`127.0.0.1:${env.config.port}`){return new Promise((resolve,reject)=>{
  const req=http.get({host:'127.0.0.1',port,path:url,headers:{host}},res=>{let data='';res.setEncoding('utf8');res.on('data',value=>{data+=value;});res.on('end',()=>resolve({status:res.statusCode,json:JSON.parse(data)}));});req.on('error',reject);
 });}
 const guarded=await get('/api/config');assert.equal(guarded.status,401);assert.equal(guarded.json.code,'INTEGRATION_ACCESS_REQUIRED');
 assert.equal((await get('/integration/health','malicious.invalid:'+port)).status,403);
 const health=await get('/integration/health');assert.equal(health.status,200);assert.equal(health.json.mode,'integration');assert.equal(health.json.readOnly,true);assert.equal(health.json.instanceId,env.config.instanceId);
});
