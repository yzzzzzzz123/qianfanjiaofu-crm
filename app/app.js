'use strict';
const path=require('node:path');
const {createApp,configFromEnv,loadDotEnv,createNotableAdapter,sendJSON}=require('./server');
const {createDemoAdapter}=require('./lib/backend-adapter');
const {LegacySync}=require('./lib/legacy-sync');
const legacyConfig=require('./config/legacy-sync.json');
const {acquireRuntimeLock}=require('./lib/runtime-lock');
const {isServerRuntime}=require('./lib/server-runtime');
function createIntegratedApp(options={}){
  const env=options.env||{},config={...configFromEnv(env),...(options.config||{})};
  let legacy;
  const app=createApp({...options,config,
    afterWrite:async event=>{legacy.markDirty();if(options.afterWrite)await options.afterWrite(event);},
    handleLegacy:async(req,res,{body,app:instance})=>{
      const route=new URL(req.url,'http://localhost').pathname;
      if(route==='/api/legacy-sync/status'&&req.method==='GET')return sendJSON(res,200,legacy.status());
      if(route==='/api/legacy-sync/preview'&&req.method==='POST')return sendJSON(res,200,await legacy.preview());
      if(route==='/api/legacy-sync/run'&&req.method==='POST'){
        if(instance.config.readOnly)return sendJSON(res,403,{error:'系统处于只读模式，不能执行旧表回写'});
        return sendJSON(res,200,await legacy.run({planId:body?.planId}));
      }
      return sendJSON(res,404,{error:'同步接口不存在'});
    }});
  let target=options.legacyAdapter;
  if(!target&&config.demo){app.store.mutate(s=>{s.records[legacyConfig.projectTable]??=[];s.records[legacyConfig.opsTable]??=[];});target=createDemoAdapter(app.store);}
  else if(!target)target=createNotableAdapter({...config,baseId:legacyConfig.baseId},options.fetch);
  legacy=new LegacySync({source:app.adapter,target,stateFile:options.legacyStateFile||path.join(config.dataDir,'legacy-sync.json'),enabled:config.demo||env.LEGACY_SYNC_ENABLED==='true',readOnly:config.readOnly,sourceBaseId:config.baseId,allowAutomatic:()=>!config.demo && isServerRuntime(),projectMap:config.demo?{}:undefined});
  app.legacy=legacy;
  app.startSyncWorker=()=>{
    if(app.syncTimer || config.demo || config.readOnly || !legacy.enabled || !isServerRuntime())return;
    const ms=Math.max(30,Number(env.LEGACY_SYNC_INTERVAL_SECONDS)||60)*1000;
    app.syncTimer=setInterval(()=>{
      if(!legacy.enabled||config.readOnly||!legacy.state.initialized)return;
      legacy.run({automatic:true}).catch(error=>console.warn('旧表回写未完成：'+error.message));
    },ms);app.syncTimer.unref();
  };
  app.stopSyncWorker=()=>{clearInterval(app.syncTimer);app.syncTimer=null;};
  return app;
}
if(require.main===module){
  // 演示明确不加载真实连接配置；生产由 .env 或进程环境提供配置。
  if(process.env.MODE!=='demo')loadDotEnv(path.join(__dirname,'.env'));
  let release;
  try{
    const config=configFromEnv(process.env);
    if(!config.demo){
      const required=['DINGTALK_APP_KEY','DINGTALK_APP_SECRET','DINGTALK_CORP_ID','BASE_ID','OPERATOR_UNION','OWNER_UNION','SESSION_SECRET'];
      const missing=required.filter(k=>!process.env[k]?.trim());
      if(missing.length)throw Error('请先填写 .env 中的 '+missing.join('、')+'；只看演示请运行 npm run demo');
      if(process.env.SESSION_SECRET.length<32)throw Error('SESSION_SECRET 至少需要 32 个字符');
    }
    release=acquireRuntimeLock(config.dataDir);process.once('exit',()=>release?.());
    const app=createIntegratedApp({env:process.env,config});
    const server=app.listen(app.config.port,app.config.host,()=>{app.startSyncWorker();console.log(`交付项目管理系统：http://${app.config.host}:${app.config.port}（${app.config.demo?'虚构演示数据':'钉钉正式数据'}）`);});
    server.once('error',error=>{app.stopSyncWorker();release?.();console.error('启动失败：'+error.message);process.exitCode=1;});
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{app.stopSyncWorker();server.close(()=>process.exit(0));});
  }
  catch(error){release?.();console.error('启动失败：'+error.message);process.exitCode=1;}
}
module.exports={createIntegratedApp};
