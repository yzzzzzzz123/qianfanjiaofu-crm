import {ledgerFilters,bindLedgerFilters,esc,field,textInput,option,submitJson,changedFields,href,compactTable,badge,openForm,deleteControl,confirmDeletion} from './records.js';
import {isProjectOnlyPerson,isProjectPeoplePage,publicOwnerNames,workspaceFetch} from './auth.js';
import {peoplePicker} from './people-picker.js';
const names=value=>String(value || '').split(/[、，,；;\n]/).map(name=>name.trim()).filter(Boolean);

const forms={
  comms:{title:'客户沟通',noun:'沟通',primary:'title',labels:{title:'主题',date:'沟通日期',person:'沟通人',contact:'客户联系人',source:'来源',
    summary:'纪要原文',brief:'简要总结',mood:'客户情绪',keywords:'关键词',todos:'待办事项',riskHint:'风险提示',opportunity:'商机线索',link:'原文链接'}},
  risks:{title:'风险登记册',noun:'风险',primary:'description',labels:{description:'风险说明',category:'类别',probability:'概率',impact:'影响',
    owner:'责任人',mitigation:'应对措施',status:'状态'}},
  customerIssues:{title:'客户问题与责任',noun:'客户问题',primary:'type',labels:{type:'问题类型',description:'问题说明',confirmedOn:'确认日期',link:'确认材料链接'}}
};
const choices={mood:['待判断','积极','中性','消极'],category:['进度','资源','技术','客户','商务'],probability:['低','中','高'],impact:['低','中','高'],
  status:['开放','已缓解','已关闭'],type:['客户未提供资料','客户验收争议','客户频繁变更','客户付款拖延','客户内部协调','其他']};
