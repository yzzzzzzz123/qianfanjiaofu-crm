'use strict';
// Local, read-only integration harness. Never initializes the legacy sync worker.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createApp,isLoopback,readBody,sendJSON}=require('../server');
const {TABLES}=require('./backend-adapter');
const {AppError}=require('./backend-store');

function createSnapshotAdapter(snapshot){
  const records=new Map();
  for(const [key,id] of Object.entries(TABLES)){
    const table=snapshot.tables?.[key];
    if(table?.id!==id||!Array.isArray(table.records))throw Error('联调快照缺少完整核心表：'+key);
    records.set(id,table.records);
  }
  const denied=async()=>{throw new AppError(403,'INTEGRATION_READ_ONLY','联调环境只读，未开放云端写入');};
  return {async list(id){if(!records.has(id))throw new AppError(404,'UNKNOWN_TABLE','未知数据表');return structuredClone(records.get(id));},create:denied,update:denied,delete:denied,login:denied};
}

const accessScript=`'use strict';
const form=document.querySelector('form'),message=document.getElementById('message');
const launchKey=new URLSearchParams(location.hash.slice(1)).get('key');
history.replaceState(null,'',location.pathname);
async function enter(key){
 message.textContent='正在验证本机访问凭据…';
 try{const r=await fetch('/integration/access',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key})});
 const j=await r.json();if(!r.ok)throw Error(j.error);location.replace('/');}
 catch(e){message.textContent=e.message;form.hidden=false;}
}
form.addEventListener('submit',e=>{e.preventDefault();enter(document.getElementById('key').value.trim());});
if(launchKey){form.hidden=true;enter(launchKey);}
`;
const accessHTML=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>交付管理 · 独立联调</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0118;color:#d2d0dd;font:16px system-ui}main{max-width:540px;padding:36px;border:1px solid #ffffff1a;border-radius:16px;background:#ffffff0f}h1{font-size:24px;color:white}p{line-height:1.8;color:#b7a4fb}input,button{font:inherit;padding:12px;border-radius:999px;border:1px solid #ffffff30;background:#ffffff0f;color:white}input{width:65%}button{background:#713dff;cursor:pointer}small{display:block;margin-top:20px;line-height:1.8;color:#9b96b0}</style><main><h1>独立联调环境</h1><p>真实钉钉数据快照 · 只读核对</p><p id="message">请双击项目目录中的“打开联调环境.command”，通过本机专属入口进入。</p><form><input id="key" type="password" autocomplete="off" aria-label="本机访问码" placeholder="本机访问码" required><button>进入</button></form><small>仅限当前电脑访问。正式钉钉免登、云端保存与旧表回写尚未开放。此入口不会读取或修改演示环境。</small></main><script src="/integration/access.js" defer></script></html>`;

