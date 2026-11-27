'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const vm=require('node:vm');
const {Readable}=require('node:stream');
const {createReadOnlyEnvironment}=require('../lib/integration-environment');
const {TABLES,demoRecords}=require('../lib/backend-adapter');

// Exercise the real shipped assets through the integration wrapper. All data and
// credentials below are disposable fictional fixtures; no network or DWS is used.
function setup(t){
 const runtime=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-integration-loading-'));
 t.after(()=>fs.rmSync(runtime,{recursive:true,force:true}));
 const publicDir=path.join(runtime,'release','public');
 fs.mkdirSync(path.dirname(publicDir),{recursive:true});
 fs.cpSync(path.join(__dirname,'../public'),publicDir,{recursive:true});
 const config={host:'127.0.0.1',port:18094,baseId:'fictional-loading-base',instanceId:crypto.randomUUID()};
 const rows=demoRecords(),snapshot={format:1,baseId:config.baseId,capturedAt:'2026-10-19T00:00:00.000Z',tables:Object.fromEntries(Object.entries(TABLES).map(([key,id])=>[key,{id,records:rows[id]}]))};
 return {runtime,config,publicDir,app:createReadOnlyEnvironment({runtime,config,snapshot})};
}
async function request(env,url,{method='GET',body,cookie,headers={}}={}){
 const req=Readable.from(body===undefined?[]:[typeof body==='string'?body:JSON.stringify(body)]);
 Object.assign(req,{url,method,headers:{host:`127.0.0.1:${env.config.port}`,...Object.fromEntries(Object.entries(headers).map(([key,value])=>[key.toLowerCase(),value])),...(cookie?{cookie}:{})},socket:{remoteAddress:'127.0.0.1'}});
 let status,buffer=Buffer.alloc(0);const responseHeaders={};
 const res={setHeader(key,value){responseHeaders[key.toLowerCase()]=value;},writeHead(value,values={}){status=value;for(const [key,item] of Object.entries(values))responseHeaders[key.toLowerCase()]=item;},end(value){if(value!==undefined)buffer=Buffer.isBuffer(value)?value:Buffer.from(String(value));}};
 await env.app.handler(req,res);
 return {status,headers:responseHeaders,buffer,text:buffer.toString('utf8')};
}
async function enter(env){
 const key=crypto.randomBytes(32).toString('hex');
 fs.writeFileSync(path.join(env.runtime,'access.json'),JSON.stringify({key,expiresAt:Date.now()+60000}),{mode:0o600});
 const response=await request(env,'/integration/access',{method:'POST',body:{key}});
 assert.equal(response.status,200);return response.headers['set-cookie'].split(';')[0];
}
function assets(html){return [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="(\/[^\"]+)"/g)].map(match=>match[1]);}
function scripts(html){return [...html.matchAll(/<script\b[^>]*\bsrc="(\/[^\"]+)"/g)].map(match=>match[1]);}
const mime={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2'};

test('联调入口授权后，真实首页引用的所有脚本、样式和字体均可加载且类型正确',async t=>{
 const env=setup(t),cookie=await enter(env),page=await request(env,'/',{cookie});
 assert.equal(page.status,200);assert.match(page.headers['content-type'],/^text\/html/);
 const references=assets(page.text);
 assert(references.includes('/workload-charts.css'));assert(references.includes('/fonts/InterVariable.woff2'));
 assert(references.includes('/workload.js'));assert(references.includes('/workload-charts.js'));assert(references.includes('/workload-excel.js'));
 // Assets must remain gated even though their names overlap a pending API module.
 for(const asset of references){
  assert.equal((await request(env,asset)).status,401,asset+' must require the local access gate');
  const loaded=await request(env,asset,{cookie});
  assert.equal(loaded.status,200,asset+' is an application asset, not an unavailable workload API');
  assert.equal(loaded.headers['content-type'],mime[path.extname(asset)],asset+' MIME');
  assert.deepEqual(loaded.buffer,fs.readFileSync(path.join(env.publicDir,asset)),asset+' must be served unchanged');
 }
 for(const url of ['/api/projects/demo-project-1/workload','/api/projects/demo-project-1/workload/attachments/example','/api/projects/demo-project-1/workload/reconcile']){
  const result=await request(env,url,{cookie});assert.equal(result.status,503,url);assert.equal(JSON.parse(result.text).code,'INTEGRATION_PENDING');
 }
});

function browserHarness(fetchImpl){
 const nodes=new Map(),listeners=new Map();
 function node(tag='div'){
  return {tagName:tag.toUpperCase(),innerHTML:'',textContent:'',className:'',value:'',hidden:false,style:{},dataset:{},children:[],
   setAttribute(){},removeAttribute(){},getAttribute(){return null;},addEventListener(){},removeEventListener(){},focus(){},setSelectionRange(){},
   appendChild(child){this.children.push(child);return child;},append(...children){this.children.push(...children);},remove(){},
   classList:{add(){},remove(){},toggle(){}},querySelectorAll(){return[];},querySelector(){return null;},closest(){return null;}};
 }
 const view=node(),document={body:node('body'),head:node('head'),documentElement:{clientWidth:1440,clientHeight:900},
  getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},querySelectorAll(){return[];},querySelector(selector){return selector==='.viewsel'?view:null;},
  addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},createElement:node};
 const sandbox={console,document,fetch:fetchImpl,navigator:{userAgent:'fictional-integration-test'},localStorage:{removeItem(){}},URL,URLSearchParams,Blob,
  TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,queueMicrotask,setTimeout,clearTimeout,setInterval,clearInterval,addEventListener(){},scrollTo(){}};
 sandbox.window=sandbox;sandbox.self=sandbox;document.defaultView=sandbox;
 vm.createContext(sandbox);return {sandbox,nodes,document};
}
async function until(predicate,message){
 for(let attempt=0;attempt<200;attempt++){if(predicate())return;await new Promise(resolve=>setImmediate(resolve));}
 assert.fail(message);
}