const required=new Set(['title','date','summary','description','category','probability','impact','owner','status','type']);
const multiline=new Set(['description','summary','brief','todos','riskHint','opportunity','mitigation']);
const btn=(id,label)=>`<button type="button" class="rec-btn rec-primary" data-customer="${id}">${label}</button>`;
const link=(url,label)=>`<a class="rec-link" href="${esc(url)}">${esc(label)}</a>`;
const signals=[['todos','跟进待办','todo'],['riskHint','风险提示','risk'],['opportunity','商机线索','opportunity']];
const displayText=(s,limit)=>{const text=String(s||'').trim().replace(/\s+/g,' ');return text.length>limit?text.slice(0,limit)+'…':text;};
const cleanBrief=s=>String(s||'').replace(/`{3}[a-z]*\s*/gi,'').replace(/!?\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/^\s*(?:#{1,6}\s*|[-+•]\s+|\d+[.、]\s*)/gm,'').replace(/[*_`]/g,'').replace(/\s+/g,' ').trim();
function communicationSignal(value,tone) {
  const text=String(value||'').trim();
  if (!text || /^(?:待确认|待判断|待核实|待分析|尚未生成|生成中|分析中)[。.!！]?$/.test(text)) {
    return {text:text || '尚未分析 / 待补充',recorded:false};
  }
  if (/^(?:无|暂无|未提及|(?:暂?无|未(?:识别到|发现|提及))(?:明确)?(?:风险|待办|商机)(?:线索|提示)?)[。.!！]?$/.test(text)) {
    return {text:'未识别到明确'+({todo:'待办',risk:'风险',opportunity:'商机'})[tone],recorded:false};
  }
  return {text,recorded:true};
}
function communicationMood(value) {
  const label=['积极','中性','消极','待确认'].includes(value)?value:'待判断';
  const tone=({积极:'green',消极:'red'})[label] || 'gray';
  return {label,html:`<span class="rec-badge rec-${tone}">情绪 · ${esc(label)}</span>`};
}
function signalSections(row,compact,project) {
  return '<div class="comm-signals">'+signals.map(([key,label,tone])=>{
    const value=communicationSignal(row[key],tone);
    const convert=key==='riskHint' && compact?(row.convertedRiskId?'<span class="rec-badge rec-red">已转为项目风险</span>':
      !value.recorded?'':project?.closed?'<span class="rec-muted">项目已关闭，风险仅供查看</span>':row.canConvert?
      `<button type="button" class="rec-btn comm-risk-button" data-convert="${esc(row.id)}" aria-haspopup="dialog">转为项目风险</button>`:''):'';
    return `<section class="comm-signal ${value.recorded?'comm-'+tone:'comm-signal-pending'}"><div class="comm-signal-heading"><h4>${label}</h4>${convert}</div><p>${esc(compact?displayText(value.text,180):value.text)}</p></section>`;
  }).join('')+'</div>';
}
function communicationCard(row,project,query) {
  const detail=`data-comm-open="${esc(row.id)}" aria-haspopup="dialog"`,keywords=[...new Set((row.keywords||'').split(/[,，;；、\n]+/).map(s=>s.trim()).filter(s=>s && !['无','暂无','未提及','待确认'].includes(s)))].slice(0,6);
  return `<article class="rec-panel comm-card"><header><h3><button type="button" class="comm-title" ${detail}>${esc(row.title||'客户沟通记录')}</button></h3><time>${esc(row.date||'—')}</time></header>
    <div class="comm-context"><strong>${esc(project?.name||'待关联项目')}</strong>${project?.client?'<span>'+esc(project.client)+'</span>':''}${communicationMood(row.mood).html}<span class="rec-badge rec-blue">${esc(row.source||'未记录来源')}</span></div>
    <div class="comm-keywords"><span>关键词</span>${keywords.length?keywords.map(tag=>badge(displayText(tag,28))).join(' '):'<span>待补充</span>'}</div>
    <section class="comm-brief"><h4>简要总结</h4><p>${esc(displayText(cleanBrief(row.brief),220)||'尚未生成简要总结；可在详情中查看已保存的纪要。')}</p></section>
    ${signalSections(row,true,project)}<footer><span>${esc([row.person?'沟通人 '+publicOwnerNames(row.person):'沟通人待补充',row.contact?displayText(row.contact,32):''].filter(Boolean).join(' · '))}</span><button type="button" class="rec-btn" ${detail}>查看详情 <span aria-hidden="true">→</span></button></footer></article>`;
}
function communicationDetail(row,project) {
  const meta=[['项目',project?.name],['客户',project?.client],['沟通日期',row.date],['沟通人',publicOwnerNames(row.person)],['客户联系人',row.contact],
    ['客户情绪',communicationMood(row.mood).label],['来源',row.source],['关键词',row.keywords]];
  if(row.minuteId)meta.push(['来源听记编号',row.minuteId]);
  const original=row.link?`<a class="rec-btn" href="${esc(row.link)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开听记原文 <span aria-hidden="true">↗</span></a><p class="rec-muted">录音及完整听记内容以来源为准。</p>`:'<p class="rec-muted">未提供有效的原文链接。</p>';
  return `<dl class="comm-detail-meta">${meta.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v||'待补充')}</dd></div>`).join('')}</dl>
    <section class="comm-brief"><h4>简要总结</h4><p>${esc(cleanBrief(row.brief)||'尚未生成简要总结。')}</p></section>
    ${signalSections(row,false,project)}<section class="comm-full"><h4>纪要全文</h4><p class="rec-muted comm-transcript-note">以下为系统已保存的纪要内容。</p><p class="comm-transcript">${esc(row.summary||'暂无已保存的纪要内容。')}</p></section>
    <section class="comm-full"><h4>原始听记</h4>${original}</section>`;
}
function openCommunicationDetail(ctx,row,project,opener) {
  if (document.querySelector('dialog[open]')) return;
  const dialog=document.createElement('dialog');
  dialog.className='rec-dialog comm-detail-dialog';
  dialog.setAttribute('aria-labelledby','comm-detail-title');
  const editable=project && !project.closed;
  dialog.innerHTML=`<div class="rec-workform"><header><h2 id="comm-detail-title" tabindex="-1">${esc(row.title||'客户沟通记录')}</h2><button type="button" class="rec-close" data-comm-close aria-label="关闭沟通详情">${ctx.icon('x')}</button></header><div class="rec-form-scroll comm-dialog-body">${communicationDetail(row,project)}</div><footer><button type="button" class="rec-btn" data-comm-close>关闭</button>${editable?deleteControl(ctx,'comms',row,{label:'删除记录',buttonClass:'rec-btn'})+'<button type="button" class="rec-btn rec-primary" data-comm-edit>编辑沟通</button>':''}</footer></div>`;
  document.body.append(dialog);
  const finish=(restore=true)=>{if(dialog.open)dialog.close();dialog.remove();if(restore && opener?.isConnected)opener.focus({preventScroll:true});};
  dialog.querySelectorAll('[data-comm-close]').forEach(button=>button.onclick=()=>finish());
  dialog.addEventListener('cancel',event=>{event.preventDefault();finish();});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.addEventListener('click',event=>{if(event.target===dialog)finish();});
  dialog.querySelector('[data-comm-edit]')?.addEventListener('click',()=>{finish(false);editor(ctx,'comms',row,row.projectId,undefined,()=>{});});
  dialog.querySelector('[data-delete-kind]')?.addEventListener('click',()=>{finish(false);confirmDeletion(ctx,'comms',row);});
  dialog.showModal();
  dialog.querySelector('#comm-detail-title').focus({preventScroll:true});
}
export function bindCommunicationCards(ctx,container,rows,projects) {
  for(const button of container.querySelectorAll('[data-comm-open]'))button.onclick=()=>{
    const row=rows.find(record=>record.id===button.dataset.commOpen);
    if(row)openCommunicationDetail(ctx,row,projects.get(row.projectId),button);
  };
}
const customerSections=[['comms','沟通记录'],['minutes','钉钉听记'],['customerIssues','客户问题与责任']];
export function customerSectionNav(page,projectId) {
  const query=projectId?{project:projectId}:{};
  return '<nav class="rec-tabs customer-tabs" aria-label="客户沟通栏目">'+customerSections.map(([id,label])=>
    `<a href="${esc(href(id,'',query))}"${id===page?' aria-current="page"':''}>${label}</a>`).join('')+'</nav>';
}
function editor(ctx,kind,row,projectId,source,after) {
  const config=forms[kind],initial=row || (source?{description:source.riskHint,status:'开放'}:
    kind==='comms'?{source:'手工',person:ctx.session.user?.name || ''}:kind==='risks'?{status:'开放'}:{});
  const project=ctx.data.projects.find(p=>p.id===projectId);
  const projectField=row || source?'<p class="rec-form-context">'+esc(project?.name)+'</p>':
    field('所属项目',`<select name="projectId" required>${option('',projectId,'选择项目')}${ctx.data.projects.map(p=>option(p.id,projectId,p.name)).join('')}</select>`,true,true);
  const fields=Object.entries(config.labels).filter(([key])=>!row?.external || ['mood','riskHint','opportunity'].includes(key)).map(([key,label])=>{
    const v=initial[key] || '',need=required.has(key),attr=need?' required':'';
    if(key==='owner' || key==='person') {
      const selected=names(v),projectPage=isProjectPeoplePage(ctx.route.page);
      const people=new Map((ctx.data.directory || ctx.data.members).filter(member=>member.active!==false || selected.includes(member.name))
        .map(member=>[member.name,{id:member.name,name:member.name,role:member.role}]));
      for(const name of selected) if(!people.has(name)) people.set(name,{id:name,name:projectPage || !isProjectOnlyPerson(name)?name:'原关联人员',role:'原关联'});
      return peoplePicker(esc,{name:key,label,people:[...people.values()],selected});
    }
    const input=choices[key]?`<select name="${key}"${attr}>${option('',v,'请选择')}${choices[key].map(s=>option(s,v)).join('')}</select>`:
      multiline.has(key)?`<textarea name="${key}" rows="3" maxlength="12000"${attr}>${esc(v)}</textarea>`:
      textInput(key,v,12000,need,['date','confirmedOn'].includes(key)?'date':key==='link'?'url':'text');
    return field(label,input,need,multiline.has(key));
  }).join('');
  openForm(ctx,{title:source?'转为项目风险':(row?'编辑':'新增')+config.noun,fields:projectField+fields,
    submit:(values,requestId)=>{
      for(const key of ['owner','person']) {
        if(!Array.isArray(values[key])) continue;
        const previous=names(initial[key]),chosen=values[key];
        if(key==='owner' && !chosen.length) throw new Error('请选择风险责任人');
        values[key]=chosen.length===previous.length && chosen.every(name=>previous.includes(name))?(initial[key] || ''):chosen.join('、');
      }
      return row?submitJson(ctx,'api/workspace/'+kind+'/'+encodeURIComponent(row.id),'PATCH',
        {version:ctx.data.version,revision:row.revision,...changedFields(values,row)}):
        submitJson(ctx,'api/workspace/'+kind,'POST',{version:ctx.data.version,projectId,requestId,...values,...(source && {sourceCommId:source.id})});
    },
    after:after || (ctx.route.page==='projects'?undefined:saved=>ctx.navigate(kind,saved[kind].id,kind===ctx.route.page?Object.fromEntries(ctx.route.query):{project:saved[kind].projectId}))});
}
export {editor as openProjectCustomerEditor,communicationCard};
function readBase64(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('无法读取所选材料'));
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}
function evidenceSection(ctx,row,editable) {
  const files=row.attachments.map((f,i)=>`<li>${f.id?`<button type="button" class="rec-edit-row" data-file="${i}">${esc(f.name)}</button>`:
    f.link?link(f.link,f.name):esc(f.name)}</li>`).join('');
  return `<section class="rec-panel rec-detail-pad"><h2>客户确认材料</h2><p>${row.materialComplete?'已登记确认日期和材料':'确认日期或材料待补'}</p><ul>${files}</ul>
    ${editable?'<label class="rec-field">补充确认文件（每份最多 8 MB）<input aria-label="上传确认材料" type="file" data-upload></label><div data-upload-feedback role="status"></div><div class="rec-actions" data-upload-recovery hidden><button type="button" class="rec-btn" data-check-upload>核对已保存材料</button><button type="button" class="rec-btn" data-retry-upload>重新上传</button><button type="button" class="rec-btn" data-download-draft>下载所选原件</button></div>':''}</section>`;
}
function bindFiles(ctx,row) {
  const base='api/workspace/projects/'+encodeURIComponent(row.projectId)+'/customer-evidence';
  const input=ctx.root.querySelector('[data-upload]');
  const feedback=ctx.root.querySelector('[data-upload-feedback]'), recovery=ctx.root.querySelector('[data-upload-recovery]');
  let pending=null,busy=false;
  function lock(active) {
    busy=active;
    input.disabled=active;
    for(const b of recovery.querySelectorAll('button')) b.disabled=active;
  }
  async function send() {
    if(!pending || busy)return;
    lock(true);recovery.hidden=true;feedback.textContent='正在上传…';
    try {
      await submitJson(ctx,base,'POST',{version:ctx.data.version,name:pending.name,base64:await readBase64(pending)});
      if(input.isConnected){await ctx.reload();ctx.toast('确认材料已保存');}
    } catch(err){
      if(input.isConnected){feedback.textContent=err.message+' 已保留所选文件。';recovery.hidden=false;}
    } finally {lock(false);}
  }
  input?.addEventListener('change',()=>{
    pending=input.files[0] || null;recovery.hidden=true;feedback.textContent='';
    if(!pending)return;
    if(pending.size===0 || pending.size>8*1024*1024){feedback.textContent='请选择 1 字节至 8 MB 的确认文件';pending=null;input.value='';return;}
    send();
  });
  recovery?.querySelector('[data-retry-upload]').addEventListener('click',send);
  recovery?.querySelector('[data-download-draft]').addEventListener('click',()=>{
    if(!pending)return;
    const a=document.createElement('a'), url=URL.createObjectURL(pending);
    a.href=url;a.download=pending.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
  });
  recovery?.querySelector('[data-check-upload]').addEventListener('click',async()=>{
    if(!pending || busy)return;
    lock(true);
    try{
      const response=await workspaceFetch(ctx.session,'api/workspace',{cache:'no-store'});
      if(!response.ok)throw new Error('暂时无法读取已保存材料，请稍后再核对');
      const issue=(await response.json()).customerIssues.find(r=>r.id===row.id);
      if(!issue)throw new Error('当前账号已无法查看这条客户问题');
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await pending.arrayBuffer()));
      const checksum=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
      if(!input.isConnected)return;
      if(issue.attachments.some(f=>f.name===pending.name.trim() && f.checksum===checksum)){
        await ctx.reload();ctx.toast('已核对，服务器已保存该文件');
      }else feedback.textContent='当前资料中尚未查到相同的文件，可用保留的原件重新上传。';
    }catch(err){if(input.isConnected)feedback.textContent=err.message;}finally{lock(false);}
  });
  ctx.root.querySelectorAll('[data-file]').forEach(b=>b.onclick=async()=>{
    const f=row.attachments[Number(b.dataset.file)];
    try {
      const res=await workspaceFetch(ctx.session,base+'/'+encodeURIComponent(f.id));
      if(!res.ok) throw new Error('无法读取该项目的确认文件');
      const url=URL.createObjectURL(await res.blob()),a=document.createElement('a');
      a.href=url;a.download=f.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
    } catch(err){ctx.toast(err.message);}
  });
}
export function renderCustomer(ctx) {
  const {page:kind,id,query}=ctx.route,config=forms[kind],rows=ctx.data[kind] || [];
  const projectId=query.get('project') || '';
  const projects=new Map(ctx.data.projects.map(p=>[p.id,p]));
  const editable=kind!=='customerIssues' || ctx.session.user?.role==='owner';
  const row=id?rows.find(r=>r.id===id):null;
  const fromMinutes=kind==='comms' && query.get('from')==='minutes';
  const backLink=fromMinutes?link(href('minutes','',projectId?{project:projectId}:{}),'返回钉钉听记'):
    link(href(kind,'',query),'返回'+config.title);
  if(id && !row){ctx.root.innerHTML='<div class="rec-page">'+backLink+'<p class="rec-detail-pad">当前账号无法查看该记录。</p></div>';return;}
  if (row) {
    const p=projects.get(row.projectId);
    const content=kind==='comms'?communicationDetail(row,p):'<dl class="rec-facts">'+Object.entries(config.labels).map(([key,l])=>{
      const text=row[key];
      return `<div><dt>${esc(l)}</dt><dd class="rec-prose">${key==='link' && text?link(text,text):esc(text || '—')}</dd></div>`;
    }).join('')+'</dl>';
    ctx.root.innerHTML=`<div class="rec-page">${backLink}
      <header class="rec-head"><div><h1>${esc(row[config.primary] || config.noun)}</h1>${link(href('projects',row.projectId,{tab:'customer',from:kind,fromId:row.id,back:query.toString()}),p?.name || '项目详情')}</div>
      <div class="rec-actions">${editable?btn('edit','编辑'+config.noun):''}${row.canConvert?btn('convert','转为项目风险'):''}${deleteControl(ctx,kind,row)}</div></header>
      <section class="rec-panel rec-detail-pad">${content}
      ${row.level?'<p>风险等级 '+badge(row.level)+'</p>':''}
      ${row.convertedRiskDeleted?'已转换 · 风险已删除留档':row.convertedRiskId?link(href('risks',row.convertedRiskId),'已转换 · 查看风险'):''}
      ${row.sourceCommId?link(href('comms',row.sourceCommId),'查看来源沟通'):''}</section>
      ${kind==='customerIssues'?evidenceSection(ctx,row,editable):''}</div>`;
    ctx.root.querySelector('[data-customer=edit]')?.addEventListener('click',()=>editor(ctx,kind,row,row.projectId));
    ctx.root.querySelector('[data-delete-kind]')?.addEventListener('click',()=>confirmDeletion(ctx,kind,row));
    ctx.root.querySelector('[data-customer=convert]')?.addEventListener('click',()=>editor(ctx,'risks',null,row.projectId,row));
    if(kind==='customerIssues')bindFiles(ctx,row);
    return;
  }
  const q=query.get('q') || '',manager=query.get('owner') || '';
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  const periodSet=query.has('start') || query.has('end') || query.has('period') || projectId;
  const from=query.get('start') || (!periodSet && kind==='comms'?new Date(Date.parse(today)-90*86400000).toISOString().slice(0,10):'');
  const to=query.get('end') || (!periodSet && kind==='comms'?today:'');
  const projectManagers=p=>(p?.owner||'').split(/[、,，;；]/).map(s=>s.trim()).filter(Boolean);
  const filtered=rows.filter(r=>{
    const p=projects.get(r.projectId);
    return (!projectId || r.projectId===projectId) && (!manager || projectManagers(p).includes(manager)) &&
      (kind!=='comms' || ((!from || r.date>=from) && (!to || r.date<=to))) &&
      [r[config.primary],r.summary,r.brief,r.riskHint,r.contact,r.keywords,r.todos,r.opportunity,r.mitigation,r.owner,r.description,p?.name,p?.client]
        .some(v=>String(v||'').toLowerCase().includes(q.toLowerCase()));
  });
  let list,sub='',title=config.title,addLabel='新增'+config.noun;
  if(kind==='comms') {
    title='客户沟通记录';addLabel='新增沟通记录';
    sub='先看关键信息，点击详情查看完整纪要 · 当前 '+filtered.length+' 条';
    filtered.sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
    list='<details class="comm-sync"><summary>听记同步说明</summary><p>已关联项目的听记在这里展示；项目经理也可以手工补充沟通记录。尚未关联项目的听记保留在“钉钉听记”中，关联项目后在这里展示。</p></details>'+
      (filtered.length?'<div class="comm-cards">'+filtered.map(r=>communicationCard(r,projects.get(r.projectId),query)).join('')+'</div>':'<div class="rec-panel rec-empty">暂无沟通记录</div>');
  }else if(kind==='risks') {
    addLabel='登记风险';
    const status=query.get('status')||'开放',weights={低:1,中:2,高:3};
    const count=s=>filtered.filter(r=>r.status===s).length;
    sub=count('开放')+' 项开放风险';
    const selectors=['全部',...choices.status].map(s=>{
      const dest=new URLSearchParams(query);dest.set('status',s);
      return `<a href="${esc(href(kind,'',dest))}"${s===status?' aria-current="page"':''}>${s} ${s==='全部'?filtered.length:count(s)}</a>`;
    }).join('');
    const shown=filtered.filter(r=>status==='全部' || status===r.status);
    const score=r=>(weights[r.probability]||0)*(weights[r.impact]||0);
    shown.sort((a,b)=>score(b)-score(a));
    const cells=shown.map(r=>[badge(r.level),link(href(kind,r.id,query),r.description)+
      (r.sourceCommId?'<div>'+link(href('comms',r.sourceCommId),'查看来源沟通')+'</div>':'')+
      (r.mitigation?'<p class="rec-muted">应对：'+esc(r.mitigation)+'</p>':''),esc(projects.get(r.projectId)?.name),esc(r.category),
      esc((r.probability||'—')+' / '+(r.impact||'—')),esc(publicOwnerNames(r.owner)),badge(r.status),
      `<div class="rec-actions"><button class="rec-edit-row" data-risk-edit="${esc(r.id)}">编辑</button>${deleteControl(ctx,kind,r)}</div>`]);
    list='<nav class="customer-pills" aria-label="风险状态">'+selectors+'</nav><section class="rec-panel">'+
      (cells.length?compactTable(ctx,['等级','风险','项目','类别','概率 / 影响','责任人','状态','操作'],cells):'<div class="rec-empty">暂无风险</div>')+'</section>';
  }else{
    const cells=filtered.map(r=>[link(href(kind,r.id,query),r.type),esc(projects.get(r.projectId)?.name),esc(r.description),esc(r.confirmedOn),badge(r.materialComplete?'已齐全':'待补材料')]);
    list='<section class="rec-panel">'+compactTable(ctx,['问题类型','所属项目','说明','确认日期','材料'],cells)+'</section>';
  }
  const searchLabel=kind==='comms'?'搜索纪要 / 客户 / 关键词':kind==='risks'?'搜索风险描述 / 应对 / 项目':'搜索客户问题或项目';
  ctx.root.innerHTML=`<div class="rec-page"><header class="rec-head"><div><h1>${title}</h1>${sub?'<p>'+esc(sub)+'</p>':''}</div>${editable && projects.size?btn('add',addLabel):''}</header>
    ${kind==='risks'?'':customerSectionNav(kind,projectId)}
    ${ledgerFilters(ctx,{placeholder:searchLabel,count:filtered.length+' 条',dates:kind==='comms'?['start','end',from,to]:null})}${list}</div>`;
  const form=ctx.root.querySelector('.ledger-filters');
  bindLedgerFilters(form,values=>ctx.navigate(kind,'',{...(projectId?{project:projectId}:{}),...(kind==='risks'?{status:query.get('status')||'开放'}:{}),
    ...(kind==='comms'?{period:'custom'}:{}),...values}));
  ctx.root.querySelector('[data-customer=add]')?.addEventListener('click',()=>editor(ctx,kind,null,projectId));
  if(kind==='comms')bindCommunicationCards(ctx,ctx.root,filtered,projects);
  for(const button of ctx.root.querySelectorAll('[data-convert]'))button.onclick=()=>{
    const row=filtered.find(r=>r.id===button.dataset.convert);
    if(row?.canConvert)editor(ctx,'risks',null,row.projectId,row);
  };
  for(const button of ctx.root.querySelectorAll('[data-risk-edit]'))button.onclick=()=>{
    const row=filtered.find(r=>r.id===button.dataset.riskEdit);
    if(row)editor(ctx,kind,row,row.projectId);
  };
  for(const button of ctx.root.querySelectorAll('[data-delete-id]'))button.onclick=()=>{
    const row=filtered.find(r=>r.id===button.dataset.deleteId);
    if(row)confirmDeletion(ctx,kind,row);
  };
}
