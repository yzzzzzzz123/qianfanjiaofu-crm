(async () => {
  'use strict';
  const source = new Map([...document.querySelectorAll('script[data-file]')].map(node =>
    [node.dataset.file, node.textContent.replace(/__QF_LT__\/script/gi, m=>'<'+m.slice(9))]));
  const json = id => JSON.parse(document.getElementById(id).textContent);
  const assets = json('qf-assets');
  const snapshot = json('qf-demo');
  const RealDate=globalThis.Date;
  const opened=RealDate.now(), sample=RealDate.parse(snapshot.date+'T12:00:00+08:00');
  const sampleNow=()=>sample+RealDate.now()-opened;
  globalThis.Date=new Proxy(RealDate,{
    construct(ctor,args){return Reflect.construct(ctor,args.length?args:[sampleNow()]);},
    apply(){return new RealDate(sampleNow()).toString();},
    get(ctor,key){return key==='now'?sampleNow:Reflect.get(ctor,key);}
  });
  const shared = {'workload-charts.css':'app/public/workload-charts.css','daily-workload.js':'app/public/daily-workload.js',
    'workload-charts.js':'app/public/workload-charts.js','xlsx.mini.min.js':'app/public/vendor/xlsx.mini.min.js',
    'plan-excel.js':'app/public/plan-excel.js','workload-excel.js':'app/public/workload-excel.js'};
  function resolve(name, parent='workspace/index.html') {
    const url=new URL(name,'https://snapshot.invalid/'+parent);
    const path=url.pathname.slice(1);
    if(source.has(path)||assets[path])return path;
    return path.startsWith('workspace/') && shared[path.slice(10)] || path;
  }
  const scriptURL = value => URL.createObjectURL(new Blob([value],{type:'text/javascript'}));
  function resource(url) {
    const path=resolve(url,'index.html');
    if(assets[path])return assets[path];
    if(source.has(path))return scriptURL(source.get(path));
    return '';
  }
  const layout=new DOMParser().parseFromString(source.get('workspace/index.html'),'text/html');
  const entry=layout.querySelector('script[type="module"][src]').getAttribute('src').replace(/^\.\//,'');
  const additions=[...layout.querySelectorAll('script:not([src])')].map(node=>({type:node.type,code:node.textContent}));
  for(const script of layout.querySelectorAll('script'))script.remove();
  function css(path, chain=new Set()) {
    if(chain.has(path)||!source.has(path))throw Error('找不到样式或遇到循环引用 '+path);
    const active=new Set([...chain,path]);
    return source.get(path).replace(/@import\s+(?:url\()?["']([^"']+)["']\)?\s*;/g,(_,url)=>css(resolve(url,path),active))
      .replace(/url\((["']?)([^)'"]+)\1\)/g,(all,_q,url)=>assets[resolve(url,path)]?'url("'+assets[resolve(url,path)]+'")':all);
  }
  for(const link of layout.querySelectorAll('link[rel=stylesheet]')){
    const style=document.createElement('style');
    style.textContent=css(resolve(link.getAttribute('href'),'index.html')); document.head.append(style);
  }
  for(const style of layout.querySelectorAll('head style'))document.head.append(style.cloneNode(true));
  for(const el of layout.querySelectorAll('[src]')){
    const url=resource(el.getAttribute('src'));
    if(url)el.setAttribute('src',url);
  }
  document.title=layout.title;
  document.body.prepend(...[...layout.body.childNodes].map(node=>document.importNode(node,true)));
  const mark=document.createElement('span');mark.className='offline-label';mark.textContent='离线原型 · 示例数据';mark.title='示例日期 '+snapshot.date;
  document.querySelector('.top-actions')?.prepend(mark);
  const roles=snapshot.roles, storeKey='qfjiaofu-offline-role:'+location.pathname;
  let id='owner';
  try{id=sessionStorage.getItem(storeKey)||id;}catch{}
  if(!Object.hasOwn(roles,id))id='owner';
  function answer(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});}
  function unavailable(){return answer({error:'此操作需要服务端处理。当前是离线产品原型。',code:'OFFLINE_PREVIEW'},501);}
  globalThis.fetch=async(input,options={})=>{
    const url=new URL(typeof input==='string'?input:input.url,'https://snapshot.invalid/');
    const method=(options.method||input.method||'GET').toUpperCase(), path=url.pathname;
    if(url.origin!=='https://snapshot.invalid')return unavailable();
    if(path==='/api/auth/session' && method==='GET')return answer({authenticated:true,mode:'local',user:roles[id].user,
      developer:{activeId:id,targets:Object.values(roles).map(view=>view.user)}});
    if(path==='/api/auth/switch' && method==='POST'){
      const next=JSON.parse(options.body).targetId;
      if(!Object.hasOwn(roles,next))return answer({error:'未知的示例视角'},400);
      try{sessionStorage.setItem(storeKey,next);}catch{return answer({error:'浏览器未允许保存示例视角'},409);}
      id=next;return answer({});
    }
    if(method!=='GET')return unavailable();
    const replies=roles[id].responses;
    if(Object.hasOwn(replies,path+url.search))return answer(replies[path+url.search]);
    if(path==='/api/workspace/workhours' && replies[path]){
      const result=structuredClone(replies[path]);
      const q=url.searchParams;
      result.rows=result.rows.filter(row=>(!q.get('from')||row.date>=q.get('from'))&&(!q.get('to')||row.date<=q.get('to'))&&
        (!q.get('member')||row.memberId===q.get('member'))&&(!q.get('project')||row.projectId===q.get('project'))&&(!q.get('kind')||row.workType===q.get('kind')));
      return answer(result);
    }
    if(path==='/api/workspace/workhours/analysis' && replies[path]){
      // The stored analysis belongs to the capture date. Other periods need a backend recalculation.
      const q=url.searchParams, report=replies[path];
      if([...q].some(([k,v])=>k!=='date'&&k!=='from'&&k!=='to'||!['',String(report[k])].includes(v)))return unavailable();
      return answer(report);
    }
    return Object.hasOwn(replies,path)&&!url.search?answer(replies[path]):unavailable();
  };
  // The product's original URL helper stays editable and exportable. file:// uses this local transport.
  globalThis.__deliveryOfflineURL=p=>p.startsWith('workspace/')?resource(p):p?'/'+p.replace(/^\//,''):location.pathname;
  const imports={};
  for(const [path,original] of source){
    if(!path.endsWith('.js'))continue;
    let code=original;
    if(path==='workspace/app-url.js')code='export const appUrl=(p="")=>globalThis.__deliveryOfflineURL(p);';
    code=code.replace(/(\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])(\.\.?\/[^"']+)\2/g,(_,prefix,q,rel)=>{
      const target=resolve(rel,path);
      if(!source.has(target))throw Error('找不到离线模块 '+target);
      return prefix+q+'@delivery/'+target+q;
    });
    imports['@delivery/'+path]=scriptURL(code);
  }
  const map=document.createElement('script');map.type='importmap';map.textContent=JSON.stringify({imports});document.head.append(map);
  // Hash navigation and downloads are available; real third-party links belong to the online service.
  document.addEventListener('click',event=>{
    const anchor=event.target.closest?.('a[href]');
    if(anchor && /^(?:https?:|\/\/)/i.test(anchor.getAttribute('href'))){event.preventDefault();alert('外部服务请在正式环境验证。');}
  },true);
  await import('@delivery/'+entry);
  for(const addition of additions){
    const script=document.createElement('script');script.type=addition.type;script.textContent=addition.code;document.body.append(script);
  }
})().catch(error=>{document.body.prepend(Object.assign(document.createElement('pre'),{textContent:'离线原型加载失败：'+error.message}));console.error(error);});
