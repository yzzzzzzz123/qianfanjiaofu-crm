#!/usr/bin/env node
'use strict';
// Executes the exported scripts in a Node VM with a minimal DOM, not a browser.
// This verifies offline data, page rendering, read-only guards and export bytes.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
async function verify(filename){
 const html=fs.readFileSync(filename,'utf8');
 const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
 assert.equal(scripts.length,scripts.some(x=>x[1].includes('form-guard.js'))?12:11);
 const data=JSON.parse(scripts.find(x=>x[1].includes('offline-demo-data'))[2]);
 assert.equal(data.counts.projects,50);assert.equal(Object.keys(data.attachments).length,100);
 assert.match(html,/connect-src 'none'/);assert.match(html,/data:font\/woff2;base64,/);
 assert.doesNotMatch(html,/<script\b[^>]+src=/i);assert.doesNotMatch(html,/<link\b[^>]+href="(?!data:)/i);
 assert.match(html,/SIL OPEN FONT LICENSE/);assert.match(html,/Apache License/);
 const nodes=new Map(),listeners=new Map(),errors=[];
 const node=()=>({innerHTML:'',textContent:'',className:'',value:'',hidden:false,style:{},dataset:{},setAttribute(){},removeAttribute(){},addEventListener(){},appendChild(){},focus(){},setSelectionRange(){},classList:{add(){},remove(){},toggle(){}},querySelectorAll(){return[];},querySelector(){return null;}});
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},querySelectorAll(){return[];},querySelector(){return null;},addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},createElement:node,body:node(),documentElement:{clientWidth:1440,clientHeight:900}};
 document.getElementById('offline-demo-data').textContent=JSON.stringify(data);
 const context={console:{...console,error:(...args)=>errors.push(args.join(' '))},document,navigator:{userAgent:'offline-unit-check'},localStorage:{removeItem(){}},URL,URLSearchParams,Blob,Response,TextDecoder,TextEncoder,Uint8Array,ArrayBuffer,DataView,atob,btoa,queueMicrotask,setTimeout,clearTimeout,scrollTo(){},addEventListener(){},confirm:()=>false,fetch(){throw new Error('Unexpected network access');}};
 context.window=context;document.defaultView=context;vm.createContext(context);
 const run=source=>vm.runInContext(source,context,{timeout:15000});
 for(const [,attributes,source]of scripts)if(!/type="(?:application\/json|text\/plain)"/.test(attributes))run(source);
 const flush=async()=>{for(let n=0;n<4;n++)await new Promise(resolve=>setImmediate(resolve));};
 await flush();
 assert.equal(run('state.projects.length'),50);assert.equal(run('READ_ONLY_UI'),true);
 assert.equal(document.getElementById('loginMask').style.display,'none');
 assert.match(document.getElementById('modeFlag').textContent,/离线只读/);
 const pages=[];
 for(const tab of run('TABS.map(t=>t.id)')){
  run(`go(${JSON.stringify(tab)})`);await flush();
  const content=document.getElementById('content').innerHTML;
  assert(content.length>100,tab);assert.doesNotMatch(content,/undefined|NaN|读取失败|无法加载/,tab);pages.push(tab);
 }
 for(const section of run('DASH_SECTIONS.map(s=>s[0])')){run(`go('dash');selectDashSection(${JSON.stringify(section)})`);await flush();assert(document.getElementById('content').innerHTML.length>100);}
 const projects=run('state.projects.map(p=>p.id)');
 for(const id of projects){
  run(`openProject(${JSON.stringify(id)})`);await flush();
  for(const section of ['workload','delivery','business','customer','analysis']){run(`selectProjectSection('${section}')`);await flush();assert.doesNotMatch(document.getElementById('content').innerHTML,/undefined|NaN|读取失败|无法加载/,id+' '+section);}
 }
 run("viewPM='full-demo-pm-1';go('projects')");assert.equal(run('visibleProjects().length'),9);
 run("viewPM='all';searchQ='不存在的演示项目';render()");assert.match(document.getElementById('content').innerHTML,/当前筛选下暂无项目/);
 for(const action of ['new-project','edit-project','new-ts','edit-workload','close-project','save-weights'])assert.equal(run(`canDo('${action}')`),false,action);
 run("go('settings')");await flush();const settings=document.getElementById('content').innerHTML;
 assert.match(settings,/type="range"[^>]*disabled/);assert.match(settings,/data-action="legacy-preview" disabled/);
 for(const method of ['POST','PUT','DELETE'])assert.equal((await context.fetch('/api/settings',{method})).status,403);
 assert.equal((await context.fetch('https://example.invalid/not-in-snapshot')).status,404);
 let attachmentBytes=0;
 for(const [url,file]of Object.entries(data.attachments)){
  const response=await context.fetch(url),bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(response.status,200);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),url.split('/').pop());
  assert.equal(bytes.subarray(0,2).toString(),'PK');attachmentBytes+=bytes.length;
 }
 context.testItems=data.responses['/api/projects/'+projects[0]+'/workload'].items;
 const workbook=run('WorkloadExcel.write({items:testItems})');
 assert.equal(Buffer.from(workbook).subarray(0,2).toString(),'PK');
 assert.equal((await run('WorkloadExcel.read(WorkloadExcel.write({items:testItems}))')).items.length,6);
 assert.deepEqual(errors,[]);
 return {file:path.basename(filename),bytes:Buffer.byteLength(html),pages,overviewTabs:run('DASH_SECTIONS.length'),projectDetailPanels:projects.length*5,attachments:100,attachmentBytes,workloadExcelRoundTrip:true,writeRequestsBlocked:true,networkFallback:false,browserVisualVerification:'Not performed by this verifier; VM checks do not verify browser layout.'};
}
if(require.main===module)verify(process.argv[2]).then(result=>{console.log(JSON.stringify(result,null,2));fs.writeFileSync(process.argv[2].replace(/\.html$/,'.verification.json'),JSON.stringify(result,null,2)+'\n');}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={verify};
