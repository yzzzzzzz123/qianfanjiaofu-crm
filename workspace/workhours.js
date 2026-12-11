import {isProjectOnlyPerson,isProjectPeoplePage,publicMemberName,workspaceFetch} from './auth.js';
import {deleteControl,confirmDeletion} from './records.js';
import {renderHourAnalysis} from './workhours-analysis.js';
import {bindPeoplePickers,peoplePicker} from './people-picker.js';

const api='api/workspace/workhours';
const fmt=value=>Number(value.toFixed(4)).toLocaleString('zh-CN',{maximumFractionDigits:4});
export const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export function workhourNavigation(active) {
  const tabs=[['records','#/workhours','填报明细'],['analysis','#/workhours?tab=analysis','每日分析'],['team','#/team','成员与项目']];
  return '<nav class="hours-nav" aria-label="工时栏目">'+tabs.map(([id,url,title])=>
    '<a href="'+url+'"'+(active===id?' aria-current="page"':'')+'>'+title+'</a>').join('')+'</nav>';
}
function breakdown(title,totals,labels,total,esc) {
  const entries=[...totals].sort((a,b)=>b[1]-a[1] || (labels.get(a[0]) || a[0]).localeCompare(labels.get(b[0]) || b[0],'zh-CN'));
  const scrollable=entries.length>6;
  const hint=scrollable?'<small>共 '+entries.length+' 项 · 可滚动查看</small>':'';
  return '<section class="rec-panel hours-breakdown"><h2>'+title+hint+'</h2>'+(entries.length?
    '<ul'+(scrollable?' class="breakdown-scroll" tabindex="0" aria-label="'+esc(title)+'完整列表"':'')+'>'+entries.map(([key,hours])=>'<li><span>'+esc(labels.get(key) || key)+'</span><progress max="'+total+'" value="'+hours+'" aria-hidden="true"></progress><b>'+fmt(hours/8)+' 人天</b></li>').join('')+'</ul>':
    '<p class="rec-empty">暂无数据</p>')+'</section>';
}
async function request(ctx,path,method='GET',body) {
  const init={method,credentials:'same-origin',cache:'no-store'};
  if (body) Object.assign(init,{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const res=await workspaceFetch(ctx.session,path,init);
  if (res.status===401) {location.reload();throw new Error('请重新登录');}
  const result=await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error || '工时服务暂时不可用'),{status:res.status});
  return result;
}
let pendingOpen;
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
export function workhourButton(ctx,attributes='',label='填报工时',primary=true) {
  return '<button type="button" class="rec-btn hour-entry '+(primary?'rec-primary':'rec-small')+'" '+attributes+'>'+label+'</button>';
}
export async function openWorkhourForm(ctx,{projectId='',memberId='',date='',data,record,afterSave,trigger}={}) {
  if(document.querySelector('dialog[open]')) return;
  const href=location.href,anchor=trigger || ctx.root.firstElementChild;
  if(pendingOpen?.href===href && pendingOpen.anchor?.isConnected) return;
  const opening={href,anchor};pendingOpen=opening;
  trigger?.setAttribute('aria-busy','true');
  try {
    const model=data || await request(ctx,api);
    if(opening!==pendingOpen || location.href!==href || !anchor?.isConnected || document.querySelector('dialog[open]')) return;
    const project=model.projects.find(p=>p.id===(record?.projectId || projectId));
    if((projectId || record) && (!project || project.closed)) {ctx.toast('此项目当前无法填报工时');return;}
    if(!model.projects.some(p=>!p.closed)) {ctx.toast('当前账号没有可填报工时的项目');return;}
    const latest=record && model.rows.find(row=>row.id===record.id);
    if(record && !latest){ctx.toast('这条工时已变更，请刷新后再编辑');return;}
    formDialog(ctx,model,projectId,latest,validDate(date)?date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(performance.timeOrigin+performance.now()),memberId,afterSave);
  } catch(error) {if(anchor?.isConnected)ctx.toast(error.message);}
  finally {trigger?.removeAttribute('aria-busy');if(opening===pendingOpen)pendingOpen=null;}
}
function formDialog(ctx,data,projectId,record,workDate,memberId,afterSave) {
  const esc=ctx.escapeHtml, dialog=document.createElement('dialog');
  const projectPage=isProjectPeoplePage(ctx.route.page);
  const labelMember=name=>projectPage?name:publicMemberName(name);
  dialog.className='rec-dialog hour-dialog';
  dialog.setAttribute('aria-labelledby','hour-title');
  const projects=data.projects.filter(p=>!p.closed);
  const catalog=new Map(ctx.data.projects.map(p=>[p.id,p]));
  const projectLabels=projects.map(p=>({...p,label:[catalog.get(p.id)?.client,p.name].filter(Boolean).join(' · ')}));
  const options=(rows,selected)=>rows.map(row=>'<option value="'+esc(row.id)+'"'+(row.id===selected?' selected':'')+'>'+esc(row.label || row.name)+'</option>').join('');
  const field=(name,title,control,help='')=>'<div class="hour-field"><label for="hour-'+name+'">'+title+'</label>'+
    control.replace('NAME','id="hour-'+name+'" name="'+name+'"')+(help?'<small>'+help+'</small>':'')+'</div>';
  const noteOnly=Boolean(record);
  const chosen=record?.projectId || projectId || (projects.length===1?projects[0].id:'');
  const fields=noteOnly?'<p class="hour-context">'+esc([record.projectName,record.date,labelMember(record.memberName),fmt(record.hours)+' 小时'].join(' · '))+'</p>':
    field('project','本条工时所属项目','<select required NAME autofocus><option value="">请选择项目</option>'+options(projectLabels,chosen)+'</select>','一天参与多个项目时，请按项目分别填报。')+
    '<div data-hour-people></div>'+
    field('date','工作日期','<input type="date" NAME required value="'+esc(record?.date || workDate)+'">')+
    field('hours','每人投入小时','<div class="hour-amount"><input type="number" NAME min="0.01" step="0.01" max="24" required inputmode="decimal" placeholder="0.00"><span aria-hidden="true">小时</span></div>')+
    field('type','工作类型','<select required NAME>'+data.types.map(t=>'<option'+(t===(record?.workType || '交付实施')?' selected':'')+'>'+esc(t)+'</option>').join('')+'</select>');
  dialog.innerHTML='<form class="rec-workform"><header><h2 id="hour-title">'+(noteOnly?'修改工时说明':'按项目填报工时')+'</h2><button type="button" class="rec-close" data-cancel aria-label="关闭表单">'+ctx.icon('x')+'</button></header>'+
    '<div class="hour-scroll"><div class="rec-fields">'+fields+field('content',record?'工作说明':'本项目工作内容','<textarea NAME rows="3" required maxlength="4000" placeholder="填写本次在该项目完成或推进的工作">'+esc(record?.content || '')+'</textarea>')+
    (noteOnly?'':'<p class="hour-day-total" role="status" aria-live="polite"></p>')+'</div>'+
    '<p role="alert" class="rec-form-error" hidden></p></div><footer><button type="button" class="rec-btn" data-cancel>取消</button>'+
    '<button type="submit" class="rec-btn rec-primary">'+(noteOnly?'保存说明':'保存并核对')+'</button></footer></form>';
  document.body.append(dialog);
  const form=dialog.querySelector('form'), f=form.elements, error=form.querySelector('[role=alert]');
  const knownRows=new Map(data.rows.map(row=>[row.id,row]));
  let preferred=memberId?[memberId]:null,requestId=crypto.randomUUID(),saving=false,saved=false;
  const selected=()=>new FormData(form).getAll('person');
  function updateTotal() {
    if(noteOnly)return;
    const summary=form.querySelector('.hour-day-total');
    const ids=selected(), totals=new Map(ids.map(id=>[id,0]));
    const ready=f.project.value && ids.length && validDate(f.date.value);
    if(ready)for(const row of knownRows.values())if(totals.has(row.memberId) && row.date===f.date.value)totals.set(row.memberId,totals.get(row.memberId)+row.hours);
    const input=f.hours.valueAsNumber || 0;
    const project=hours=>Math.round((hours+input)*10000)/10000;
    const excess=ready && [...totals.values()].some(hours=>project(hours)>24);
    summary.classList.toggle('over-limit',Boolean(excess));
    summary.textContent=!ready?'选择项目、人员和工作日期后，可查看当天累计工时。':ids.length>1?
      '已选 '+ids.length+' 人，每个人会按填写的小时数各保存一条。':
      '该人员当天可见已录 '+fmt(totals.get(ids[0]))+' 小时，计入本条后 '+fmt(project(totals.get(ids[0])))+' 小时。';
    if(excess) summary.textContent+=' 所选人员中有人将超过每日 24 小时上限。';
    f.hours.setCustomValidity(excess?'同一人员当天跨项目累计不能超过 24 小时。':'');
  }
  function people() {
    const project=projects.find(p=>p.id===f.project.value);
    const source=project || projects[0];
    const list=(source?.contributors || source?.people || []).filter(person=>projectPage || !isProjectOnlyPerson(person.name));
    if(!preferred && ctx.session.user.role!=='owner') {
      const matches=list.filter(person=>person.name===ctx.session.user.name);
      if(matches.length===1)preferred=[matches[0].id];
    }
    const picker=form.querySelector('[data-hour-people]');
    picker.innerHTML=peoplePicker(esc,{name:'person',label:'实际投入人员',people:list,selected:preferred || []});
    bindPeoplePickers(picker);
    updateTotal();
  }
  if (!noteOnly) {
    people();
    f.project.addEventListener('change',people);
    form.querySelector('[data-hour-people]').addEventListener('change',()=>{preferred=selected();updateTotal();});
    f.date.addEventListener('input',updateTotal);
    f.hours.addEventListener('input',updateTotal);
  }
  async function readSaved(body) {
    const search=new URLSearchParams(record ? {project:body.projectId} : {project:body.projectId,requestId:body.requestId});
    const current=await request(ctx,api+'?'+search);
    const rows=record?current.rows.filter(r=>r.id===record.id):current.rows;
    const same=rows.length===(record?1:body.memberIds.length) && rows.every(row=>row.content===body.content.trim() &&
      (noteOnly || body.memberIds.includes(row.memberId) && ['projectId','date','hours','workType'].every(k=>row[k]===body[k])));
    return {rows,same};
  }
  const serialize=()=>JSON.stringify([...new FormData(form)]);
  const initial=serialize();
  function dismiss() {if (!saving && (serialize()===initial || confirm('放弃尚未保存的工时修改？'))) dialog.close();}
  function leaving(e) {if (dialog.open && serialize()!==initial) {e.preventDefault();e.returnValue='';}}
  window.addEventListener('beforeunload',leaving);
  dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
  dialog.querySelectorAll('[data-cancel]').forEach(btn=>btn.onclick=dismiss);
  dialog.addEventListener('close',()=>{
    window.removeEventListener('beforeunload',leaving);
    dialog.remove();
    if (saved) Promise.resolve().then(()=>afterSave?afterSave(record?.date || f.date.value):ctx.reload()).catch(err=>ctx.toast(err.message));
  },{once:true});
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    if (saving) return;
    const memberIds=noteOnly?[]:selected();
    if(!noteOnly && !memberIds.length) {
      error.textContent='请选择至少一位实际投入人员。';error.hidden=false;
      const picker=form.querySelector('[data-hour-people] details');
      picker.open=true;picker.querySelector('summary').focus();return;
    }
    const body=record?{projectId:record.projectId,revision:record.revision,content:f.content.value}:
      {requestId,projectId:f.project.value,content:f.content.value};
    if(!noteOnly){
      Object.assign(body,{memberIds,date:f.date.value,hours:f.hours.valueAsNumber,workType:f.type.value});
    }
    const submitted=serialize();
    saving=true;error.hidden=true;
    form.querySelector('.rec-fields').inert=true;
    for(const el of form.querySelectorAll('button')) el.disabled=true;
    try {
      await request(ctx,record?api+'/'+encodeURIComponent(record.id):api,record?'PATCH':'POST',{version:data.version,...body});
      const {same}=await readSaved(body);
      if(!same)throw new Error('保存后回读的数据与本次填报尚未核对一致。');
      saved=true;
      ctx.toast(noteOnly?'工时说明已保存':memberIds.length+' 条工时已保存并核对');
      dialog.close();
    } catch(err) {
      error.textContent=err.message;error.hidden=false;
      if (!err.status || err.status===409 || err.status>=500) {
        const note=document.createElement('span');
        note.textContent=' 草稿已保留，请先核对已保存记录。';
        const download=document.createElement('button');
        download.type='button';download.className='rec-btn';download.textContent='下载工时草稿';
        download.onclick=()=>{
          const url=URL.createObjectURL(new Blob([JSON.stringify({...body,version:data.version},null,2)],{type:'application/json;charset=utf-8'}));
          const link=document.createElement('a');link.href=url;link.download='工时草稿.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
        };
        const check=document.createElement('button');
        check.type='button';check.className='rec-btn';check.textContent='核对已保存记录';
        check.onclick=async()=>{
          check.disabled=true;
          try {
            const {rows,same}=await readSaved(body),actual=rows[0];
            if(same) {
              saved=true;
              if(serialize()===submitted) {ctx.toast('已核对，保存的工时与草稿一致');dialog.close();return;}
              note.textContent=' 已确认上一份工时保存成功，当前修改仍保留。';
              if(record){record.revision=actual.revision;record.projectId=actual.projectId;}
              else requestId=crypto.randomUUID();
              return;
            }
            note.textContent=rows.length>1?' 此前请求已保存 '+rows.length+' 条，请在工时明细核对后继续。':
              actual?' 当前记录为 '+actual.date+'，'+labelMember(actual.memberName)+'，'+fmt(actual.hours)+' 小时，'+actual.workType+'。说明：'+actual.content+'。请核对后继续编辑。':' 尚未查到该笔工时，可以用当前草稿重试。';
            if(record && actual){record.revision=actual.revision;record.projectId=actual.projectId;}
            // An earlier submission with the same key may have completed with different content.
            if(!record && actual) requestId=crypto.randomUUID();
          } catch(e) {note.textContent=' 核对未完成。'+e.message;}
          finally {check.disabled=false;}
        };
        error.append(note,document.createElement('br'),download,' ',check);
      }
    }
    finally {
      saving=false;form.querySelector('.rec-fields').inert=false;
      for(const el of form.querySelectorAll('button'))el.disabled=false;
      if(!error.hidden)error.scrollIntoView({block:'nearest'});
    }
  });
  dialog.showModal();
}
export async function renderWorkhours(ctx) {
  const {root,escapeHtml:esc}=ctx,query=ctx.route.query;
  const returnId=query.get('returnProject'),showReturn=returnId && ctx.data.projects.some(p=>p.id===returnId);
  const returnParams=new URLSearchParams(query.get('projectBack') || '');returnParams.set('tab','delivery');
  const back=showReturn?'<a class="rec-back" href="'+esc('#/projects/'+encodeURIComponent(returnId)+'?'+returnParams)+'">'+ctx.icon('chevron-left')+'返回项目详情</a>':'';
  root.innerHTML='<div class="rec-page hours-page">'+back+'<header class="hours-page-title"><div><h1>工时填报</h1><p>按项目记录实际投入，同一天可分别填报多个项目。</p></div></header><div class="hours-body" aria-busy="true">正在读取工时…</div></div>';
  const page=root.querySelector('.hours-page'),body=page.querySelector('.hours-body');
  let data;
  try {data=await request(ctx,api);}
  catch(err) {
    if (page.isConnected) {body.textContent=err.message;const btn=document.createElement('button');btn.className='rec-btn';btn.textContent='重新读取';btn.onclick=()=>renderWorkhours(ctx);body.append(btn);body.removeAttribute('aria-busy');}
    return;
  }
  if (!page.isConnected) return;
  body.removeAttribute('aria-busy');
  const analysis=query.get('tab')==='analysis';
  body.innerHTML=workhourNavigation(analysis?'analysis':'records')+'<div class="hours-content"></div>';
  const host=body.querySelector('.hours-content');
  if (analysis) {
    page.querySelector('.hours-page-title').insertAdjacentHTML('beforeend',workhourButton(ctx,'data-analysis-hour disabled'));
    renderHourAnalysis(host,ctx,query);return;
  }
  let pid=query.get('project') || '',person=query.get('member') || '',kind=query.get('kind') || '',from=query.get('from') || '',to=query.get('to') || '',current=1;
  let manager=query.get('manager') || '',keyword=query.get('q') || '';
  const projectsById=new Map(ctx.data.projects.map(p=>[p.id,p]));
  const title=page.querySelector('.hours-page-title');
  title.insertAdjacentHTML('beforeend',workhourButton(ctx,'data-hour="add"'));
  if(ctx.session.user.role==='pm')title.insertAdjacentHTML('beforeend','<a class="rec-btn" data-report-link href="#/weekly'+(from && from===to?'?week='+encodeURIComponent(from):'')+'">我的周报</a>');
  const addButton=title.querySelector('button');
  const refresh=async savedDate=>{
    const link=title.querySelector('[data-report-link]');
    if(link && validDate(savedDate)){link.href='#/weekly?week='+savedDate;link.textContent='查看填报当周周报';}
    await ctx.reload({draw:false});
    if(!host.isConnected)return;
    data=await request(ctx,api);
    if(host.isConnected)paint();
  };
  addButton.onclick=()=>openWorkhourForm(ctx,{data,projectId:pid,memberId:person,date:from===to?from:'',trigger:addButton,afterSave:refresh});
  const names=p=>(p?.owner || '').split(/[、，,；;\n]/).map(s=>s.trim()).filter(Boolean);
  const managers=[...new Set(ctx.data.projects.flatMap(names))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const projectLabels=new Map(data.projects.map(p=>[p.id,p.name]));
  function paint() {
    addButton.disabled=!data.projects.some(p=>!p.closed && (!pid || p.id===pid));
    const text=keyword.toLocaleLowerCase();
    const rows=data.rows.filter(r=>{
      if(!Number.isFinite(r.hours) || r.hours<=0)return false;
      const project=projectsById.get(r.projectId);
      return (!pid||r.projectId===pid)&&(!person||r.memberId===person)&&(!kind||r.workType===kind)&&(!from||r.date>=from)&&(!to||r.date<=to)&&
        (!manager||names(project).includes(manager))&&(!text||[publicMemberName(r.memberName),r.projectName,project?.client,r.workType,r.content].some(s=>String(s || '').toLocaleLowerCase().includes(text)));
    });
    const byType=new Map(),byProject=new Map(),people=new Set();
    let total=0;
    for(const row of rows) {
      const type=row.workType || '其他';
      total+=row.hours;byType.set(type,(byType.get(type) || 0)+row.hours);
      byProject.set(row.projectId,(byProject.get(row.projectId) || 0)+row.hours);
      if(row.memberId || row.memberName) people.add(row.memberId || row.memberName);
    }
    const stat=(symbol,label,value,unit,note='')=>'<div class="rec-metric"><span class="kpi-symbol" aria-hidden="true">'+ctx.icon(symbol,17)+'</span><span>'+label+'</span><strong>'+value+(unit?' <small class="stat-unit">'+unit+'</small>':'')+'</strong>'+(note?'<small>'+note+'</small>':'')+'</div>';
    const p=data.projects.find(p=>p.id===pid);
    const over=p && p.actualDays!=null && p.estimatedDays!=null && p.actualDays>p.estimatedDays;
    const size=30,pages=Math.max(1,Math.ceil(rows.length/size));current=Math.min(current,pages);
    host.innerHTML='<div class="hours-toolbar"><form class="hours-filters"><div class="hours-filter-line"><span>时间</span>'+
      '<input aria-label="开始日期" data-field="from" type="date" value="'+esc(from)+'"><span>至</span><input aria-label="结束日期" data-field="to" type="date" value="'+esc(to)+'">'+
      (ctx.session.user.role==='owner'?'<div class="hours-switch" role="group" aria-label="筛选项目经理"><span>项目经理</span>'+['',...managers].map(name=>'<button type="button" data-hour-manager="'+esc(name)+'" aria-pressed="'+(name===manager)+'">'+esc(name || '全部')+'</button>').join('')+'</div>':'')+
      '<input type="search" data-hour-search aria-label="搜索成员 / 项目 / 内容" placeholder="搜索成员 / 项目 / 内容" value="'+esc(keyword)+'"><small>'+rows.length+' 条</small>'+
      (keyword?'<button type="button" class="rec-btn rec-small" data-clear-hour-search>清除搜索</button>':'')+'</div>'+
      '</form></div>'+
      '<p role="alert" class="hour-error" hidden></p>'+
      '<div class="rec-metrics hours-stats">'+stat('clock','筛选内累计投入',rows.length?fmt(total/8):'暂无记录',rows.length?'人天':'',rows.length?fmt(total)+' 小时':'未填报')+
      stat('users','投入人员',fmt(people.size),'人')+stat('briefcase','关联项目',fmt(byProject.size),'个')+stat('clipboard','工时记录',fmt(rows.length),'条')+'</div>'+
      (p?'<div class="hours-project-summary"><strong>'+esc(p.name)+'</strong><span>实际 '+(p.actualDays==null?'待填报':fmt(p.actualDays)+' 人天')+'</span><span>预计 '+(p.estimatedDays==null?'待评估':fmt(p.estimatedDays)+' 人天')+'</span>'+(over?'<b>超出 '+fmt(p.actualDays-p.estimatedDays)+' 人天</b>':'')+'</div>':'')+
      '<div class="hours-breakdowns">'+breakdown('按工作类型',byType,new Map(),total,esc)+breakdown('按项目投入',byProject,projectLabels,total,esc)+'</div>'+
      '<section class="rec-panel hours-detail"><header><h2>填报明细</h2><small>'+rows.length+' 条</small></header>'+
      (rows.length?'<div class="hours-scroll"><table><thead><tr>'+['日期','实际投入人员 / 录入人','项目','工时','人天','类型','说明','操作'].map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+
      rows.slice((current-1)*size,current*size).map(r=>'<tr><td>'+esc(r.date)+'</td><td>'+esc(publicMemberName(r.memberName) || '未记录')+'<small>'+esc(r.contributionRole || '')+' · 录入：'+esc(publicMemberName(r.recorderName) || '未记录')+'</small></td><td>'+esc(r.projectName)+'</td><td>'+fmt(r.hours)+' h</td><td>'+fmt(r.hours/8)+'</td><td>'+esc(r.workType || '未分类')+'</td><td>'+esc(r.content)+'</td><td>'+
        (data.projects.find(p=>p.id===r.projectId)?.closed?'只读':'<button class="rec-link hour-as-link" data-note="'+esc(r.id)+'">修改说明</button>'+deleteControl(ctx,'workhours',r))+'</td></tr>').join('')+'</tbody></table></div>':'<p class="rec-empty">当前筛选下没有工时记录</p>')+
      (pages>1?'<div class="rec-paging"><span>'+current+' / '+pages+'</span><div><button class="rec-btn" data-hour="prev"'+(current===1?' disabled':'')+'>上一页</button> <button class="rec-btn" data-hour="next"'+(current===pages?' disabled':'')+'>下一页</button></div></div>':'')+'</section>';
  }
  let searchTimer;
  function updateSearch() {
    clearTimeout(searchTimer);
    const old=host.querySelector('[data-hour-search]'),focused=document.activeElement===old,end=old.selectionEnd;
    keyword=old.value;current=1;paint();
    if(focused){const input=host.querySelector('[data-hour-search]');input.focus({preventScroll:true});input.setSelectionRange(end,end);}
  }
  host.onsubmit=e=>{e.preventDefault();updateSearch();};
  host.oninput=e=>{if(e.target.matches('[data-hour-search]') && !e.isComposing){clearTimeout(searchTimer);searchTimer=setTimeout(()=>{if(host.isConnected)updateSearch();},220);}};
  host.onchange=e=>{
    const f=e.target.dataset.field,v=e.target.value;
    if (!f) return;
    if ((f==='from' && to && v && v>to) || (f==='to' && from && v && v<from)) {
      const err=host.querySelector('[role=alert]');err.textContent='开始日期不能晚于结束日期';err.hidden=false;e.target.value=f==='from'?from:to;return;
    }
    if (f==='project') pid=v;if (f==='person') person=v;if (f==='kind') kind=v;if (f==='from') from=v;if (f==='to') to=v;if (f==='manager') manager=v;
    keyword=host.querySelector('[data-hour-search]').value.trim();
    current=1;paint();
  };
  host.onclick=e=>{
    const btn=e.target.closest('button');if (!btn || btn.disabled) return;
    if(btn.hasAttribute('data-hour-manager')){manager=btn.dataset.hourManager;updateSearch();return;}
    if(btn.hasAttribute('data-clear-hour-search')){host.querySelector('[data-hour-search]').value='';updateSearch();return;}
    if(btn.dataset.deleteKind==='workhours'){const r=data.rows.find(r=>r.id===btn.dataset.deleteId);if(r)confirmDeletion(ctx,'workhours',r);return;}
    if (btn.dataset.note) openWorkhourForm(ctx,{data,record:data.rows.find(r=>r.id===btn.dataset.note),trigger:btn,afterSave:refresh});
    else if (btn.dataset.hour==='prev' || btn.dataset.hour==='next') {current+=btn.dataset.hour==='prev'?-1:1;paint();}
  };
  paint();
  if (query.get('entry')==='new' && data.projects.some(p=>(!pid || p.id===pid) && !p.closed)) {
    const updated=new URLSearchParams(query);updated.delete('entry');
    const requested=updated.get('date');
    updated.delete('date');
    history.replaceState(history.state,'','#/workhours?'+updated);
    openWorkhourForm(ctx,{data,projectId:pid,date:requested,memberId:person,afterSave:refresh});
  }
}
