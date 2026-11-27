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
  for(const file of ['sql-wasm.js','sha256.min.js','backend.js','engine.js']){
    await new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=assets['offline/'+file];script.onload=resolve;script.onerror=()=>reject(Error('无法加载 '+file));
      document.head.append(script);
    });
  }
  const demo=await openDeliveryDemo(snapshot,assets);
  globalThis.fetch=demo.fetch;
  const menu=document.createElement('details');menu.className='offline-menu';
  const mark=document.createElement('summary');mark.textContent='离线样例';
  mark.title='样例日期 '+snapshot.date+'。修改保存在当前浏览器。钉钉授权、同步和旧表写回使用模拟服务。';
  const tools=document.createElement('div'),note=document.createElement('small');
  note.textContent='初始 '+Object.keys(snapshot.projects).length+' 个虚构项目 · '+snapshot.date+'。钉钉和旧表使用模拟服务。';
  const reset=document.createElement('button');reset.type='button';reset.textContent='还原样例';
  reset.onclick=()=>{if(confirm('还原此原型的初始样例？本浏览器保存的演示改动会被清除。'))demo.reset().catch(e=>alert(e.message));};
  const exportButton=document.createElement('button');exportButton.type='button';exportButton.textContent='导出样例副本';
  exportButton.title='选择当前打开的 HTML 原件，将页面里改好的样例一起保存到新 HTML。';
  const picker=document.createElement('input');picker.type='file';picker.accept='.html';picker.hidden=true;
  exportButton.onclick=()=>{picker.value='';picker.click();};
  picker.onchange=async()=>{
    const file=picker.files[0];if(!file)return;
    try{
      const raw=await file.text(),doc=new DOMParser().parseFromString(raw,'text/html');
      for(const id of ['qf-meta','qf-demo','qf-assets','qf-original']){
        if(doc.getElementById(id)?.textContent!==document.getElementById(id).textContent)throw Error('请选择当前打开的同一份离线 HTML。');
      }
      const originals=[...doc.querySelectorAll('script[data-file]')];
      if(originals.length!==source.size || originals.some(el=>el.textContent!==document.querySelector('script[data-file="'+CSS.escape(el.dataset.file)+'"]').textContent))throw Error('文件源码已修改，请先重新打开该文件。');
      const savedDatabase=await demo.exportSample();
      const updated=JSON.stringify({...snapshot,savedDatabase}).replaceAll('<','\\u003c');
      const tag='<'+'script id="qf-demo" type="application/json">',start=raw.indexOf(tag)+tag.length;
      const end=raw.indexOf('<'+'/script>',start);
      if(start<tag.length||end<start)throw Error('找不到可更新的样例区。');
      const a=document.createElement('a'),url=URL.createObjectURL(new Blob([raw.slice(0,start),updated,raw.slice(end)],{type:'text/html;charset=utf-8'}));
      a.href=url;a.download=file.name.replace(/\.html$/i,'')+'-样例.html';a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch(e){alert('未能导出样例副本：'+e.message);}
  };
  menu.append(mark,tools);tools.append(note,exportButton,reset,picker);
  document.querySelector('.top-actions')?.prepend(menu);
  document.addEventListener('click',event=>{
    if(!menu.contains(event.target))menu.open=false;
    if(event.target.closest('.auth-panel .auth-primary,.auth-panel .auth-secondary')){
      event.preventDefault();event.stopImmediatePropagation();
      demo.fetch('/api/offline/login',{method:'POST'}).then(()=>location.reload());
    }
  },true);
  const authGate=document.getElementById('auth-root');
  if(authGate)new MutationObserver(()=>{
    const primary=authGate.querySelector('.auth-primary'),note=authGate.querySelector('.auth-footnote');
    if(primary&&note&&note.textContent!=='离线样例 · 点击登录即可模拟企业身份核验')note.textContent='离线样例 · 点击登录即可模拟企业身份核验';
  }).observe(authGate,{childList:true,subtree:true});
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
