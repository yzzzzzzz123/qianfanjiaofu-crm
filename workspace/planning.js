import {workspaceFetch} from './auth.js';
import {appUrl} from './app-url.js';
import {ganttScale,isLaunchStage,registeredLaunchDate,resolveStageDates,stageTimelineOrder} from './stage-dates.js';
import {bindGanttCursor} from './gantt-controls.js';
import {bindPeoplePickers,peoplePicker} from './people-picker.js';
import {field,openForm} from './records.js';

const assets=new Map();
let editor;
function activeEditor() {
  if (editor && !editor.host.isConnected) editor=null;
  return editor;
}
export function hasPlanningDraft() {
  const current=activeEditor();
  return Boolean(current && (current.editing() || current.saving()));
}
export function confirmPlanningLeave() {
  const current=activeEditor();
  if (!current || document.getElementById('frame')?.hidden) return true;
  if (current.saving()) {current.message('正在保存，请等待返回结果');return false;}
  return !current.dirty() || window.confirm('有未保存的草稿或所选文件。确定放弃修改？选择取消可继续编辑。');
}
export function releasePlanningGuard() {editor=null;}
window.addEventListener('beforeunload',event=>{
  const current=activeEditor();
  // A forced identity reset hides the workspace before reloading it.
  if (!document.getElementById('frame')?.hidden && current && (current.saving() || current.dirty())) {
    event.preventDefault();event.returnValue=true;
  }
});
function asset(file) {
  if (!assets.has(file)) assets.set(file,new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=appUrl('workspace/'+file);
    script.onload=resolve;script.onerror=()=>{assets.delete(file);script.remove();reject(new Error('Excel 组件未加载，请重试'))};
    document.head.append(script);
  }));
  return assets.get(file);
}
async function excel(isPlan) {
  await asset('xlsx.mini.min.js');await asset('plan-excel.js');
  if (isPlan) return window.PlanExcel;
  await asset('workload-excel.js');return window.WorkloadExcel;
}
const stages=[['name','阶段名称'],['planStart','计划开始','date'],['planDate','计划完成','date'],['ownerIds','负责人','member'],
  ['status','阶段状态','status'],['actualDate','实际完成','date'],['deliverable','交付物','textarea']];
const launchDateField=['launchDate','上线日期','date'];
function showStageDateFields(container,name) {
  const launch=isLaunchStage(name);
  for (const wrapper of container.querySelectorAll('[data-stage-date]')) {
    wrapper.hidden=(wrapper.dataset.stageDate==='launch')!==launch;
    wrapper.querySelector('input').disabled=wrapper.hidden;
  }
}
const workload=[['module','模块'],['name','工作项'],['description','工作内容与交付物','textarea'],['days','预计人天','number'],
  ['role','投入角色','role'],['note','备注与范围边界','textarea']];