test('联调真实首页按 script 顺序完成启动、选择身份并加载虚构项目，加载遮罩退出',async t=>{
 const env=setup(t),cookie=await enter(env),page=await request(env,'/',{cookie}),requests=[];
 const browser=browserHarness(async(url,options={})=>{
  requests.push(String(url));const response=await request(env,String(url),{...options,cookie});
  return {ok:response.status>=200&&response.status<300,status:response.status,json:async()=>JSON.parse(response.text)};
 });
 for(const asset of scripts(page.text)){
  const response=await request(env,asset,{cookie});
  assert.equal(response.status,200,asset+' must load before bootstrap');
  assert.equal(response.headers['content-type'],mime['.js'],asset+' must be executable JavaScript');
  assert.doesNotThrow(()=>vm.runInContext(response.text,browser.sandbox,{filename:asset,timeout:5000}),asset+' should evaluate without a startup exception');
 }
 for(const name of ['XLSX','PlanExcel','WorkloadExcel','DailyWorkload','WorkloadCharts','FormGuard']){
  assert.equal(typeof browser.sandbox[name],'object',name+' must be available from the shipped script chain');
 }
 for(const name of ['validateProjectPlan','loadWorkload'])assert.equal(typeof browser.sandbox[name],'function',name+' must be available from its shipped script');
 const pick=browser.document.getElementById('loginPick'),mask=browser.document.getElementById('loginMask'),message=browser.document.getElementById('loginMsg');
 await until(()=>pick.children.some(button=>/部门负责人/.test(button.textContent)),'Identity selector never appeared; page remained in initial loading state: '+message.innerHTML);
 assert.match(message.innerHTML,/请选择已登记身份/);
 const owner=pick.children.find(button=>/部门负责人/.test(button.textContent));owner.onclick();
 await until(()=>mask.style.display==='none'||/无法加载系统/.test(message.innerHTML),'Login and real startup chain never settled: '+message.innerHTML);
 assert.equal(mask.style.display,'none',message.innerHTML);
 assert.match(browser.document.getElementById('content').innerHTML,/总览看板/);
 assert.match(browser.document.getElementById('nav').innerHTML,/工时填报/);
 assert.match(browser.document.getElementById('userBadge').textContent,/部门负责人/);
 assert.equal(vm.runInContext('state.projects.length',browser.sandbox),2);
 assert.equal(vm.runInContext('READ_ONLY_UI',browser.sandbox),true);
 assert(requests.includes('/api/config'));assert(requests.includes('/api/dev-identities'));assert(requests.includes('/api/login-dev'));
 for(const id of Object.values(TABLES))assert(requests.some(url=>url.startsWith('/api/tables/'+id+'/records')),id+' must have been loaded through the wrapper');
 assert(!requests.some(url=>/legacy-sync\/run/.test(url)),'bootstrap must never trigger old-table writes');
});
