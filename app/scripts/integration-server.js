'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createReadOnlyEnvironment}=require('../lib/integration-environment');
const {acquireRuntimeLock}=require('../lib/runtime-lock');
const runtime=path.resolve(process.argv[2]||'');
let release,server;
try{
  const config=JSON.parse(fs.readFileSync(path.join(runtime,'config.json')));
  const snapshot=JSON.parse(fs.readFileSync(path.join(runtime,'data','source-snapshot.json')));
  release=acquireRuntimeLock(path.join(runtime,'data','app'));
  const app=createReadOnlyEnvironment({runtime,config,snapshot});
  server=app.listen(config.port,config.host,()=>console.log(`独立只读联调已启动 http://${config.host}:${config.port}，快照时间 ${snapshot.capturedAt}`));
  server.on('error',()=>{console.error('联调端口不可用，启动已停止');release?.();process.exitCode=1;});
  process.once('exit',()=>release?.());
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>server.close(()=>process.exit(0)));
}catch(_){release?.();console.error('联调启动失败，请检查专属配置、完整快照及运行锁');process.exitCode=1;}
