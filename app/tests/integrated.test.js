'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{Readable}=require('node:stream');
const {createIntegratedApp}=require('../app');
const {TABLES}=require('../lib/backend-adapter');
const legacyConfig=require('../config/legacy-sync.json');
async function request(app,url,method='GET',body,token){
 const req=Readable.from(body?[JSON.stringify(body)]:[]);Object.assign(req,{url,method,headers:{host:'localhost',...(token?{authorization:'Bearer '+token}:{})},socket:{remoteAddress:'127.0.0.1'}});let status,result;
 await app.handler(req,{writeHead(n){status=n;},end(text){result=JSON.parse(String(text));}});return {status,body:result};
}
test('统一入口联调：负责人首轮预览回写、PM修改进入同步、重复运行不重复新增',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-integrated-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=createIntegratedApp({env:{MODE:'demo',DATA_DIR:dir},config:{verifyDelays:[0]}});
 const owner=(await request(app,'/api/login-dev','POST',{unionId:'demo-owner'})).body.token;
 const pm=(await request(app,'/api/login-dev','POST',{unionId:'demo-pm-1'})).body.token;
 assert.equal((await request(app,'/api/legacy-sync/preview','POST',{},pm)).status,403);
 assert.equal((await request(app,'/api/legacy-sync/run','POST',{},owner)).body.code,'LEGACY_SYNC_PLAN_CHANGED');
 const preview=await request(app,'/api/legacy-sync/preview','POST',{},owner);assert.equal(preview.body.counts.create,2);
 const run=await request(app,'/api/legacy-sync/run','POST',{planId:preview.body.planId},owner);assert.equal(run.status,200);assert.equal(run.body.applied,2);
 const projects=(await request(app,'/api/tables/'+TABLES.projects+'/records','GET',undefined,pm)).body.records,p=projects[0];
 const update=await request(app,'/api/tables/'+TABLES.projects+'/records','PUT',{records:[{id:p.id,version:p._version,fields:{'项目名称':'虚构联调项目更名'}}]},pm);assert.equal(update.status,200);
 assert.equal((await request(app,'/api/legacy-sync/status','GET',undefined,owner)).body.pending,true);
 app.startSyncWorker();
 assert.equal(app.syncTimer,undefined);
 await assert.rejects(app.legacy.run({automatic:true}),error=>error.code==='SERVER_RUNTIME_REQUIRED');
 async function confirmManual(){
   const review=await request(app,'/api/legacy-sync/preview','POST',{},owner);
   const verified=await request(app,'/api/legacy-sync/run','POST',{planId:review.body.planId},owner);
   assert.equal(verified.status,200);
 }
 await confirmManual();
 const old=app.store.get().records[legacyConfig.projectTable];assert.equal(old.length,2);assert.equal(old.find(r=>r.fields['新系统项目ID']===p.id).fields['项目名称'],'虚构联调项目更名');
 await confirmManual();assert.equal(app.store.get().records[legacyConfig.projectTable].length,2);
 app.config.readOnly=true;assert.equal((await request(app,'/api/legacy-sync/run','POST',{planId:'x'},owner)).status,403);
});
