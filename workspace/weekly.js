import {weeklyChangeKey,weeklyChanges,workspaceFetch} from './auth.js';

const day=86400000;
const chinaDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function offset(iso,days) {
  return new Date(Date.parse(iso+'T00:00:00Z')+days*day).toISOString().slice(0,10);
}
function monday(value) {
  const d=new Date(value+'T00:00:00Z');
  if(!/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(d.valueOf()) || d.toISOString().slice(0,10)!==value)return '';
  return offset(value,-((d.getUTCDay()+6)%7));
}
function currentWeek() {
  // The offline demo freezes its sample dates. Newly written reports use the actual work week.
  return monday(chinaDate.format(new Date(Math.floor(performance.timeOrigin+performance.now()))));
}
function reportPeriod(week) {
  const end=offset(week,6);
  function endpoint(iso,showYear,weekday) {
    const [year,month,day]=iso.split('-');
    const label=(showYear?year+'年':'')+Number(month)+'月'+Number(day)+'日（'+weekday+'）';
    return '<time datetime="'+iso+'">'+label+'</time>';
  }
  return '<span class="weekly-period"><span class="weekly-period-label">周报周期</span> '+
    endpoint(week,true,'周一')+' 至 '+endpoint(end,end.slice(0,4)!==week.slice(0,4),'周日')+'</span>';
}
async function request(ctx,week,body) {
  const options=body?{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'};
  const res=await workspaceFetch(ctx.session,'api/workspace/weekly-reports?week='+encodeURIComponent(week),options);
  const result=await res.json();
  if(!res.ok)throw new Error(result.error || '周报读取或保存失败，请重试');
  return result;
}
function statusLabel(report) {
  return !report?'未提交':report.status==='draft'?'草稿':'已提交';
}
function badge(report) {
  return '<span class="rec-badge '+(report?.status==='submitted'?'rec-blue':'rec-gray')+'">'+statusLabel(report)+'</span>';
}
function sourceDetails(group,esc,open=false) {
  const updates=group.logs.filter(row=>row.hours==null).length;
  const summary=[group.logs.length>updates?'本人工时 '+group.hours+' 小时':'',updates?'项目进展 '+updates+' 条':''].filter(Boolean).join(' · ');
  return '<details class="weekly-source"'+(open?' open':'')+'><summary>已同步 · '+summary+'</summary><ul>'+
    group.logs.map(row=>'<li><time datetime="'+esc(row.date)+'">'+esc(row.date.slice(5))+'</time><div><strong>'+
      (row.hours==null?esc(row.kind):esc(String(row.hours))+' 小时')+'</strong><p>'+esc(row.body || '未填写说明')+'</p></div></li>').join('')+'</ul></details>';
}
function counts(report,sources) {
  const ids=new Set(sources.map(g=>g.projectId)),entries=report?.entries || [];
  for(const e of entries)if(e.projectId)ids.add(e.projectId);
  const other=entries.filter(e=>e.kind==='work').length,hours=sources.reduce((n,g)=>n+g.hours,0);
  return [ids.size?ids.size+' 个项目':'',hours?'本人工时 '+Number(hours.toFixed(4))+' 小时':'',other?other+' 项其他工作':''].filter(Boolean).join(' · ');
}
function entriesHtml(report,sources,esc) {
  function article(title,fields,linked) {
    const items=fields.filter(([,value])=>value);
    return '<article class="weekly-entry"><h4>'+esc(title)+'</h4>'+(linked?sourceDetails(linked,esc,linked.logs.length<=3):'')+
      (items.length?'<dl>'+items.map(([label,text])=>'<div><dt>'+label+'</dt><dd>'+esc(text)+'</dd></div>').join('')+'</dl>':'')+'</article>';
  }
  const entries=report?.entries || [],projects=new Map(entries.filter(e=>e.projectId).map(e=>[e.projectId,e]));
  const byId=new Map(sources.map(g=>[g.projectId,g]));
  for(const g of sources)if(!projects.has(g.projectId))projects.set(g.projectId,{projectId:g.projectId,projectName:g.projectName});
  const projectRows=[...projects.values()].map(e=>article(e.projectName,[[byId.has(e.projectId)?'补充进展':'本周进展',e.progress],['风险与协助',e.risks],['下周计划',e.plan]],byId.get(e.projectId)));
  const tasks=entries.filter(e=>e.kind==='work').map(e=>article(e.title?e.category+' · '+e.title:e.category,[['工作内容与产出',e.progress],['后续安排',e.plan]]));
  return [['项目工作',projectRows],['其他工作',tasks]].filter(([,items])=>items.length).map(([title,items])=>
    '<section class="weekly-section"><h3>'+title+'</h3>'+items.join('')+'</section>').join('');
}
let activeEditor,stopWeeklyWatch;
export function confirmWeeklyLeave() {
  return !activeEditor?.dialog.open || activeEditor.canClose();
}
export function releaseWeeklyEditor() {
  stopWeeklyWatch?.();stopWeeklyWatch=null;
  if(activeEditor?.dialog.open)activeEditor.dialog.close();
}
function editor(ctx,week,report,sources,onSaved) {
  const esc=ctx.escapeHtml, projects=new Map(ctx.data.projects.map(p=>[p.id,p.name]));
  const dialog=document.createElement('dialog');dialog.className='rec-dialog weekly-editor';dialog.setAttribute('aria-labelledby','weekly-edit-title');
  const submitted=report?.status==='submitted';
  let linked=new Map(sources.map(g=>[g.projectId,g]));
  const icon=ctx.icon;
  function section(title,addLabel,addAttr,listAttr,emptyHint) {
    return '<section class="weekly-group"><div class="weekly-group-head"><h3>'+title+'</h3>'+
      '<button type="button" class="weekly-add" '+addAttr+'>'+icon('plus',15)+addLabel+'</button></div>'+
      (listAttr==='data-project-entries'?'<div class="weekly-linked-projects" data-sources></div>':'')+'<div '+listAttr+'></div><p class="weekly-group-hint">'+emptyHint+'</p></section>';
  }
  dialog.innerHTML='<form class="rec-workform" novalidate><header><div class="weekly-heading"><h2 id="weekly-edit-title">'+(submitted?'修改周报':'填写周报')+'</h2>'+
    '<div class="weekly-byline"><span>'+esc(ctx.session.user.name)+'</span><i></i><span>'+icon('calendar',14)+reportPeriod(week)+'</span></div></div>'+
    '<button type="button" class="rec-close" data-cancel aria-label="关闭">'+icon('x',18)+'</button></header>'+
    '<div class="rec-form-scroll weekly-fields">'+
    section('项目工作','添加项目','data-add','data-project-entries','当周填报的本人工时和项目进展会自动带入，也可以手动添加项目。')+
    section('其他工作','添加其他工作','data-add-work','data-work-entries','记录样板间案例制作、公司内部支持或客户资料整理等工作。')+
    '</div><p class="rec-form-error weekly-form-error" role="alert" hidden></p>'+
    '<footer><button type="button" class="weekly-cancel" data-cancel>取消</button>'+
    (submitted?'':'<button type="submit" class="rec-btn" value="draft">保存草稿</button>')+
    '<button type="submit" class="rec-btn rec-primary" value="submitted">'+(submitted?'提交更新':'提交周报')+'</button></footer></form>';
  document.body.append(dialog);
  const form=dialog.querySelector('form'),projectList=form.querySelector('[data-project-entries]'),workList=form.querySelector('[data-work-entries]');
  const add=form.querySelector('[data-add]'),error=form.querySelector('[role=alert]');
  const rows=()=>[...form.querySelectorAll('.weekly-project')];
  const categories=['样板间案例制作','公司内部支持事项','客户资料整理','其他'];
  let groupNumber=0;
  function read() {
    return rows().map(card=>{
      const values=Object.fromEntries([...card.querySelectorAll('[name]:not([type=radio])')].map(control=>[control.name,control.value]));
      if(card.dataset.kind==='work')return {kind:'work',category:card.querySelector('input[type=radio]:checked').value,...values};
      return values;
    });
  }
  function syncOptions() {
    const cards=[...projectList.children],selected=new Set(cards.map(c=>c.querySelector('select').value).filter(Boolean));
    for(const [index,card] of cards.entries()) {
      const chooser=card.querySelector('select');
      card.querySelector('legend').textContent='项目 '+(index+1);
      card.querySelector('[data-remove]').setAttribute('aria-label','移除项目 '+(index+1));
      for(const option of chooser.options)if(option.value)option.disabled=option.value!==chooser.value && selected.has(option.value);
    }
    [...workList.children].forEach((card,index)=>{
      card.querySelector('legend').textContent='工作事项 '+(index+1);
      card.querySelector('[data-remove]').setAttribute('aria-label','移除工作事项 '+(index+1));
    });
    add.disabled=cards.some(c=>!c.querySelector('select').value) || [...projects.keys()].every(id=>selected.has(id));
  }
  const requiredMark='<b aria-hidden="true"> *</b>', optionalMark='<small>选填</small>';
  function textField(key,label,required) {
    return '<label class="rec-field"><span>'+label+(required?requiredMark:optionalMark)+'</span><textarea name="'+key+'" rows="2" maxlength="3000"'+(required?' required':'')+'></textarea></label>';
  }
  function addRow(kind,entry={}) {
    const card=document.createElement('fieldset');card.className='weekly-project';card.dataset.kind=kind;
    const work=kind==='work',uid='weekly-choice-'+(++groupNumber);
    const remove='<button type="button" class="weekly-remove" data-remove>'+icon('x',13)+'移除</button>';
    let contents;
    if(work) {
      const types=categories.map(type=>'<label class="weekly-choice"><input type="radio" name="'+uid+'" value="'+type+'"'+
        (type===(entry.category || categories[0])?' checked':'')+'><span>'+icon('check',14)+type+'</span></label>').join('');
      contents='<div class="weekly-row-head"><span id="'+uid+'-label">工作类型</span>'+remove+'</div>'+
        '<div class="weekly-choices" role="radiogroup" aria-labelledby="'+uid+'-label">'+types+'</div>'+
        '<label class="rec-field"><span data-title-label></span><input name="title" maxlength="150"></label>'+
        '<div class="weekly-pair">'+textField('progress','工作内容与产出',true)+textField('plan','后续安排',false)+'</div>';
    } else {
      const choices=new Map([...projects,...[...linked.values()].map(g=>[g.projectId,g.projectName])]);
      if(entry.projectId && !choices.has(entry.projectId))choices.set(entry.projectId,entry.projectName);
      contents='<div class="weekly-row-head"><label for="'+uid+'">关联项目'+requiredMark+'</label>'+remove+'</div>'+
        '<div class="weekly-select"><select id="'+uid+'" name="projectId" required><option value="">选择负责的项目</option>'+
        [...choices].map(([id,name])=>'<option value="'+esc(id)+'">'+esc(name)+'</option>').join('')+'</select>'+icon('chevron-down',16)+'</div>'+
        textField('progress','本周进展',true)+'<div class="weekly-pair">'+textField('plan','下周计划',true)+textField('risks','风险与协助',false)+'</div>';
    }
    card.innerHTML='<legend class="weekly-sr-only"></legend>'+contents;
    for(const el of card.querySelectorAll('[name]:not([type=radio])'))if(entry[el.name]!=null)el.value=entry[el.name];
    const select=card.querySelector('select');
    if(work) {
      function updateTitle() {
        const required=card.querySelector('input[type=radio]:checked').value==='其他';
        card.querySelector('[data-title-label]').innerHTML='事项名称'+(required?requiredMark:optionalMark);
        card.querySelector('[name=title]').required=required;
      }
      card.querySelector('.weekly-choices').onchange=updateTitle;
      updateTitle();
    } else {
      if(!entry.projectId && projects.size===1)select.value=[...projects.keys()][0];
      select.onchange=()=>{applyRequirements(card);syncOptions();};
      applyRequirements(card);
    }
    const list=work?workList:projectList,addButton=work?form.querySelector('[data-add-work]'):add;
    card.querySelector('[data-remove]').onclick=()=>{
      const adjacent=card.nextElementSibling || card.previousElementSibling;
      card.remove();syncOptions();(adjacent?.querySelector('[data-remove]') || addButton).focus();
    };
    list.append(card);syncOptions();return select || card.querySelector('input[type=radio]:checked');
  }
  function applyRequirements(card) {
    const auto=linked.has(card.querySelector('select').value);
    for(const [key,label] of [['progress',auto?'补充进展':'本周进展'],['plan','下周计划']]) {
      const input=card.querySelector('[name="'+key+'"]');
      input.required=!auto;input.closest('label').querySelector('span').innerHTML=label+(auto?optionalMark:requiredMark);
    }
  }
  function setSources(groups) {
    linked=new Map(groups.map(g=>[g.projectId,g]));
    const block=form.querySelector('[data-sources]');
    const expanded=new Set([...block.querySelectorAll('details[open]')].map(el=>el.parentElement.dataset.project));
    block.innerHTML=groups.map(g=>'<article data-project="'+esc(g.projectId)+'"><div class="weekly-linked-head"><h4>'+esc(g.projectName)+'</h4>'+
      '<button type="button" class="weekly-add" data-supplement>补充此项目</button></div>'+sourceDetails(g,esc,expanded.has(g.projectId))+'</article>').join('');
    for(const card of projectList.children)applyRequirements(card);
    projectList.nextElementSibling.hidden=Boolean(groups.length);
  }
  form.querySelector('[data-sources]').onclick=e=>{
    const btn=e.target.closest('[data-supplement]');if(!btn)return;
    const id=btn.closest('[data-project]').dataset.project;
    const existing=[...projectList.children].find(c=>c.querySelector('select').value===id);
    const select=existing?.querySelector('select') || addRow('project',{projectId:id,projectName:linked.get(id).projectName});
    select.closest('fieldset').querySelector('[name=progress]').focus();
  };
  setSources(sources);
  for(const entry of report?.entries || [])addRow(entry.kind==='work'?'work':'project',entry);
  syncOptions();
  add.onclick=()=>addRow('project').focus();
  form.querySelector('[data-add-work]').onclick=()=>addRow('work').focus();
  const original=JSON.stringify(read());let busy=false;
  const canClose=()=>!busy && (JSON.stringify(read())===original || confirm('放弃本次尚未保存的周报修改？'));
  activeEditor={dialog,canClose,setSources};
  function close() {if(canClose())dialog.close();}
  function beforeUnload(e) {if(busy || JSON.stringify(read())!==original){e.preventDefault();e.returnValue='';}}
  window.addEventListener('beforeunload',beforeUnload);
  dialog.addEventListener('close',()=>{window.removeEventListener('beforeunload',beforeUnload);if(activeEditor?.dialog===dialog)activeEditor=null;dialog.remove();},{once:true});
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  form.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=close);
  form.onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    const status=e.submitter?.value || (submitted?'submitted':'draft'),entries=read();
    if(!entries.length && !linked.size){error.textContent='请至少添加一个项目或一项其他工作';error.hidden=false;return;}
    for(const [i,entry] of entries.entries()) {
      const work=entry.kind==='work',card=rows()[i];
      const required=work?(entry.category==='其他'?[['title','事项名称'],['progress','工作内容与产出']]:[['progress','工作内容与产出']]):
        (linked.has(entry.projectId)?[['projectId','项目']]:[['projectId','项目'],['progress','本周进展'],['plan','下周计划']]);
      for(const [key,label] of required) {
        if((key==='projectId' || status==='submitted') && !entry[key].trim()) {
          error.textContent=card.querySelector('legend').textContent+'：请'+(key==='projectId'?'选择':'填写')+label;
          error.hidden=false;card.querySelector('[name="'+key+'"]').focus();return;
        }
      }
    }
    error.hidden=true;busy=true;form.inert=true;
    try {
      const supplements=entries.filter(e=>!linked.has(e.projectId) || e.progress.trim() || e.risks.trim() || e.plan.trim());
      const saved=await request(ctx,week,{status,revision:report?.revision || 0,entries:supplements});
      dialog.close();onSaved(saved.report,saved.sources);ctx.toast(status==='draft'?'草稿已保存':'周报已提交');
    } catch(err){error.textContent=err.message;error.hidden=false;}
    finally {busy=false;form.inert=false;}
  };
  dialog.showModal();
}
export async function renderWeekly(ctx) {
  const esc=ctx.escapeHtml,owner=ctx.session.user?.role==='owner',today=currentWeek();
  const week=monday(ctx.route.query.get('week') || '') || today;
  const go=value=>{if(value)ctx.navigate('weekly','',value===today?{}:{week:value});};
  ctx.root.innerHTML='<div class="rec-page weekly-page"><header class="rec-head"><div><h1>项目周报</h1><p>'+esc(owner?'项目经理提交情况':ctx.session.user.name)+'</p></div></header>'+
    '<div class="weekly-toolbar"><button class="rec-btn" data-prev>上一周</button><label>周报周期 <input type="date" aria-label="选择周报所在日期" value="'+week+'"></label><span>至 '+offset(week,6)+'</span><button class="rec-btn" data-next>下一周</button>'+
    (week!==today?'<button class="rec-btn" data-current>本周</button>':'')+'</div><section class="rec-panel rec-report" data-weekly-body aria-live="polite">正在读取周报…</section></div>';
  const section=ctx.root.querySelector('[data-weekly-body]');
  ctx.root.querySelector('[data-prev]').onclick=()=>go(offset(week,-7));
  ctx.root.querySelector('[data-next]').onclick=()=>go(offset(week,7));
  const current=ctx.root.querySelector('[data-current]');if(current)current.onclick=()=>go(today);
  const date=ctx.root.querySelector('input[type=date]');date.onchange=()=>{const w=monday(date.value);if(!w || w===week)date.value=week;else go(w);};
  let sequence=0,renderedData='';
  function myReport(report,sources) {
    if(!section.isConnected)return;
    section.innerHTML='<div class="weekly-head"><div class="weekly-report-title"><div><h2>我的周报</h2>'+badge(report)+'</div>'+reportPeriod(week)+'</div><button type="button" class="rec-btn rec-primary" data-write>'+
      (report?.status==='submitted'?'修改周报':report?'继续填写':'填写周报')+'</button></div>'+
      (report || sources.length?'<p class="weekly-meta">'+counts(report,sources)+(report?' · 最近保存 '+esc(stamp.format(new Date(report.updatedAt))):'')+'</p>'+entriesHtml(report,sources,esc):
        '<p class="weekly-empty">本周暂无工时或项目进展，可直接填写其他工作。</p>');
    section.querySelector('[data-write]').onclick=()=>editor(ctx,week,report,sources,(saved,linked)=>{++sequence;renderedData=JSON.stringify({report:saved,sources:linked});myReport(saved,linked);});
  }
  async function refresh() {
    const ticket=++sequence;
    try {
      const data=await request(ctx,week);
      if(ticket!==sequence || !section.isConnected)return;
      const fingerprint=JSON.stringify(data);
      if(fingerprint===renderedData)return;
      renderedData=fingerprint;
      if(!owner){myReport(data.report,data.sources);activeEditor?.setSources(data.sources);return;}
      const expanded=new Set([...section.querySelectorAll('details[open][data-manager]')].map(el=>el.dataset.manager));
      const submitted=data.managers.filter(m=>m.report).length;
      section.innerHTML='<div class="weekly-head"><h2>周报提交情况</h2><span class="weekly-meta">已提交 '+submitted+' / '+data.managers.length+' 人</span></div>'+
        (data.managers.map(m=>m.report?
          '<details class="weekly-manager" data-manager="'+esc(m.id)+'"'+(expanded.has(m.id)?' open':'')+'><summary><strong>'+esc(m.name)+'</strong>'+badge(m.report)+reportPeriod(week)+'<span class="weekly-summary-info">'+counts(m.report,m.sources)+' · 最近保存 '+esc(stamp.format(new Date(m.report.updatedAt)))+'</span></summary>'+entriesHtml(m.report,m.sources,esc)+'</details>':
          '<div class="weekly-manager weekly-pending"><strong>'+esc(m.name)+'</strong>'+badge(null)+'</div>').join('') || '<p class="weekly-empty">暂无项目经理。</p>');
    } catch(err){if(ticket===sequence && section.isConnected){renderedData='';section.innerHTML='<p role="alert">'+esc(err.message)+'</p><button class="rec-btn" data-retry>重新读取</button>';section.querySelector('[data-retry]').onclick=refresh;}}
  }
  const controller=new AbortController(),options={signal:controller.signal};
  stopWeeklyWatch=()=>controller.abort();
  weeklyChanges?.addEventListener('message',refresh,options);
  window.addEventListener('focus',refresh,options);
  window.addEventListener('storage',e=>{if(e.key===weeklyChangeKey)refresh();},options);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();},options);
  await refresh();
}