function createReadOnlyEnvironment({runtime,config,snapshot}){
  if(config.host!=='127.0.0.1'||!Number.isInteger(config.port)||config.port<1024||config.port>65535)throw Error('联调环境只允许本机独立端口');
  if(snapshot.format!==1||snapshot.baseId!==config.baseId)throw Error('快照与联调 Base 不一致');
  const cookies=new Map(),cookieName='delivery_integration_'+config.instanceId.replace(/-/g,'');
  const app=createApp({config:{demo:false,mode:'integration',readOnly:true,devLogin:true,host:config.host,port:config.port,corpId:'',baseId:config.baseId,owners:['local-integration-reviewer'],sessionSecret:crypto.randomBytes(32).toString('hex'),dataDir:path.join(runtime,'data','app'),publicDir:path.join(runtime,'release','public')},adapter:createSnapshotAdapter(snapshot)});
  const handler=app.handler;
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"};
  function html(res){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'});res.end(accessHTML);}
  function authorized(req){
    const now=Date.now();for(const [key,exp] of cookies)if(exp<=now)cookies.delete(key);
    const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='));
    return !!cookie&&cookies.has(cookie.slice(cookieName.length+1));
  }
  app.handler=async(req,res)=>{
    try{
      if(!isLoopback(req)||req.headers.host!==`127.0.0.1:${config.port}`||req.headers['x-forwarded-host']||req.headers['x-forwarded-proto'])return sendJSON(res,403,{code:'LOCAL_ONLY',error:'联调环境仅接受本机直连'});
      const url=new URL(req.url,'http://localhost'),p=url.pathname,m=req.method;
      if(req.headers.origin&&req.headers.origin!==`http://127.0.0.1:${config.port}`)return sendJSON(res,403,{code:'ORIGIN_REJECTED',error:'请求来源不匹配'});
      if(p==='/integration/health'&&m==='GET')return sendJSON(res,200,{ok:true,mode:'integration',readOnly:true,legacySync:false,instanceId:config.instanceId,pid:process.pid});
      if(p==='/integration/enter'&&m==='GET')return html(res);
      if(p==='/integration/access.js'&&m==='GET'){res.writeHead(200,{...headers,'Content-Type':'text/javascript; charset=utf-8'});return res.end(accessScript);}
      if(p==='/integration/access'&&m==='POST'){
        const body=await readBody(req,2048);let expected;
        try{expected=JSON.parse(fs.readFileSync(path.join(runtime,'access.json'),'utf8'));}catch(_){return sendJSON(res,401,{error:'请重新运行“打开联调环境”生成访问入口'});}
        const supplied=typeof body.key==='string'?body.key:'';
        const valid=/^[a-f0-9]{64}$/.test(supplied)&&expected.expiresAt>Date.now()&&typeof expected.key==='string'&&expected.key.length===supplied.length&&crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected.key));
        if(!valid)return sendJSON(res,401,{error:'访问入口无效或已过期，请重新打开联调环境'});
        fs.unlinkSync(path.join(runtime,'access.json')); // Single-use local capability; never in server logs.
        const session=crypto.randomBytes(32).toString('hex');cookies.set(session,Date.now()+12*3600000);
        res.setHeader('Set-Cookie',`${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
        return sendJSON(res,200,{ok:true});
      }
      if(!authorized(req)){if((p==='/'||p==='/index.html')&&m==='GET')return html(res);return sendJSON(res,401,{code:'INTEGRATION_ACCESS_REQUIRED',error:'请通过本机专属入口进入联调环境'});}
      if(p==='/api/config'&&m==='GET')return sendJSON(res,200,{corpId:'',demo:false,readOnly:true,devLogin:true,integration:true,capturedAt:snapshot.capturedAt});
      if(p.startsWith('/api/legacy-sync'))return sendJSON(res,403,{code:'INTEGRATION_SYNC_DISABLED',error:'独立联调环境未启用旧表回写'});
      if(/^\/api\/projects\/[^/]+\/workload(?:\/|$)/.test(p)||p.startsWith('/api/project-history/')||p==='/api/audit')return sendJSON(res,503,{code:'INTEGRATION_PENDING',error:'此模块的云端读取适配待联调，当前不展示本地空数据代替云端记录'});
      if(p.startsWith('/api/')&&!['GET','HEAD'].includes(m)&&!(m==='POST'&&['/api/login-dev','/api/logout'].includes(p)))return sendJSON(res,403,{code:'INTEGRATION_READ_ONLY',error:'联调环境只读，保存、上传、删除和同步均未开放'});
      return await handler(req,res);
    }catch(error){return sendJSON(res,error.status||500,{code:error.code||'INTEGRATION_ERROR',error:error.status?error.message:'联调服务异常，请检查本机环境'});}
  };
  // createApp.listen closes over its original handler; bind this wrapper explicitly.
  app.listen=(...args)=>require('node:http').createServer(app.handler).listen(...args);
  return app;
}
module.exports={createSnapshotAdapter,createReadOnlyEnvironment};