const projects=[['name','项目名称'],['client','客户名称'],['startDate','总体开始','date'],['planEnd','总体完成','date'],['note','项目说明','textarea']];
function download(blob,name) {
  const a=document.createElement('a'),url=URL.createObjectURL(blob);
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function downloadPlanTemplate() {
  const library=await excel(true);
  download(new Blob([library.write({project:{},stages:[]},{template:true})]),'项目计划模板.xlsx');
}
async function previewOriginal(file,blob) {
  const d=document.createElement('dialog'),title=document.createElement('h3'),close=document.createElement('button');
  d.className='plan-original';title.textContent=file.name;close.textContent='关闭';
  close.onclick=()=>d.close();
  const src=URL.createObjectURL(blob);
  try {
    d.append(title);
    if (['image/png','image/jpeg'].includes(file.mime)) {
      const img=new Image();img.src=src;img.alt=file.name;d.append(img);
    } else if (file.mime==='application/pdf') {
      const a=document.createElement('a');a.href=src;a.target='_blank';a.rel='noopener noreferrer';a.textContent='在新窗口查看 PDF';d.append(a);
    } else {
      await excel(true);
      const wb=window.PlanExcel.readWorkbook(await blob.arrayBuffer());
      for (const name of wb.SheetNames) {
        const heading=document.createElement('h4');heading.textContent=name;d.append(heading);
        const grid=document.createElement('div'),table=document.createElement('table');grid.className='plan-scroll';grid.append(table);d.append(grid);
        for (const row of window.XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,raw:false}).slice(0,201)) {
          const tr=table.insertRow();for(const cell of row) tr.insertCell().textContent=cell??'';
        }
      }
    }
    d.append(close);document.body.append(d);d.showModal();
    d.addEventListener('close',()=>{URL.revokeObjectURL(src);d.remove();},{once:true});
  } catch(e){URL.revokeObjectURL(src);d.remove();throw e;}
}
function asFile(file) {
  if (!file || file.size>5*1024*1024) throw new Error('每份附件须在 5 MiB 以内');
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('无法读取所选文件'));
    reader.onload=()=>resolve({name:file.name,base64:reader.result.split(',')[1]});reader.readAsDataURL(file);});
}
async function api(ctx,url,method='GET',body) {
  const resp=await workspaceFetch(ctx.session,url,{method,cache:'no-store',signal:AbortSignal.timeout(45000),
    ...(body && {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  if (!resp.ok) {const err=await resp.json().catch(()=>({}));throw Object.assign(new Error(err.error?.message || err.message || err.error || '请求未完成'),{status:resp.status});}
  return resp;
}
const segmentType={range:'计划区间',milestone:'计划节点',actual:'实际完成',launch:'上线日期'};
const yearHint={explicit:'',row:'年份取自同阶段',project:'年份取自同项目'};
function dateSpan(segment) {
  return segment.start===segment.end?segment.start:segment.start+' 至 '+segment.end;
}
function evidenceLabel(segment) {
  return [segment.source==='registered'?'已登记':'阶段原文',yearHint[segment.yearSource]].filter(Boolean).join(' · ');
}
function gantt(esc,rows,project) {
  const {items,start,end}=resolveStageDates(rows);
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  const knownDates=[start,end,project.startDate,project.planEnd,project.actualEnd].filter(Boolean);
  const {at,ticks,start:axisStart,end:axisEnd}=ganttScale([today,...knownDates]);
  const pos=date=>at(date)+'%';
  const grid=ticks.map(t=>'<i class="plan-grid-line" style="left:'+t.at+'%"></i>').join('')+
    '<i class="plan-today-line" data-gantt-cursor-line style="left:'+pos(today)+'" title="今天 '+esc(today)+'"></i>';
  const projectDates=[project.startDate?'总体开始 '+project.startDate:'',project.planEnd?'总体完成 '+project.planEnd:'项目总体完成日期未登记'].filter(Boolean).join(' · ');
  const outside=(date)=>!!(project.startDate && date<project.startDate || project.planEnd && date>project.planEnd);
  const conflict=start && (outside(start) || outside(end));
  function mark(date,kind,note) {
    return '<button type="button" class="plan-node" data-mark="'+kind+'" data-note="'+esc(note)+'" aria-label="'+esc(note)+'" title="'+esc(note)+'" style="left:'+pos(date)+'"></button>';
  }
  function bar(first,last) {
    return '<i class="plan-bar" aria-hidden="true" style="left:'+pos(first)+';width:'+(at(last)-at(first))+'%"></i>';
  }
  function projectRow() {
    const complete=project.startDate && project.planEnd;
    const left=complete?project.startDate:start || project.startDate || project.planEnd || project.actualEnd;
    const right=complete?project.planEnd:end || left;
    if (!left) return '';
    const label=complete?'项目周期':start?'已知阶段覆盖':'已登记项目日期';
    const dates=dateSpan({start:left,end:right}),note=label+'　'+dates;
    const actual=project.actualEnd && complete?mark(project.actualEnd,'actual','项目实际完成　'+project.actualEnd):'';
    return '<div class="plan-segment plan-project-row"><b>'+label+'</b><span class="plan-track">'+grid+bar(left,right)+
      (left===right?mark(left,'plan',note):'')+actual+'</span><span class="plan-dates">'+esc(dates)+'</span></div>';
  }
  function segmentRow(segment,stage,actual,heading='',evidence='') {
    const type=segment.kind==='milestone' && segment.source==='registered' && stage.planStart && !stage.planDate?'计划开始':segmentType[segment.kind];
    const label=segment.label===stage.name?type:segment.label+' · '+type;
    const note=stage.name+' · '+label+'　'+dateSpan(segment)+' · '+evidenceLabel(segment)+
      (actual?'；实际完成 '+actual.end+' · '+evidenceLabel(actual):'');
    const kind=actual?'combined':segment.kind==='actual'?'actual':'plan';
    return '<div class="plan-segment" data-kind="'+segment.kind+'"><div>'+heading+'<span class="plan-segment-name">'+esc(label)+'</span></div>'+
      '<span class="plan-track">'+grid+(segment.start!==segment.end?bar(segment.start,segment.end):'')+mark(segment.end,kind,note)+'</span>'+
      '<div class="plan-dates">'+esc(dateSpan(segment))+'<small>'+esc(evidenceLabel(segment))+(actual?' · 同日实际完成':'')+'</small>'+evidence+'</div></div>';
  }
  const axis='<div class="plan-segment plan-axis"><b>阶段</b><span class="plan-track" data-gantt-cursor-axis>'+
    ticks.map(t=>'<small style="left:'+t.at+'%">'+esc(t.text)+'</small>').join('')+'</span><b>日期</b></div>';
  return '<section class="plan-chart" data-gantt-axis-start="'+axisStart+'" data-gantt-axis-end="'+axisEnd+'"><h3>阶段甘特图</h3><div data-gantt-cursor-controls></div><p class="plan-chart-range">'+
    esc((start?'已知阶段日期范围 '+start+(start===end?'':' 至 '+end)+'　':'')+projectDates)+'</p>'+
    (conflict?'<p class="plan-range-note">阶段日期超出已登记的项目周期，请核对两处日期依据。</p>':'')+
    (!items.length?'<p class="plan-empty">暂无阶段计划</p>':'')+
    '<div class="plan-timeline-scroll"><div class="plan-timeline"'+(knownDates.length?' style="min-width:'+Math.max(540,255+ticks.length*48)+'px"':'')+'>'+
    (knownDates.length?axis+projectRow():'')+
    stageTimelineOrder(items).map(i=>{
      const item=items[i];
      const stage=rows[i],status=item.status || '待核实';
      const overdue=['未开始','进行中','延期'].includes(status) && stage.planDate && stage.planDate<today;
      const paired=new Map(),used=new Set();
      for(const event of item.segments.filter(s=>s.kind==='actual' && s.start===s.end)) {
        const matches=item.segments.filter(s=>s.kind!=='actual' && s.end===event.end && !paired.has(s));
        if (matches.length===1) {paired.set(matches[0],event);used.add(event);}
      }
      const title='<h4>'+esc(item.name)+'<small>'+esc(status)+(overdue?' · 已逾期':'')+'</small></h4>';
      const segments=item.segments.filter(s=>!used.has(s)).sort((a,b)=>Number(a.kind==='actual')-Number(b.kind==='actual') || a.start.localeCompare(b.start));
      const evidence=item.sourceText || item.issues.length && segments.length?'<details class="plan-stage-details"><summary>日期依据</summary>'+
        (item.sourceText?'<p>阶段原文　'+esc(item.sourceText)+'</p>':'')+
        (item.issues.length && segments.length?'<p>'+esc(item.issues.join('；'))+'</p>':'')+'</details>':'';
      return '<section class="plan-chart-stage" data-status="'+esc(status)+'">'+
        segments.map((segment,index)=>segmentRow(segment,stage,paired.get(segment),index===0?title:'',index===0?evidence:'')).join('')+
        (!segments.length?'<div class="plan-stage-pending">'+title+'<div><p class="plan-unknown">'+esc(item.issues.join('；') || '阶段日期待确认')+'</p>'+evidence+'</div></div>':'')+'</section>';
    }).join('')+'</div></div>'+
    (knownDates.length?'<p class="plan-legend"><span data-key="plan">计划节点</span><span data-key="actual">实际完成</span><span data-key="combined">计划与实际同日</span><span data-key="reference">参考线</span></p>'+
      '<p class="plan-node-note" role="status" aria-live="polite">选择节点可查看日期和来源。</p>':'')+'</section>';
}
export async function mountPlanning(ctx,project,section,host,{readOnly=false,data=null}={}) {
  const isPlan=section==='plan', key=isPlan?'stages':'items', fields=isPlan?stages:workload;
  const url='api/workspace/projects/'+encodeURIComponent(project.id)+'/'+section, esc=v=>ctx.escapeHtml(String(v??''));
  const members=ctx.data.directory || ctx.data.members, closed=readOnly || !!(project.closed || project.closeType || project.closedAt);
  let saved,draft,proposed,previewLabel='',attachment,importedFile,editing=false,reason='',busy=false;
  let saving=false,readingFile=false,needReview=false,latest=null;
  const msg=text=>{const el=host.querySelector('[role=status]');if(el) el.textContent=text;};
  const button=(action,label)=>'<button class="rec-btn" type="button" data-plan-action="'+action+'">'+label+'</button>';
  function owner(id){return members.find(m=>m.id===id)?.name || id || '';}
  const ownerIds=stage=>stage?.ownerIds ?? (stage?.ownerId?[stage.ownerId]:[]);
  const ownerNames=stage=>ownerIds(stage).map(owner).join('、');
  function dirty() {
    if (readingFile || needReview || attachment || proposed || reason.trim()) return true;
    if (!editing) return false;
    return draft.removedIds.length>0 || JSON.stringify(draft[key])!==JSON.stringify(saved[key]) ||
      isPlan && projects.some(([k])=>(draft.project[k]??'')!==(saved.project[k]??''));
  }
  if (!closed) editor={host,dirty,editing:()=>editing,saving:()=>saving,message:msg};
  function setSaving(value) {
    saving=value;host.setAttribute('aria-busy',String(value));
    for (const el of host.querySelectorAll('input,select,textarea,button')) el.disabled=value;
  }
  function adopt(value) {
    if (!Array.isArray(value?.[key]) || value.project?.id!==project.id || value.revision==null) throw new Error('服务返回结果不完整');
    saved=value;editing=false;draft=null;reason='';attachment=null;importedFile=null;proposed=null;needReview=false;latest=null;
  }
  function fileData(state){
    return isPlan?{project:{...state.project,estDays:state.project.estimatedDays,desc:state.project.note},
      stages:state.stages.map(s=>{
        const row={...s,ownerName:ownerNames(s)};
        if (isLaunchStage(row.name)) return {...row,launchDate:row.launchDate ?? registeredLaunchDate(row),planStart:'',planDate:'',actualDate:''};
        delete row.launchDate;
        return row;
      })}:{items:state.items};
  }
  function control(spec,obj,row,disabled=false) {
    const [k,label,type]=spec, value=obj[k]??'', attrs=' name="'+k+'" data-field="'+k+'" data-row="'+row+'" aria-label="'+label+'"'+(disabled?' disabled':'');
    if(type==='member') {
      const selected=ownerIds(obj),people=members.filter(m=>m.active!==false || selected.includes(m.id))
        .map(m=>({...m,role:m.active===false?'原关联':m.role}));
      for(const id of selected) if(!people.some(person=>person.id===id)) people.push({id,name:id,role:'原关联'});
      const picker=peoplePicker(esc,{name:'ownerIds',label:'阶段负责人',people,selected,wide:row==='dialog'});
      return row==='dialog'?picker:'<div data-stage-owners="'+row+'">'+picker+'</div>';
    }
    const opts=type==='status'?[...new Set([...(value?[value]:[]),'未开始','进行中','已完成','延期'])].map(x=>[x,x]):type==='role'?['PM','开发','实施','其他'].map(x=>[x,x]):null;
    if (opts) return '<select'+attrs+'>'+opts.map(([v,l])=>'<option value="'+esc(v)+'"'+(v===value?' selected':'')+'>'+esc(l)+'</option>').join('')+'</select>';
    if (type==='textarea') return '<textarea rows="2"'+attrs+'>'+esc(value)+'</textarea>';
    return '<input type="'+(type||'text')+'"'+(type==='number'?' step="0.0001" min="0"':'')+attrs+' value="'+esc(value)+'">';
  }
  function stageDateControl(spec,values,index) {
    const [key,label]=spec;
    const isLaunch=key==='launchDate', hidden=isLaunch!==isLaunchStage(values.name);
    const attrs=' data-stage-date="'+(isLaunch?'launch':'period')+'"'+(hidden?' hidden':'');
    const input=control(spec,values,index,hidden);
    return index==='dialog'?field(label,input,false,isLaunch).replace('<label','<label'+attrs):
      '<div'+attrs+'>'+(isLaunch?'<label>'+label+input+'</label>':input)+'</div>';
  }
  // Show original evidence even while the user is editing the registered dates.
  function sourceEvidence(rows) {
    const known=resolveStageDates(rows).items;
    return known.map((item,i)=>{
      const row=rows[i],raw=item.segments.filter(s=>s.source==='raw');
      const plan=raw.filter(s=>s.kind!=='actual');
      const range=plan.length===1 && plan[0].kind==='range' && !row.planStart && !row.planDate?plan[0]:null;
      return {item,raw,range};
    });
  }
  function sourceHelp(evidence,index) {
    if (!evidence?.item.sourceText) return '';
    const {item,raw,range}=evidence;
    return '<tr><td colspan="'+(fields.length+1)+'"><details class="plan-source-help"><summary>查看阶段原文与日期</summary>'+
      '<p>'+esc(item.sourceText)+'</p>'+raw.map(s=>'<p>'+esc(segmentType[s.kind]+'　'+dateSpan(s)+' · '+evidenceLabel(s))+'</p>').join('')+
      (item.issues.length?'<p>'+esc(item.issues.join('；'))+'</p>':'')+
      (range?'<button type="button" data-use-source="'+index+'">带入空白日期</button>':'')+'</details></td></tr>';
  }
  function table(rows,edit=false,stageActions=false) {
    if (!rows.length) return '<p class="plan-empty">暂无'+(isPlan?'阶段':'工作项')+'</p>';
    const evidence=isPlan && edit?sourceEvidence(rows):null;
    const resolved=isPlan && !edit?resolveStageDates(rows).items:null;
    function cell(field,row,index) {
      if (isPlan && field[2]==='date') {
        const key=field[0];
        if (edit) {
          const launch={...row,launchDate:row.launchDate ?? registeredLaunchDate(row)};
          return stageDateControl(field,row,index)+(key==='planDate'?stageDateControl(launchDateField,launch,index):'');
        }
        if (isLaunchStage(row.name)) {
          if (key!=='planDate') return '';
          const segment=resolved[index].segments[0];
          return esc(segment?.end || '—')+(segment?.source==='raw'?' <small class="plan-source-tag">原文</small>':'');
        }
      }
      if(edit) return control(field,row,index);
      const value=field[2]==='member'?ownerNames(row):row[field[0]];
      if(!value && resolved && field[2]==='date') {
        const key=field[0], candidates=resolved[index].segments.filter(s=>(s.kind==='actual')===(key==='actualDate'));
        const derived=candidates.length===1?candidates[0]:null;
        if(derived?.source==='raw' && (key!=='planStart' || derived.kind==='range')) {
          return esc(key==='planStart'?derived.start:derived.end)+' <small class="plan-source-tag" title="'+esc(evidenceLabel(derived))+'">原文</small>';
        }
      }
      return esc(value==='' || value==null?'—':value);
    }
    const order=stageActions?stageTimelineOrder(resolved):rows.map((_,index)=>index);
    const launchOnly=isPlan && !edit && rows.every(row=>isLaunchStage(row.name));
    const mixedDates=isPlan && (edit || rows.some(row=>isLaunchStage(row.name)));
    const visibleFields=launchOnly?fields.filter(f=>f[2]!=='date' || f[0]==='planDate'):fields;
    return '<div class="plan-scroll"><table><thead><tr>'+visibleFields.map(f=>'<th>'+
      (mixedDates && f[0]==='planDate'?(launchOnly?'上线日期':'计划完成 / 上线日期'):f[1])+'</th>').join('')+
      (edit || stageActions?'<th>操作</th>':'')+'</tr></thead><tbody>'+order.map(i=>'<tr>'+visibleFields.map(f=>'<td>'+cell(f,rows[i],i)+'</td>').join('')+
        (edit?'<td>'+(!isPlan || !rows[i].id || ctx.session?.user?.role==='owner'?'<button type="button" data-remove="'+i+'">移除</button>':'')+'</td>':
          stageActions?'<td><button type="button" data-edit-stage="'+i+'" aria-label="编辑阶段 '+esc(rows[i].name)+'">编辑</button></td>':'')+'</tr>'+
        (evidence?sourceHelp(evidence[i],i):'')).join('')+'</tbody></table></div>';
  }
  function openStage(row) {
    const source=row && isLaunchStage(row.name)?resolveStageDates(saved.stages).items.find(item=>item.id===row.id)?.segments[0]:null;
    const values={status:'未开始',...row,launchDate:source?.end ?? registeredLaunchDate(row)};
    const stageFields=stages.map(spec=>{
      const [key,label,type]=spec;
      if(type==='date') return stageDateControl(spec,values,'dialog')+(key==='planDate'?stageDateControl(launchDateField,values,'dialog'):'');
      const input=control(spec,values,'dialog');
      if(type==='member') return input;
      return field(label,key==='name'?input.replace('<input','<input required'):input,key==='name',['name','deliverable'].includes(key));
    }).join('');
    const form=openForm(ctx,{title:row?'编辑阶段':'添加阶段 / 里程碑',fields:stageFields,submit:async values=>{
      const patch=row?{id:row.id,...values}:values;
      return (await api(ctx,url,'PUT',{version:ctx.data.version,revision:saved.revision,stages:[patch]})).json();
    }});
    form?.elements.name.addEventListener('input',event=>showStageDateFields(form,event.target.value));
  }
  function draw(){
    const state=editing?draft:saved;
    const excelMenu='<details class="plan-more"><summary>更多操作</summary><div>'+
      (editing?button('import','导入 Excel'):'')+button('export',editing?'导出草稿':'导出已存'+(isPlan?'计划':'清单'))+
      button('template','下载模板')+'</div></details>';
    const controls=editing?button('save','保存')+button('add','新增'+(isPlan?'阶段':'工作项'))+button('cancel','取消编辑')+excelMenu:
      (!closed?button('edit',isPlan?'编辑阶段计划':'维护工作量清单'):'')+excelMenu;
    const toolbar='<div class="plan-toolbar">'+controls+'</div>';
    host.innerHTML=(isPlan?'<header class="plan-component-head"><h3>项目计划与阶段</h3>'+toolbar+'</header>':toolbar)+'<p class="plan-feedback" role="status"></p>'+
      (needReview?'<section class="plan-preview"><h3>核对保存结果</h3>'+button('latest','查看最新已保存内容')+button('backup-draft','下载完整草稿')+
       (latest?'<h4>'+esc(latest.project.name)+' · 服务器当前版本</h4><p>'+esc(latest.project.startDate)+' 至 '+esc(latest.project.planEnd)+'　'+esc(latest.project.note || '')+'</p>'+
         table(latest[key])+(isPlan?'':'<p>清单人天 '+esc(latest.total??'待补全')+'　项目预计 '+esc(latest.project.estimatedDays??'未填')+'　原件 '+
         esc(latest.files.map(f=>f.name).join('、')||'无')+'</p><p>'+esc(latest.history[0]?.reason || '')+'</p>')+
         button('use-latest','载入此版本并结束核对'):'')+'</section>':'')+
      (isPlan && editing?'<div class="plan-meta">'+projects.map(f=>'<label>'+f[1]+control(f,state.project,'project')+'</label>').join('')+'</div>':'')+
      (proposed?'<section class="plan-preview"><h3>导入预览</h3><p>'+esc(previewLabel)+'</p>'+
        (isPlan?'<p>'+esc(proposed.project.name)+' · '+esc(proposed.project.startDate)+' 至 '+esc(proposed.project.planEnd)+'</p>':'')+
        table(proposed[key])+(!isPlan?'<label><input type="checkbox" data-keep-file> 同时保留这份 Excel 原件</label>':'')+
        button('apply','应用到草稿')+button('discard-preview','放弃此次导入')+'</section>':'')+
      (isPlan && !editing?gantt(esc,state.stages,state.project):'')+
      (!isPlan?'<p class="plan-metrics">清单人天 <b>'+esc(saved.total??'待补全')+'</b>　已填写合计 '+esc(saved.knownTotal)+'　项目当前预计 <b>'+esc(saved.project.estimatedDays??'未填')+'</b></p>':'')+
      (isPlan && !editing?'<header class="plan-stage-table-head"><h3>阶段与里程碑明细</h3>'+
        (!closed?button('add-stage','添加阶段 / 里程碑'):'')+'</header>':'')+table(state[key],editing,isPlan && !editing && !closed)+
      (!isPlan?'<section class="plan-files"><h3>原始材料</h3>'+saved.files.map(f=>'<span>'+esc(f.name)+'</span>'+
        (/\.(xlsx|pdf|png|jpe?g)$/i.test(f.name)?'<button type="button" data-preview-file="'+esc(f.id)+'">查看</button>':'')+
        '<button type="button" data-file="'+esc(f.id)+'">下载</button>').join('')+
        (!saved.files.length?'<p class="plan-empty">暂未上传</p>':'')+
        (editing?'<label>增补原件 <input type="file" data-attachment accept=".xlsx,.xls,.pdf,.doc,.docx,.png,.jpg,.jpeg"></label><span>'+esc(attachment?.name||'')+'</span>':'')+'</section>'+
        (editing?'<label class="plan-reason">修改原因<input data-reason value="'+esc(reason)+'"></label>':
          (!closed && saved.total!==null?'<div class="plan-reason"><label>预计人天调整原因<input data-reason value="'+esc(reason)+'"></label>'+button('reconcile','核对并调整预计人天')+'</div>':''))+
        (saved.baseline?'<details><summary>首次留存清单 · '+esc(saved.baseline.by)+'</summary><p>'+esc(saved.baseline.at)+'　首次预计 '+esc(saved.baseline.estimate??'未填')+' 人天</p>'+table(saved.baseline.items)+'</details>':'')+
        saved.history.map(h=>'<details><summary>'+esc(h.at.slice(0,10))+' · '+esc(h.by)+' · '+(h.kind==='reconcile'?'核定人天':'清单留存')+'</summary><p>'+esc(h.reason||'首次保存')+
          (h.kind==='reconcile'?'　'+esc(h.from??'未填')+' → '+esc(h.to)+' 人天':'')+'</p>'+table(h.items)+'<p>'+esc(h.files?.map(f=>f.name).join('、'))+'</p></details>').join(''):'')+
      '<input hidden type="file" data-excel accept=".xlsx">';
    if(isPlan)bindGanttCursor(host.querySelector('.plan-chart'));
    bindPeoplePickers(host);
  }
  function merge(input,reuse) {
    const byId=new Map(draft.stages.filter(r=>r.id).map(r=>[r.id,{...r}]));
    const next=draft.stages.map(r=>r.id?byId.get(r.id):{...r}),seen=new Set();
    for (const src of input.stages) {
      const id=reuse?'':src.id || '',original=byId.get(id);
      const ids=original && ownerNames(original)===src.ownerName?ownerIds(original):
        [...new Set((src.ownerName || '').split(/[、,，;；]/).map(name=>name.trim()).filter(Boolean))].map(name=>{
          const matches=members.filter(m=>(m.active!==false || ownerIds(original).includes(m.id)) && m.name===name);
          if (matches.length!==1) throw new Error('负责人「'+name+'」'+(matches.length?'存在重名':'未登记或已停用')+'，请核对 Excel');
          return matches[0].id;
        });
      if (id && (!original || seen.has(id))) throw new Error('阶段编号重复或与当前项目不符');
      if (!id && next.some(r=>r.name===src.name)) throw new Error('发现同名新增阶段，请核对阶段编号');
      const item={...src,id,ownerIds:ids,ownerId:ids[0] || null,status:src.status||'未开始'};
      if (isLaunchStage(item.name)) item.launchDate=src.launchDate ?? registeredLaunchDate(src);
      if (original) {Object.assign(original,item);seen.add(id);} else next.push(item);
    }
    if (next.length>100) throw new Error('现有阶段与导入行合计超过 100 项');
    return {project:reuse?draft.project:{...draft.project,...input.project,note:input.project.desc??''},stages:next};
  }
  host.addEventListener('input',e=>{
    const input=e.target;
    if (saving) return;
    if (input.hasAttribute('data-reason')) reason=input.value;
    const picker=input.type==='checkbox' && input.closest('[data-stage-owners]');
    if(editing && picker) {
      const stage=draft.stages[Number(picker.dataset.stageOwners)];
      stage.ownerIds=[...picker.querySelectorAll('input:checked')].map(option=>option.value);
      stage.ownerId=stage.ownerIds[0] || null;
    }
    if (editing && input.dataset.field) {
      const row=input.dataset.row==='project'?draft.project:draft[key][Number(input.dataset.row)];
      row[input.dataset.field]=input.type==='number'?(input.value===''?null:Number(input.value)):input.value;
      if (isPlan && input.dataset.field==='name' && input.dataset.row!=='project') {
        const stageRow=input.closest('tr');
        showStageDateFields(stageRow,row.name);
        if (isLaunchStage(row.name)) stageRow.querySelector('[name=launchDate]').value=row.launchDate ?? registeredLaunchDate(row);
      }
    }
  });
  host.addEventListener('change',async e=>{
    const file=e.target.files?.[0];if (!file || saving || readingFile) return;
    readingFile=true;
    try {
      if (e.target.hasAttribute('data-attachment')) {attachment=await asFile(file);draw();return;}
      if (!e.target.hasAttribute('data-excel')) return;
      if (!/\.xlsx$/i.test(file.name) || file.size>5*1024*1024) throw new Error('请选择不超过 5 MiB 的 .xlsx 文件');
      const lib=await excel(isPlan), input=await lib.read(await file.arrayBuffer());
      if (!host.isConnected) return;
      let reuse=false;
      if (isPlan && input.stages.some(s=>s.id && !draft.stages.some(r=>r.id===s.id))) {
        if (draft.stages.length || !window.confirm('此文件含其他项目的阶段编号。要复制到此空计划并生成独立阶段编号吗？')) throw new Error('请核对项目与阶段编号');
        reuse=true;
      }
      proposed=isPlan?merge(input,reuse):{items:input.items};importedFile=file;
      previewLabel=isPlan?'导入 '+input.stages.length+' 行，合并后 '+proposed.stages.length+' 个阶段':'用 '+input.items.length+' 项替换当前草稿';
      if (isPlan && input.project.estDays!=null && input.project.estDays!==saved.project.estimatedDays) {
        previewLabel+='。文件预计 '+input.project.estDays+' 人天，项目当前预计 '+(saved.project.estimatedDays??'未填')+'。可在售前工作量中核对并调整预计人天。';
      }
      draw();
    } catch(error){msg(error.message);}finally{readingFile=false;e.target.value='';}
  });
  host.addEventListener('click',async e=>{
    const btn=e.target.closest('button');if(!btn || busy || readingFile) return;
    busy=true;
    try {
      if (btn.classList.contains('plan-node')) {
        host.querySelector('.plan-node-note').textContent=btn.dataset.note;
        return;
      }
      const menu=btn.closest('.plan-more');
      if (menu) {menu.open=false;menu.querySelector('summary').focus();}
      if(btn.dataset.editStage!==undefined && !closed && !editing) {
        openStage(saved.stages[Number(btn.dataset.editStage)]);
        return;
      }
      if (btn.hasAttribute('data-use-source') && isPlan && editing) {
        const i=Number(btn.dataset.useSource),row=draft.stages[i];
        const range=sourceEvidence(draft.stages)[i]?.range;
        if (!range) {msg('阶段计划已有日期，请在对应日期栏核对修改');return;}
        row.planStart=range.start;row.planDate=range.end;
        draw();host.querySelector('[data-row="'+i+'"][data-field="planStart"]')?.focus();
        msg('已将阶段原文的计划起止带入草稿，核对后请保存');return;
      }
      if (btn.dataset.file || btn.dataset.previewFile) {
        const file=saved.files.find(f=>f.id===(btn.dataset.file||btn.dataset.previewFile)),resp=await api(ctx,url+'/files/'+file.id);
        if (btn.dataset.previewFile) await previewOriginal(file,await resp.blob());else download(await resp.blob(),file.name);
        return;
      }
      if (btn.dataset.remove!==undefined){
        const i=Number(btn.dataset.remove),r=draft[key][i];
        if (isPlan && r.id) {
          if (!window.confirm('将「'+r.name+'」从项目计划移除？保存后生效。')) return;
          draft.removedIds.push(r.id);
        }
        draft[key].splice(i,1);draw();return;
      }
      switch (btn.dataset.planAction) {
        case 'edit': draft={...structuredClone(saved),removedIds:[]};editing=true;reason='';draw();break;
        case 'cancel': if (!confirmPlanningLeave()) break;adopt(saved);draw();break;
        case 'add-stage':openStage();break;
        case 'add':
          if (draft[key].length>=(isPlan?100:200)) {draw();throw new Error('已到达条目上限');}
          draft[key].push(isPlan?{name:'',status:'未开始'}:{name:'',role:'其他',days:null});
          draw();host.querySelector('[data-field="name"][data-row="'+(draft[key].length-1)+'"]')?.focus();break;
        case 'import':host.querySelector('[data-excel]').click();break;
        case 'template':
        case 'export': {
          const lib=await excel(isPlan),template=btn.dataset.planAction==='template';
          download(new Blob([lib.write(fileData(editing?draft:saved),{template})]),
            (template?'模板':project.name)+'_'+(isPlan?'项目计划':'工作量清单')+'.xlsx');break;
        }
        case 'apply':
          if (!isPlan && host.querySelector('[data-keep-file]')?.checked) attachment=await asFile(importedFile);
          Object.assign(draft,proposed);proposed=null;draw();break;
        case 'discard-preview':proposed=null;draw();break;
        case 'latest':
          latest=await (await api(ctx,url)).json();
          if (!Array.isArray(latest?.[key]) || latest.project?.id!==project.id) throw new Error('最新版本无法识别，请重试');
          draw();msg('已读取服务器最新版本，当前草稿仍保留');break;
        case 'use-latest':
          if (confirmPlanningLeave()) {adopt(latest);draw();await ctx.reload();}
          break;
        case 'backup-draft':
          download(new Blob([JSON.stringify({projectId:project.id,section,revision:saved.revision,draft:draft || null,
            proposed:proposed || null,reason,attachment:attachment || null},null,2)],{type:'application/json'}),project.name+'_草稿.json');break;
        case 'save': {
          if (proposed) throw new Error('请先应用或放弃导入预览');
          if (needReview && (!latest || latest.revision!==saved.revision)) throw new Error('请先核对最新版本，再载入已存内容或下载草稿');
          const body=isPlan?{stages:draft.stages,removedIds:draft.removedIds,project:Object.fromEntries(projects.map(([k])=>[k,draft.project[k]??'']))}:
            {items:draft.items,file:attachment,reason};
          setSaving(true);msg('正在保存…');
          const result=await api(ctx,url,'PUT',{...body,version:ctx.data.version,revision:saved.revision});
          adopt(await result.json());draw();ctx.toast('已保存');break;
        }
        case 'reconcile':{
          if (needReview && (!latest || latest.revision!==saved.revision)) throw new Error('请先核对最新版本的核定记录');
          if (!reason.trim()) throw new Error('请先填写预计人天调整原因');
          if (!window.confirm('将当前项目预计人天由 '+(saved.project.estimatedDays??'未填')+' 调整为 '+saved.total+'？')) break;
          setSaving(true);msg('正在核定…');
          const response=await api(ctx,url+'/reconcile','POST',{version:ctx.data.version,revision:saved.revision,projectRevision:saved.project.revision,reason});
          adopt(await response.json());draw();ctx.toast('已核定预计人天');break;
        }
      }
    } catch(error){
      if (saving && (!error.status || error.status===409 || error.status>=500)) {
        needReview=true;latest=null;draw();msg('保存结果待核对。草稿已保留，请先读取最新已保存内容。'+(error.status?' '+error.message:''));
      } else msg(error.message);
    } finally {
      if (saving) {
        setSaving(false);
        if (!editing && !needReview && !reason) await ctx.reload().catch(()=>msg('已保存，可稍后刷新工作台汇总'));
      }
      busy=false;
    }
  });
  try {saved=data || await (await api(ctx,url)).json();if(host.isConnected) draw();}
  catch(error){if(host.isConnected) host.textContent=error.message;}
}
