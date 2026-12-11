import {isProjectOnlyPerson,publicMemberName,workspaceFetch} from './auth.js';
import {openWorkhourForm,workhourButton} from './workhours.js';
import './daily-workload.js';
import './workload-charts.js';

const n=value=>Number(value.toFixed(4)).toLocaleString('zh-CN',{maximumFractionDigits:4});
const offset=(date,days)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
const sumHours=rows=>rows.reduce((sum,row)=>sum+row.hours,0);
export function renderWeeklyChart(week) {
  return '<div class="hours-chart-surface">'+globalThis.WorkloadCharts.renderWeekly({...week,rows:week.rows.filter(row=>!isProjectOnlyPerson(row.name))},{requestedRange:true})+'</div>';
}
export function initializeWorkloadTooltips() {
  globalThis.WorkloadCharts.installTooltips(document);
}
export function renderHourAnalysis(host,ctx,initial) {
  const esc=ctx.escapeHtml,tzToday=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  let params=new URLSearchParams();
  for (const k of ['date','project','from','to','manager','scope','weekFrom','weekTo']) if (initial.get(k)) params.set(k,initial.get(k));
  for (const id of initial.getAll('scopeProject')) params.append('scopeProject',id);
  if(ctx.route.page==='overview' && !params.has('from') && !params.has('to')) {
    const end=params.get('date') || tzToday;
    if(Number.isFinite(Date.parse(end))) {params.set('from',offset(end,-13));params.set('to',end);}
  }
  let version=0,result,acceptedParams,focusedManager=initial.get('detailManager') || '',detailScope=initial.get('detailScope') || '';
  host.classList.add('daily-analysis');
  initializeWorkloadTooltips();
  const dateInput=(label,key,value)=>'<label>'+label+'<input type="date" data-param="'+key+'" value="'+esc(value)+'" required></label>';
  function paint() {
    const r=result,week=r.weekly;
    const regions=['.wc-manager-scroll','.daily-compare-scroll','.wc-week-table'];
    const scroll=regions.map(selector=>{
      const node=host.querySelector(selector);
      return (node?.closest('.wc-table-scroll') || node)?.scrollLeft || 0;
    });
    const focused=document.activeElement;
    const focusKey=host.contains(focused)?Object.keys(focused.dataset || {})[0]:null;
    const methodOpen=host.querySelector('.daily-method')?.open;
    globalThis.WorkloadCharts.hideTooltip();
    const managerSwitch=ctx.session.user.role==='owner'?'<div class="hours-switch" role="group" aria-label="分析项目经理"><span>项目经理</span>'+[{id:'all',name:'全部'},...r.managers].map(m=>'<button type="button" data-pick-manager="'+esc(m.id)+'" aria-pressed="'+(r.managerId===m.id)+'">'+esc(m.name)+'</button>').join('')+'</div>':'';
    const uniqueRows=scope=>[...new Map(r.daily.flatMap(m=>m[scope]).map(rec=>[rec.id,rec])).values()];
    const personal=uniqueRows('personal'),team=uniqueRows('team');
    const detailMode=['team','personal'].includes(detailScope)?detailScope:r.scope;
    const manager=r.daily.find(m=>m.id===focusedManager) || r.daily.find(m=>m[detailMode].length) || r.daily[0];
    const selectedRows=manager?.[detailMode] || [];
    const totalHours=sumHours(selectedRows);
    const timeControls='<div class="hours-date-controls"><label for="daily-work-date">工作日期</label><button type="button" class="rec-btn rec-small" data-jump="-1" aria-label="前一天">‹</button><input type="date" id="daily-work-date" data-param="date" value="'+esc(r.date)+'"><button type="button" class="rec-btn rec-small" data-jump="1" aria-label="后一天">›</button><button type="button" class="rec-btn rec-small" data-today>今天</button></div>';
    const period=(days)=>'<button type="button" data-days="'+days+'" aria-pressed="'+(r.to===tzToday&&r.from===offset(tzToday,1-days))+'">近 '+days+' 天</button>';
    const metrics=(label,value,unit,note,tone='')=>'<div class="rec-metric '+tone+'"><span>'+label+'</span><strong>'+
      value+(unit?' <span>'+unit+'</span>':'')+'</strong><small>'+note+'</small></div>';
    const groupBy= (rows,key,create)=>{
      const groups=new Map();
      for(const record of rows) {
        const id=key(record);
        if(!groups.has(id)) groups.set(id,{...create(record),entries:[],hours:0});
        const group=groups.get(id);group.entries.push(record);group.hours+=record.hours;
      }
      return [...groups.values()].sort((a,b)=>b.hours-a.hours || a.name.localeCompare(b.name,'zh-CN'));
    };
    const groupProjects=rows=>groupBy(rows,record=>record.projectId,record=>({id:record.projectId,name:record.projectName}));
    const hoursAndDays=rows=>{
      if(!rows.length) return '<span class="daily-no-hours">未填报</span>';
      const hours=sumHours(rows);
      return '<div class="daily-hours-value"><strong>'+n(hours)+'</strong><span>小时 / '+n(hours/8)+' 人天</span></div>';
    };
    const allocation=projects=>projects.length?'<ul class="daily-project-allocation">'+projects.map(p=>
      '<li><span>'+esc(p.name)+'</span><b>'+n(p.hours)+' 小时</b></li>').join('')+'</ul>':'';
    const comparisonRows=r.daily.map(m=>{
      const mine=groupProjects(m.personal),managed=groupProjects(m.team),selected=manager?.id===m.id;
      return '<tr data-manager-row="'+esc(m.id)+'"'+(selected?' class="daily-manager-selected"':'')+'><th scope="row">'+
        '<button type="button" class="rec-link hour-as-link" aria-controls="daily-work-detail" aria-pressed="'+selected+'" data-manager="'+esc(m.id)+'">'+esc(m.name)+'</button>'+
        '<small>'+(mine.length?'本人当天参与 '+mine.length+' 个项目':'本人尚未填报')+'</small></th>'+
        '<td>'+hoursAndDays(m.personal)+allocation(mine)+'</td><td>'+hoursAndDays(m.team)+allocation(managed)+'</td>'+
        '<td class="daily-team-participation">'+(managed.length?new Set(m.team.map(rec=>rec.memberId)).size+' 人 · '+managed.length+' 个项目':'<span class="daily-no-hours">—</span>')+'</td>'+
        '<td><span class="daily-report-status'+(mine.length?' has-report':'')+'">'+(mine.length?'已有记录':'未填报')+'</span></td></tr>';
    }).join('');
    const back=new URLSearchParams(ctx.route.query);
    for(const [key,value] of Object.entries({date:r.date,scope:r.scope,manager:r.managerId,from:r.from,to:r.to,
      weekFrom:week.requestedFrom,weekTo:week.requestedTo})) back.set(key,value);
    if(manager) back.set('detailManager',manager.id);
    back.set('detailScope',detailMode);
    const projects=groupProjects(selectedRows);
    const workType=row=>row.workType?.trim() || '其他';
    const types=groupBy(selectedRows,workType,row=>({name:workType(row)}));
    const openEntry=trigger=>openWorkhourForm(ctx,{projectId:trigger.dataset.entryProject || params.get('project') || ctx.route.query.get('project') || '',
      date:r.date,memberId:detailMode==='personal' && (focusedManager || r.managerId!=='all')?manager?.id || '':'',trigger,
      afterSave:async()=>{await ctx.reload({draw:false});if(host.isConnected)await load();}});
    const top=ctx.root.querySelector('[data-analysis-hour]');
    if(top){top.disabled=!ctx.data.projects.length;top.onclick=()=>openEntry(top);}
    const detailHtml=projects.map(p=>{
      const projectUrl='#/projects/'+encodeURIComponent(p.id)+'?'+new URLSearchParams({tab:'delivery',from:ctx.route.page,back:back.toString()});
      return '<article class="hours-day-project"><header><h3><a class="rec-link" href="'+esc(projectUrl)+'">'+esc(p.name)+'</a></h3><div class="daily-project-meta"><small><b>'+n(p.hours)+' 小时</b> / '+n(p.hours/8)+' 人天</small>'+workhourButton(ctx,'data-entry-project="'+esc(p.id)+'"','填写该项目工时',false)+'</div></header><ul>'+
        p.entries.map(row=>'<li><div class="daily-entry-meta"><strong>'+esc(publicMemberName(row.memberName) || '历史成员')+'</strong><span class="daily-work-kind">'+esc(workType(row))+'</span><b>'+n(row.hours)+' 小时</b></div><p>'+esc(row.content || '未填写工作内容')+'</p><small>录入：'+esc(publicMemberName(row.recorderName) || '历史未记录')+'</small></li>').join('')+'</ul></article>';
    }).join('');
    const dayTotal=(rows)=>rows.length?n(sumHours(rows)):'未填报';
    const periodInput='<div class="daily-heat-period"><label for="daily-heat-from">热力图日期</label>'+
      '<input id="daily-heat-from" type="date" data-param="from" aria-label="热力图开始日期" value="'+esc(r.from)+'">'+
      '<span>至</span><input type="date" aria-label="热力图结束日期" data-param="to" value="'+esc(r.to)+'"></div>';
    host.innerHTML='<p class="hour-error" role="alert" hidden></p><div class="hours-toolbar"><div class="hours-filters"><div class="hours-filter-line">'+timeControls+managerSwitch+(ctx.session.user.role==='pm'?'<a class="rec-link" href="#/weekly?week='+esc(r.date)+'">查看当周周报</a>':'')+'</div></div></div>'+
      '<div class="rec-metrics hours-stats">'+metrics('经理本人合计工时',dayTotal(personal),personal.length?'小时':'',personal.length?n(sumHours(personal)/8)+' 人天 · '+personal.length+' 条工时记录':'所选日期暂无记录','daily-metric-personal')+
      metrics('负责项目的团队工时',dayTotal(team),team.length?'小时':'',team.length?n(sumHours(team)/8)+' 人天 · 包含经理与开发':'所选日期暂无团队记录','daily-metric-team')+
      metrics('有本人记录的经理',r.daily.filter(m=>m.personal.length).length+' / '+r.daily.length,'人','按实际投入人员统计')+
      metrics('当天团队参与',new Set(team.map(rec=>rec.memberId)).size,'人',new Set(team.map(rec=>rec.projectId)).size+' 个项目 · '+team.length+' 条工时记录')+'</div>'+
      '<section class="rec-panel hours-detail daily-heat-panel"><header><h2>项目经理工作量热力图</h2><div class="hours-switch" role="group" aria-label="热力图投入范围"><button type="button" data-heat-mode="personal" aria-pressed="'+(r.scope==='personal')+'">经理本人</button><button type="button" data-heat-mode="team" aria-pressed="'+(r.scope==='team')+'">负责项目的团队</button></div></header><div class="hours-chart-controls">'+
      periodInput+'<div class="hours-switch" role="group" aria-label="工作量日期范围">'+period(7)+period(14)+period(30)+period(60)+'</div></div>'+
      '<div class="hours-chart-surface">'+globalThis.WorkloadCharts.renderManager(r.chart,{selectedDate:r.date,selectedManagerId:manager?.id})+
      '<p class="wc-note">工作日参考：周一至周五</p></div></section>'+
      '<details class="daily-method"'+(methodOpen?' open':'')+'><summary>统计口径</summary><p>本人按实际投入人员统计，团队按经理当前负责的项目汇总交付工时。1 人天 = 8 小时。同一项目由多位经理负责时，团队合计按工时记录去重。</p></details>'+
      '<section class="rec-panel hours-detail daily-compare"><header><h2>项目经理每日投入</h2><time datetime="'+esc(r.date)+'">'+esc(r.date)+'</time></header>'+
      (comparisonRows?'<div class="hours-scroll daily-compare-scroll" role="region" aria-label="项目经理每日投入，可横向滚动" tabindex="0"><table><colgroup><col class="daily-manager-col"><col class="daily-effort-col"><col class="daily-effort-col"><col class="daily-people-col"><col class="daily-status-col"></colgroup>'+
      '<thead><tr><th scope="col">项目经理</th><th scope="col">本人工时 / 人天</th><th scope="col">团队工时 / 人天</th><th scope="col">团队参与</th><th scope="col">本人填报</th></tr></thead><tbody>'+comparisonRows+'</tbody></table></div>':'<p class="rec-empty">当前视角暂无项目经理</p>')+'</section>'+
      '<section class="rec-panel hours-detail" id="daily-work-detail" tabindex="-1" data-daily-detail><header><h2>'+(manager?esc(manager.name)+' · ':'')+'当天工作内容</h2><time datetime="'+esc(r.date)+'">'+esc(r.date)+'</time></header><div class="hours-day-summary"><div class="daily-detail-totals"><strong>'+(selectedRows.length?n(totalHours)+' 小时':'未填报')+'</strong>'+
      (selectedRows.length?'<span>'+n(totalHours/8)+' 人天 · '+new Set(selectedRows.map(row=>row.memberId)).size+' 人 · '+projects.length+' 个项目</span>':'')+'</div>'+
      '<div class="hours-switch" role="group" aria-label="当天工作内容范围"><button type="button" aria-pressed="'+(detailMode==='personal')+'" data-detail-scope="personal">本人工作</button><button type="button" aria-pressed="'+(detailMode==='team')+'" data-detail-scope="team">负责项目团队工作</button></div></div>'+
      (types.length?'<ul class="daily-type-totals" aria-label="按工作类型汇总">'+types.map(type=>'<li><span>'+esc(type.name)+'</span><b>'+n(type.hours)+' 小时</b></li>').join('')+'</ul>':'')+
      (selectedRows.length?detailHtml:'<div class="hours-day-empty"><p>所选日期暂无'+(detailMode==='team'?'当前负责项目的团队':'本人投入')+'记录。</p>'+workhourButton(ctx,'data-entry-project=""'+(!ctx.data.projects.length?' disabled':''),'按项目填报工时')+'</div>')+'</section>'+
      '<section class="rec-panel hours-detail"><header><h2>每周人力负载</h2><small>人天 · 自然周</small></header><div class="hours-chart-controls">'+
      dateInput('周负载开始','weekFrom',week.requestedFrom)+dateInput('周负载结束','weekTo',week.requestedTo)+'</div>'+renderWeeklyChart(week)+'</section>';
    for(const button of host.querySelectorAll('[data-entry-project]'))button.onclick=()=>openEntry(button);
    regions.forEach((selector,index)=>{
      const node=host.querySelector(selector);
      const region=node?.closest('.wc-table-scroll') || node;
      if(region) region.scrollLeft=scroll[index];
    });
    if(focusKey && focusKey!=='heatDate') {
      const target=[...host.querySelectorAll('button,input')].find(node=>node.dataset[focusKey]===focused.dataset[focusKey]);
      target?.focus({preventScroll:true});
    }
  }
  async function load(focusDetail=false) {
    const seq=++version;
    host.setAttribute('aria-busy','true');
    if (!result) host.textContent='正在读取投入数据…';
    try {
      const resp=await workspaceFetch(ctx.session,'api/workspace/workhours/analysis?'+params,{cache:'no-store',credentials:'same-origin'});
      if (resp.status===401) {location.reload();return;}
      const model=await resp.json();
      if (!resp.ok) throw new Error(model.error || '读取投入数据失败');
      if (host.isConnected && seq===version) {
        const visible=rows=>rows.filter(row=>!isProjectOnlyPerson(row.name));
        result={...model,managers:visible(model.managers),daily:visible(model.daily),chart:{...model.chart,rows:visible(model.chart.rows)}};
        acceptedParams=new URLSearchParams(params);
        paint();if(focusDetail) host.querySelector('[data-daily-detail]').focus();
      }
    } catch(err) {
      if (!host.isConnected || seq!==version) return;
      if (!result) host.innerHTML='<p class="hour-error" role="alert"></p><button class="rec-btn" data-retry>重试</button>';
      else {params=new URLSearchParams(acceptedParams);paint();}
      const alert=host.querySelector('[role=alert]');alert.textContent=err.message;alert.hidden=false;
    } finally {if (seq===version) host.removeAttribute('aria-busy');}
  }
  host.onchange=e=>{
    const key=e.target.dataset.param;
    if (key && e.target.value) {params.set(key,e.target.value);load();}
  };
  host.onclick=e=>{
    const b=e.target.closest('button') || e.target.closest('[data-manager-row]')?.querySelector('[data-manager]');if(!b) return;
    if (b.hasAttribute('data-retry')) {load();return;}
    if (!result) return;
    if (b.hasAttribute('data-pick-manager')){focusedManager='';params.set('manager',b.dataset.pickManager);load();return;}
    if (b.dataset.heatMode){detailScope=b.dataset.heatMode;params.set('scope',b.dataset.heatMode);load();return;}
    if (b.dataset.detailScope) {detailScope=b.dataset.detailScope;paint();return;}
    if (b.hasAttribute('data-today')) params.set('date',tzToday);
    else if (b.dataset.jump) {params.set('date',offset(params.get('date') || result.date,Number(b.dataset.jump)));}
    else if (b.dataset.days) {params.set('from',offset(tzToday,1-Number(b.dataset.days)));params.set('to',tzToday);}
    else if (b.dataset.heatDate) {
      focusedManager=b.dataset.heatManager;detailScope=b.dataset.heatScope;
      params.set('from',result.from);params.set('to',result.to);params.set('date',b.dataset.heatDate);
    }
    else if (b.dataset.manager) {focusedManager=b.dataset.manager;paint();host.querySelector('[data-daily-detail]').focus();return;}
    else return;
    load(Boolean(b.dataset.heatDate));
  };
  load();
}
