/* Run the product's workspace API with the SQLite database embedded in the prototype. */
globalThis.openDeliveryDemo=async function(snapshot,assets){
  const binary=value=>Uint8Array.from(atob(value.slice(value.indexOf(',')+1)),c=>c.charCodeAt(0));
  const SQL=await initSqlJs({wasmBinary:binary(assets['offline/sql-wasm.wasm']),useOldExtensionFunctions:false});
  const compressed=binary(snapshot.savedDatabase || assets['offline/database.gz']);
  const seed=new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const hash=value=>globalThis.sha256(value);
  const key=location.pathname+'|'+hash(compressed)+'|'+hash(JSON.stringify(snapshot));
  class Bytes extends Uint8Array {
    static from(value,encoding){
      if(typeof value!=='string')return new Bytes(value);
      return encoding==='base64'?Bytes.from(atob(value).split('').map(c=>c.charCodeAt(0))):new Bytes(new TextEncoder().encode(value));
    }
    static byteLength(value){return typeof value==='string'?new TextEncoder().encode(value).length:value.byteLength;}
    static concat(parts){const out=new Bytes(parts.reduce((n,p)=>n+p.length,0));let i=0;for(const p of parts){out.set(p,i);i+=p.length;}return out;}
    toString(encoding='utf8'){
      if(encoding!=='base64')return new TextDecoder().decode(this);
      let s='';for(let i=0;i<this.length;i+=32768)s+=String.fromCharCode(...this.subarray(i,i+32768));return btoa(s);
    }
  }
  const store=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('delivery-crm-offline-workspace-v2',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('copies');
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(Error('浏览器无法打开离线样例库，请允许此文件使用本地存储。'));
  });
  let raw=null,serial=-1,queue=Promise.resolve();
  function readCopy(){return new Promise((resolve,reject)=>{
    const req=store.transaction('copies').objectStore('copies').get(key);
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });}
  function saveCopy(bytes){return new Promise((resolve,reject)=>{
    const tx=store.transaction('copies','readwrite'),table=tx.objectStore('copies'),req=table.get(key);
    req.onsuccess=()=>{
      if((req.result?.revision??0)!==serial){tx.abort();return;}
      table.put({revision:serial+1,bytes},key);
    };
    tx.oncomplete=()=>{serial++;resolve();};tx.onabort=()=>reject(Error('样例数据已在另一个窗口更新，请刷新后重新操作'));
    tx.onerror=()=>reject(tx.error||Error('离线样例保存失败'));
  });}
  async function load(){
    const record=await readCopy(),rev=record?.revision??0;
    if(raw && rev===serial)return;
    raw?.close();raw=new SQL.Database(record?.bytes??seed);serial=rev;
    if(!record?.bytes){const stmt=raw.prepare("UPDATE projects SET record_json=json_set(record_json,'$.fields.项目名称',?) WHERE record_id=?");
      try{for(const [id,name] of Object.entries(snapshot.projects))stmt.run([name,id]);}finally{stmt.free();}}
  }
  class DatabaseSync{
    constructor(){this.transaction=false;}
    prepare(sql){
      const each=(args,one)=>{
        const stmt=raw.prepare(sql);
        try{stmt.bind(args);const rows=[];while(stmt.step()){const value=stmt.getAsObject();if(one)return value;rows.push(value);}return one?undefined:rows;}
        finally{stmt.free();}
      };
      return {get:(...args)=>each(args,true),all:(...args)=>each(args,false),run:(...args)=>{
        raw.run(sql,args);return {changes:raw.getRowsModified(),lastInsertRowid:raw.exec('SELECT last_insert_rowid()')[0].values[0][0]};
      }};
    }
    exec(sql){raw.run(sql);if(/^BEGIN/i.test(sql))this.transaction=true;if(/^(COMMIT|ROLLBACK)/i.test(sql))this.transaction=false;}
    close(){if(this.transaction){raw.run('ROLLBACK');this.transaction=false;}}
  }
  const cache=new Map();
  const builtins={'node:sqlite':{DatabaseSync},'node:fs':{existsSync:f=>f==='demo',realpathSync:f=>f},
    'node:path':{relative:(a,b)=>a===b?'':b,extname:p=>p.slice(Math.max(0,p.lastIndexOf('.')))},
    'node:crypto':{randomUUID:()=>crypto.randomUUID(),createHash:algorithm=>{
      if(algorithm!=='sha256')throw Error('未支持的摘要算法');
      const digest=globalThis.sha256.create();return {update(v){digest.update(v);return this;},digest(){return digest.hex();}};
    }}};
  function requireFile(name,parent=''){
    if(Object.hasOwn(builtins,name))return builtins[name];
    if(name.startsWith('.'))name=new URL(name,'https://demo.invalid/'+parent).pathname.slice(1);
    if(!Object.hasOwn(deliveryFactories,name))name+='.js';
    if(cache.has(name))return cache.get(name).exports;
    if(!Object.hasOwn(deliveryFactories,name))throw Error('离线依赖缺失 '+name);
    const mod={exports:{}};cache.set(name,mod);
    deliveryFactories[name](mod,mod.exports,child=>requireFile(child,name),Bytes);
    return mod.exports;
  }
  const api=requireFile('local/workspace-db.cjs');
  const provider={
    async begin({flowId}){return {url:'https://login.dingtalk.com/#offline-demo-'+flowId,expiresAt:new Date(Date.now()+120000).toISOString()};},
    async poll({member,flowId}){return {identity:{corpId:member.corpId,userId:member.userId,name:member.name,organization:'离线示例企业'},credentialRef:'sample-'+flowId};},
    async cancel(){},async release(){},
    async read({member}){return {complete:true,records:[{id:'demo-sync-'+member.userId,title:'模拟同步 · 项目进度例会',date:snapshot.date,
      summary:'已完成本轮验证，待客户确认交付清单。',keywords:'交付，验收',todos:'准备验收材料',url:''}]};}
  };
  const minutes=requireFile('local/workspace-minutes.cjs').createWorkspaceMinutes({database:'demo',withDb:api.withDb,provider});
  const response=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json;charset=utf-8'}});
  function directory(){
    const changes=raw.exec('SELECT kind,entity_id,active FROM workspace_member_status')[0]?.values||[];
    return snapshot.accounts.map(a=>({...a,directoryEnabled:true,enabled:!changes.some(([kind,id,active])=>!active&&
      ((kind==='account'&&a.id===id)||(kind==='person'&&a.memberId===id)))}));
  }
  const roleKey='qfjiaofu-demo-view:'+location.pathname;
  function role(accounts){
    let saved;try{saved=sessionStorage.getItem(roleKey);}catch{}
    return accounts.find(a=>a.enabled&&a.id===saved)||accounts.find(a=>a.enabled&&a.role==='owner');
  }
  function legacy(action,actor,body){
    const projects=raw.exec('SELECT 项目ID,项目名称,修订号 FROM 工作台项目 ORDER BY 项目ID')[0]?.values||[];
    const id=hash(JSON.stringify(projects));
    if(action==='status')return {enabled:true,message:'离线演示：预览和确认仅作用于样例。'};
    if(action==='preview')return {planId:id,operations:projects.map(([sourceId,name])=>({sourceId,name,action:'update'})),
      summary:{create:0,update:projects.length},message:'已模拟比对旧表。'};
    if(action==='confirm'&&body.planId===id)return {status:'completed',message:'已完成本地演练。'};
    throw Object.assign(Error('请先预览最新的示例计划'),{status:409});
  }
  async function route(input,options={}){
    const url=new URL(typeof input==='string'?input:input.url,'https://snapshot.invalid/');
    if(url.origin!=='https://snapshot.invalid')return response({error:'离线样例仅处理工作台内的请求'},403);
    await load();const method=(options.method||input.method||'GET').toUpperCase(),path=url.pathname;
    const accounts=directory(),user=role(accounts);
    const signedOut=roleKey+'.signed-out';
    if(path==='/api/auth/logout'&&method==='POST'){sessionStorage.setItem(signedOut,'1');return response({});}
    if(path==='/api/auth/session'&&method==='GET')return sessionStorage.getItem(signedOut)?
      response({authenticated:false,mode:'dingtalk'}):response({authenticated:true,mode:'dingtalk',user,developer:{activeId:user.id,targets:accounts.filter(a=>a.enabled)}});
    if(path==='/api/offline/login'&&method==='POST'){sessionStorage.removeItem(signedOut);return response({});}
    if(sessionStorage.getItem(signedOut))return response({error:'请先进入样例工作台'},401);
    if(path==='/api/auth/switch'&&method==='POST'){
      const id=JSON.parse(options.body).targetId;if(!accounts.some(a=>a.enabled&&a.id===id))return response({error:'成员已停用或不存在'},403);
      sessionStorage.setItem(roleKey,id);return response({});
    }
    if(!path.startsWith('/api/workspace'))return response({error:'此入口不在交付工作台中'},404);
    const headers=new Headers(options.headers??input.headers),current=headers.get('X-Delivery-View');
    if(current&&current!==user.id)return response({code:'VIEW_CHANGED',error:'当前示例视角发生变化'},409);
    const origin='https://snapshot.invalid',actor={...user,subject:user.id,origin,projectIds:[],minutesMember:{corpId:'demo-corp',userId:user.id},
      minutesMembers:accounts.map(a=>({...a,subject:a.id})),directoryAccounts:accounts,developerSubject:'offline-developer',developerName:'原型演示者'};
    const body=options.body??(input instanceof Request&&method!=='GET'?await input.text():'');
    const req={url:path+url.search,method,headers:{...Object.fromEntries(headers),origin},resume(){},
      async *iterator(){if(body)yield Bytes.from(body);}};
    let status=500,outHeaders={},result;
    await api.handleWorkspace(req,{writeHead(s,h){status=s;outHeaders=h;},end(v){result=v;}},'demo',actor,minutes,legacy);
    if(method!=='GET'&&method!=='HEAD'){
      // Some failed external authorizations also record a retry/cleanup transition.
      try{await saveCopy(raw.export());}catch(error){serial=-1;return response({error:error.message},409);}
    }
    return new Response(result,{status,headers:outHeaders});
  }
  await load();
  return {fetch:(...args)=>{const next=queue.then(()=>route(...args));queue=next.catch(()=>{});return next;},
    exportSample:()=>{const task=queue.then(async()=>{
      await load();
      const stream=new Blob([raw.export()]).stream().pipeThrough(new CompressionStream('gzip'));
      return 'data:application/gzip;base64,'+new Bytes(await new Response(stream).arrayBuffer()).toString('base64');
    });queue=task.catch(()=>{});return task;},
    reset:()=>{const task=queue.then(async()=>{await load();await saveCopy(null);serial=-1;location.reload();});queue=task.catch(()=>{});return task;}};
};
