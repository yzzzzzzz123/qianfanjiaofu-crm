'use strict';
// 单进程 BFF；真实凭据仅由启动入口显式加载，测试导入本模块不会读取 .env。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {AppError,createStore,version} = require('./lib/backend-store');
const {TABLES,demoRecords,createDemoAdapter,createNotableAdapter} = require('./lib/backend-adapter');
const {createService,choice,active} = require('./lib/backend-core');
const {createWorkloadService}=require('./lib/workload-service');
function loadDotEnv(filename,env=process.env) {
  if(!fs.existsSync(filename)) return;
  for(const line of fs.readFileSync(filename,'utf8').split(/\r?\n/)) {
    const match=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);if(!match) continue;
    let value=match[2];if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'"))) value=value.slice(1,-1);
    if(env[match[1]]===undefined) env[match[1]]=value;
  }
}
function configFromEnv(env={}) {
  const demo=env.MODE==='demo';
  return {demo,mode:demo?'demo':'production',tables:{...TABLES,projects:env.PROJECT_TABLE||TABLES.projects,members:env.MEMBER_TABLE||TABLES.members},
    appKey:env.DINGTALK_APP_KEY||'',appSecret:env.DINGTALK_APP_SECRET||'',corpId:demo?'demo-corp':env.DINGTALK_CORP_ID||'',baseId:env.BASE_ID||'',operator:env.OPERATOR_UNION||'',
    owners:demo?['demo-owner']:(env.OWNER_UNION||'').split(',').map(s=>s.trim()).filter(Boolean),
    sessionSecret:env.SESSION_SECRET||crypto.randomBytes(32).toString('hex'),
    readOnly:env.READ_ONLY===undefined?!demo:env.READ_ONLY!=='false',devLogin:demo||env.DEV_LOGIN==='true',
    host:env.HOST||'127.0.0.1',port:Number(env.PORT||8081),verifyDelays:[0,200,500,1000,2000],
    dataDir:env.DATA_DIR||path.join(__dirname,'data',demo?'demo':'production'),publicDir:path.join(__dirname,'public')};
}
function tokenFor(user,secret) {
  const body=Buffer.from(JSON.stringify({...user,sid:crypto.randomUUID(),exp:Date.now()+12*3600000})).toString('base64url');
  return body+'.'+crypto.createHmac('sha256',secret).update(body).digest('base64url');
}
function verifyToken(token,secret) {
  if(typeof token!=='string'||token.split('.').length!==2) return null;
  const [body,signature]=token.split('.');const expected=crypto.createHmac('sha256',secret).update(body).digest('base64url');
  if(!/^[A-Za-z0-9_-]{43}$/.test(signature)||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected))) return null;
  try{const data=JSON.parse(Buffer.from(body,'base64url').toString());return data.exp>Date.now()?data:null;}catch(_){return null;}
}
function sendJSON(res,status,body) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));}
async function readBody(req,maxBytes=1024*1024) {
  const chunks=[];let bytes=0;for await(const chunk of req) {const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=buffer.length;if(bytes>maxBytes)throw new AppError(413,'BODY_TOO_LARGE','请求内容过大');chunks.push(buffer);}const data=Buffer.concat(chunks).toString('utf8');
  try{const body=JSON.parse(data||'{}');if(!body||typeof body!=='object'||Array.isArray(body)) throw new Error();return body;}catch(_){throw new AppError(400,'INVALID_JSON','请求必须为有效 JSON 对象');}
}
function isLoopback(req) {
  const addr=req.socket?.remoteAddress||'';
  let host;try{host=new URL('http://'+(req.headers.host||'')).hostname;}catch(_){return false;}
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(addr)&&['127.0.0.1','localhost','[::1]'].includes(host)&&!req.headers['x-forwarded-for']&&!req.headers.forwarded;
}
function createApp(options={}) {
  const config={...configFromEnv(options.env||{}),...(options.config||{})};config.tables={...TABLES,...config.tables};
  const initial={audit:[],history:{},settings:{weights:{progress:30,cost:20,risk:20,customer:15,business:15}},records:config.demo?demoRecords(config.tables):{}};
  const store=options.store||createStore(config.dataDir,initial);
  const adapter=options.adapter||(config.demo?createDemoAdapter(store):createNotableAdapter(config,options.fetch));
  const service=createService({config,adapter,store,afterWrite:options.afterWrite});
  const workload=createWorkloadService({config,service,store});
  const app={config,store,adapter,service,workload};
  // 单实例内撤销退出的令牌；保留到令牌自然过期，避免旧令牌被重放。
  const revokedTokens=new Map();
  const tokenKey=token=>crypto.createHash('sha256').update(token).digest('hex');
  function bearerToken(req) {const value=req.headers.authorization||'';return typeof value==='string'&&value.startsWith('Bearer ')?value.slice(7):'';}
  function pruneRevocations() {const now=Date.now();for(const [key,expires] of revokedTokens) if(expires<=now) revokedTokens.delete(key);}

  const staticFiles=new Map([['/','index.html'],['/index.html','index.html'],['/app.js','app.js'],['/form-guard.js','form-guard.js'],['/styles.css','styles.css'],['/theme-purple.css','theme-purple.css'],['/fonts/InterVariable.woff2','fonts/InterVariable.woff2'],['/favicon.ico','favicon.ico'],['/project-plan.js','project-plan.js'],['/plan-excel.js','plan-excel.js'],['/daily-workload.js','daily-workload.js'],['/workload-charts.js','workload-charts.js'],['/workload-charts.css','workload-charts.css'],['/gantt-updates.css','gantt-updates.css'],['/workload.js','workload.js'],['/workload-excel.js','workload-excel.js'],['/vendor/xlsx.mini.min.js','vendor/xlsx.mini.min.js']]);
  const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.ico':'image/x-icon','.woff2':'font/woff2'};
  async function auth(req) {
    const token=bearerToken(req);pruneRevocations();
    const identity=verifyToken(token,config.sessionSecret);
    if(!identity||revokedTokens.has(tokenKey(token))) throw new AppError(401,'UNAUTHENTICATED','请先登录，或登录已过期');
    return service.resolveUser(identity); // 每次请求重新确认角色与停用状态。
  }
  async function handler(req,res) {
    try {
      const url=new URL(req.url,'http://localhost'),p=url.pathname,method=req.method.toUpperCase();
      if(method==='OPTIONS') throw new AppError(405,'METHOD_NOT_ALLOWED','不支持跨域预检');
      if(!['GET','HEAD'].includes(method)&&req.headers.origin) {
        let origin;try{origin=new URL(req.headers.origin);}catch(_){throw new AppError(403,'ORIGIN_REJECTED','请求来源无效');}
        if(origin.host!==req.headers.host) throw new AppError(403,'ORIGIN_REJECTED','不允许跨站写入');
      }
      if(p==='/api/config'&&method==='GET') return sendJSON(res,200,{corpId:config.corpId,demo:config.demo,readOnly:config.readOnly,devLogin:config.devLogin&&isLoopback(req)});
      if(p==='/api/health'&&method==='GET') return sendJSON(res,200,{ok:true,demo:config.demo,readOnly:config.readOnly});
      if(p==='/api/logout'&&method==='POST') {
        const token=bearerToken(req);pruneRevocations();const identity=verifyToken(token,config.sessionSecret);
        if(identity) revokedTokens.set(tokenKey(token),identity.exp);
        return sendJSON(res,200,{ok:true});
      }
      if(p==='/api/dev-identities'&&method==='GET') {
        if(!config.devLogin||!isLoopback(req)) throw new AppError(403,'DEV_LOGIN_DISABLED','身份选择只允许本机演示或明确开启的本机联调');
        const rows=await service.listRaw(config.tables.members);
        const identities=rows.filter(r=>active(r.fields)&&choice(r.fields['角色'])==='项目经理').map(r=>({name:r.fields['姓名'],role:'项目经理',unionId:r.fields['钉钉UnionId'],userId:r.fields['钉钉UserId']}));
        config.owners.forEach(unionId=>identities.unshift({name:config.demo?'演示负责人':'部门负责人',role:'部门负责人',unionId,userId:''}));
        return sendJSON(res,200,{identities,demo:config.demo});
      }
      if((p==='/api/login'||p==='/api/login-dev')&&method==='POST') {
        const body=await readBody(req);let identity;
        if(p==='/api/login-dev') {
          if(!config.devLogin||!isLoopback(req)) throw new AppError(403,'DEV_LOGIN_DISABLED','身份选择只允许本机演示或明确开启的本机联调');
          identity={uni:String(body.unionId||'').trim(),uid:String(body.userId||'').trim(),name:''};
          if(!identity.uni&&!identity.uid) throw new AppError(400,'INVALID_INPUT','请选择登录身份');
        } else {if(config.demo) throw new AppError(400,'DEMO_MODE','演示模式请使用演示身份');if(typeof body.code!=='string'||!body.code) throw new AppError(400,'INVALID_INPUT','缺少免登授权码');identity=await adapter.login(body.code);}
        const user=await service.resolveUser(identity);
        return sendJSON(res,200,{token:tokenFor(user,config.sessionSecret),user:service.actorView(user),demo:config.demo});
      }
      if(p.startsWith('/api/')) {
        const actor=await auth(req);
        const work=p.match(/^\/api\/projects\/([^/]+)\/workload(?:\/(reconcile)|\/attachments\/([^/]+))?$/);
        if(work){
          let projectId,fileId;try{projectId=decodeURIComponent(work[1]);if(work[3])fileId=decodeURIComponent(work[3]);}catch(_){throw new AppError(400,'INVALID_INPUT','路径编码无效');}
          if(work[2]&&method==='POST')return sendJSON(res,200,await workload.reconcile(actor,projectId,await readBody(req)));
          if(fileId&&method==='GET'){
            const file=await workload.download(actor,projectId,fileId),extension=path.extname(file.name),encoded=encodeURIComponent(file.name).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
            res.writeHead(200,{'Content-Type':file.mime,'Content-Length':file.buffer.length,'Content-Disposition':`attachment; filename="workload-file${extension}"; filename*=UTF-8''${encoded}`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(file.buffer);
          }
          if(!work[2]&&!fileId){if(method==='GET')return sendJSON(res,200,await workload.read(actor,projectId));if(method==='PUT')return sendJSON(res,200,await workload.write(actor,projectId,await readBody(req,8*1024*1024)));}
          throw new AppError(405,'METHOD_NOT_ALLOWED','不支持的工作量操作方法');
        }
        const table=p.match(/^\/api\/tables\/([^/]+)\/records(\/delete)?$/);
        if(table) {
          if(method==='GET'&&!table[2]) return sendJSON(res,200,{records:await service.read(actor,table[1]),hasMore:false});
          const kind=table[2]?(method==='POST'?'delete':null):method==='POST'?'create':method==='PUT'?'update':null;
          if(!kind) throw new AppError(405,'METHOD_NOT_ALLOWED','不支持的操作方法');
          return sendJSON(res,200,await service.write(actor,table[1],kind,await readBody(req)));
        }
        if(p==='/api/settings') {
          if(method==='GET') return sendJSON(res,200,service.settings());
          if(method==='PUT') return sendJSON(res,200,await service.updateSettings(actor,await readBody(req)));
        }
        if(p==='/api/audit'&&method==='GET') return sendJSON(res,200,await service.audit(actor,url.searchParams.get('projectId')));
        const hist=p.match(/^\/api\/project-history\/([^/]+)$/);
        if(hist&&method==='GET') return sendJSON(res,200,await service.history(actor,decodeURIComponent(hist[1])));
        if(p.startsWith('/api/legacy-sync')) {
          if(actor.role!=='owner') throw new AppError(403,'FORBIDDEN','仅负责人可以管理旧表同步');
          if(options.handleLegacy) return await options.handleLegacy(req,res,{actor,body:method==='GET'?null:await readBody(req),app});
          throw new AppError(503,'LEGACY_SYNC_NOT_CONFIGURED','旧表同步尚未配置');
        }
        throw new AppError(404,'NOT_FOUND','接口不存在');
      }
      if(!['GET','HEAD'].includes(method)||!staticFiles.has(p)) throw new AppError(404,'NOT_FOUND','文件不存在');
      const target=path.join(config.publicDir,staticFiles.get(p));
      let buffer;try{buffer=await fs.promises.readFile(target);}catch(_){throw new AppError(404,'NOT_FOUND','页面文件不存在');}
      res.writeHead(200,{'Content-Type':mime[path.extname(target)],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','X-Frame-Options':'SAMEORIGIN'});res.end(method==='HEAD'?undefined:buffer);
    } catch(err) {sendJSON(res,err.status||500,{error:err.status?err.message:'服务异常，请查看服务器日志',code:err.code||'INTERNAL_ERROR',...(err.details||{})});}
  }
  app.handler=handler;app.listen=(...args)=>http.createServer(handler).listen(...args);return app;
}
if(require.main===module) {
  loadDotEnv(path.join(__dirname,'.env'));
  try {const app=createApp({env:process.env});app.listen(app.config.port,app.config.host,()=>console.log(`交付管理服务已启动：http://${app.config.host}:${app.config.port} 模式=${app.config.mode} 只读=${app.config.readOnly}`));}
  catch(err){console.error(err.message);process.exitCode=1;}
}
module.exports={createApp,configFromEnv,loadDotEnv,tokenFor,verifyToken,isLoopback,sendJSON,readBody,createNotableAdapter,version};
