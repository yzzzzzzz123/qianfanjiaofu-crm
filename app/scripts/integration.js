'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const runtime=path.join(root,'.private','integration-20261019');
const configFile=path.join(runtime,'config.json');
const lockFile=path.join(runtime,'data','app','server.lock');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function writeJSON(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600});fs.renameSync(temp,file);}
function config(){return JSON.parse(fs.readFileSync(configFile,'utf8'));}
async function health(c){try{const r=await fetch(`http://${c.host}:${c.port}/integration/health`,{signal:AbortSignal.timeout(1500)});if(!r.ok)return null;const j=await r.json();return j.instanceId===c.instanceId&&j.mode==='integration'?j:null;}catch(_){return null;}}
function stopped(){if(fs.existsSync(lockFile))throw Error('联调服务仍有运行锁，请先运行 npm run integration:stop；不会覆盖正在使用的快照。');}
function buildRelease(){
  const dest=path.join(runtime,'release');fs.mkdirSync(dest,{recursive:true,mode:0o700});
  const manifest={createdAt:new Date().toISOString(),files:[],adaptations:['只在独立副本显示联调快照标记及身份模拟说明；业务逻辑不变']};
  function copy(rel){const src=path.join(root,rel),stat=fs.lstatSync(src);if(stat.isSymbolicLink())throw Error('联调副本拒绝符号链接');if(stat.isDirectory()){fs.mkdirSync(path.join(dest,rel),{recursive:true,mode:0o700});for(const name of fs.readdirSync(src))copy(path.join(rel,name));}else{fs.mkdirSync(path.dirname(path.join(dest,rel)),{recursive:true,mode:0o700});fs.copyFileSync(src,path.join(dest,rel));fs.chmodSync(path.join(dest,rel),0o600);manifest.files.push({path:rel,sourceSha256:hash(src)});}}
  for(const rel of ['server.js','lib','public','config','scripts/integration-server.js'])copy(rel);
  const appFile=path.join(dest,'public','app.js');let text=fs.readFileSync(appFile,'utf8');
  const old="if(flag){flag.hidden=!appConfig.demo;flag.textContent='演示环境 · 全部为虚构数据';}";
  if(!text.includes(old))throw Error('网页环境标记已变化，请重新核对副本适配');
  text=text.replace(old,"if(flag){flag.hidden=false;flag.textContent='只读联调 · 钉钉快照 '+new Date(appConfig.capturedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});}");
  text=text.replace('联调模式：请选择已登记身份。','本机只读联调：选择核对视角（身份模拟，尚非钉钉免登）。');
  fs.writeFileSync(appFile,text,{mode:0o600});
  for(const row of manifest.files)row.releaseSha256=hash(path.join(dest,row.path));
  writeJSON(path.join(runtime,'release-manifest.json'),manifest);
}
function init(){
  if(fs.existsSync(runtime))throw Error('独立联调目录已存在；保留原环境，不覆盖。');
  fs.mkdirSync(runtime,{recursive:true,mode:0o700});
  const schema=JSON.parse(fs.readFileSync(path.join(root,'config','dingtalk-schema.json')));
  const c={format:1,instanceId:crypto.randomUUID(),createdAt:new Date().toISOString(),host:'127.0.0.1',port:8094,baseId:schema.baseId,profile:process.env.DWS_PROFILE||'',dws:process.env.DWS_BIN||'dws',readOnly:true,legacySync:false,source:'dws-readonly-snapshot'};
  writeJSON(configFile,c);buildRelease();
  console.log('已创建独立联调副本。配置、代码、数据和运行日志均在 .private/integration-20261019；未读取根目录 .env。');
}
async function refresh(){
  stopped();const c=config();const {collectSnapshot}=require('../lib/integration-snapshot');
  const schema=JSON.parse(fs.readFileSync(path.join(runtime,'release','config','dingtalk-schema.json')));
  console.log('正在只读获取钉钉 15 张表；完整读取成功后才更新本地快照。');
  const snapshot=await collectSnapshot({schema,profile:c.profile,dws:c.dws});
  const target=path.join(runtime,'data','source-snapshot.json');
  if(fs.existsSync(target)){const backup=path.join(runtime,'snapshots','source-'+Date.now()+'.json');fs.mkdirSync(path.dirname(backup),{recursive:true,mode:0o700});fs.copyFileSync(target,backup);fs.chmodSync(backup,0o600);}
  writeJSON(target,snapshot);
  writeJSON(path.join(runtime,'read-verification.json'),{capturedAt:snapshot.capturedAt,baseId:c.baseId,complete:true,counts:snapshot.counts,sha256:hash(target),cloudWrites:0,coreTablesConsumed:8,supplementalTablesPending:7});
  console.log(JSON.stringify({capturedAt:snapshot.capturedAt,counts:snapshot.counts,cloudWrites:0}));
}
async function start(){
  const c=config(),current=await health(c);if(current){console.log('独立联调环境已在运行。');return;}
  stopped();if(!fs.existsSync(path.join(runtime,'data','source-snapshot.json')))throw Error('请先运行 npm run integration:refresh 获取完整数据快照。');
  const log=fs.openSync(path.join(runtime,'server.log'),'a',0o600);
  const child=spawn(process.execPath,[path.join(runtime,'release','scripts','integration-server.js'),runtime],{cwd:runtime,detached:true,stdio:['ignore',log,log],env:{PATH:process.env.PATH||'/usr/bin:/bin',TZ:'Asia/Shanghai'}});child.unref();fs.closeSync(log);
  for(let n=0;n<30;n++){await pause(250);const state=await health(c);if(state){console.log(`独立联调已启动：http://${c.host}:${c.port}/（真实数据快照，只读）`);return;}}
  throw Error('独立联调启动未确认，请查看专属 server.log。演示环境未做操作。');
}
async function stop(){
  const c=config(),h=await health(c);
  if(!fs.existsSync(lockFile)){if(h)throw Error('发现未持有专属锁的服务，不发送停止信号。');console.log('独立联调环境已停止。');return;}
  const lock=JSON.parse(fs.readFileSync(lockFile));
  if(!h||h.pid!==lock.pid)throw Error('进程与专属环境身份不一致，拒绝停止其他进程；请人工核对运行锁。');
  process.kill(lock.pid,'SIGTERM');
  for(let n=0;n<40;n++){await pause(250);if(!fs.existsSync(lockFile)){console.log('独立联调环境已停止；快照与记录保留。');return;}}
  throw Error('停止尚未确认，未强制结束进程。');
}
async function open(){
  await start();const c=config(),key=crypto.randomBytes(32).toString('hex');
  writeJSON(path.join(runtime,'access.json'),{key,expiresAt:Date.now()+5*60000});
  // Fragment is consumed by the local page; never sent in HTTP URLs or logs.
  const url=`http://${c.host}:${c.port}/integration/enter#key=${key}`;
  await new Promise((resolve,reject)=>{const child=spawn('/usr/bin/open',[url],{stdio:'ignore'});child.once('error',()=>reject(Error('浏览器打开失败')));child.once('exit',code=>code?reject(Error('浏览器打开失败')):resolve());});
  console.log('已打开本机专属入口；入口有效期 5 分钟，使用一次后失效。');
}
async function status(){const c=config(),h=await health(c);console.log(JSON.stringify({running:!!h,url:`http://${c.host}:${c.port}/`,readOnly:true,legacySync:false,...(fs.existsSync(path.join(runtime,'read-verification.json'))?JSON.parse(fs.readFileSync(path.join(runtime,'read-verification.json'))):{})},null,2));}
const commands={init,refresh,start,stop,open,status};
async function main(){const fn=commands[process.argv[2]];if(!fn)throw Error('可用操作：init / refresh / start / stop / open / status');await fn();}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={runtime,buildRelease};
