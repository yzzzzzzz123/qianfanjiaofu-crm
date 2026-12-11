import {renderViewLinks} from './board-workspace.js';
import {ganttScale,resolveStageDates} from './stage-dates.js';
import {bindGanttCursor} from './gantt-controls.js';
import {isProjectOnlyPerson} from './auth.js';

const labels={progress:'进度',cost:'人天',risk:'风险',customer:'客户',business:'商务'};
const dayMs=86400000;
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
const fm=n=>n==null?'待核实':n.toLocaleString('zh-CN',{maximumFractionDigits:2});
const owners=p=>(p.owner||'').split(/[、，,；;]/).map(s=>s.trim()).filter(Boolean);
const diff=(a,b)=>(Date.parse(b)-Date.parse(a))/dayMs;
const included=(v,lo,hi)=>v && (!lo || v>=lo) && (!hi || v<=hi);
const stageInProgress=s=>['未开始','进行中','延期'].includes(s);
export function activeManagerNames(data){
  const staff=data.directory || data.members || [];
  return [...new Set(staff.filter(m=>m.active!==false && /经理|^pm$/i.test(m.role)).map(m=>m.name))];
}
export function managerSwitch(ctx,current,groupButtons=false) {
  if(ctx.session.user.role!=='owner')return '';
  const e=ctx.escapeHtml;
  const people=activeManagerNames(ctx.data);
  return '<div class="manager-switch" role="group" aria-label="项目经理"><span>项目经理</span>'+
    '<input type="hidden" name="owner" value="'+e(current || '')+'">'+(groupButtons?'<div class="manager-options">':'')+['',...people].map(person=>
      '<button type="button" data-filter-owner="'+e(person)+'" aria-pressed="'+(person===(current || ''))+'">'+e(person||'全部')+'</button>').join('')+(groupButtons?'</div>':'')+'</div>';
}
export function bindFilterActions(form) {
  for(const b of form.querySelectorAll('[data-filter-owner]'))b.onclick=()=>{
    form.elements.owner.value=b.dataset.filterOwner;form.requestSubmit();
  };
  const search=form.querySelector('input[type=search]');
  if(!search)return;
  let timer;
  const submit=()=>{
    if(!search.isConnected || document.activeElement!==search)return;
    const pos=search.selectionStart;
    form.requestSubmit();
    requestAnimationFrame(()=>{
      const next=document.querySelector('form input[type=search][name=q]');
      if(next && next.value===search.value && document.activeElement===document.body){
        next.focus({preventScroll:true});next.setSelectionRange(pos,pos);
      }
    });
  };
  search.oninput=event=>{clearTimeout(timer);if(!event.isComposing)timer=setTimeout(submit,350);};
  search.oncompositionend=()=>{clearTimeout(timer);timer=setTimeout(submit,350);};
}
export function projectSchedules(data) {
  const byProject=new Map();
  for(const stage of data.milestones || []) {
    if(!byProject.has(stage.projectId))byProject.set(stage.projectId,[]);
    byProject.get(stage.projectId).push(stage);
  }
  return new Map(data.projects.map(p=>{
    const stages=byProject.get(p.id) || [], resolved=resolveStageDates(stages);
    const end=p.actualEnd || p.planEnd;
    const registered=Boolean(p.startDate && end && p.startDate<=end);
    const reversed=Boolean(p.startDate && end && p.startDate>end);
    const dates=[resolved.start,resolved.end,...(reversed?[]:[p.startDate,end])].filter(Boolean).sort();
    const start=registered?p.startDate:dates[0] || '';
    const stop=registered?end:dates.at(-1) || '';
    const source=registered?'项目登记周期':resolved.start?(p.startDate || end?'已知项目及阶段日期':'已知阶段覆盖'):'已登记日期';
    const rangeNote=reversed?'项目登记起止日期顺序待核对':
      registered && resolved.start && (resolved.start<p.startDate || resolved.end>end)?'阶段日期超出登记周期':'';
    return [p.id,{...resolved,stages,start,stop,source,registered,rangeNote}];
  }));
}
export function selectDashboard(data,query) {
  const get=k=>query.get(k)||'';
  const candidates=data.projects.filter(p=>!get('owner') || owners(p).includes(get('owner')));
  const selected=candidates.some(p=>p.id===get('project'))?get('project'):'';
  const from=get('from'),to=get('to'),keyword=get('q').trim().toLocaleLowerCase();
  const schedules=get('section')==='delivery'?projectSchedules(data):null;
  const projects=candidates.filter(p=>{
    const schedule=schedules?.get(p.id);
    const start=schedule?.start || p.startDate,end=schedule?.stop || p.planEnd;
    if (from || to) {
      const matches=(a,b)=>(a || b) && !(a && b && a>b) && !(from && b && b<from) && !(to && a && a>to);
      const stageMatches=schedule?.items.some(item=>item.segments.some(s=>matches(s.start,s.end)));
      if(!matches(start,end) && !stageMatches)return false;
    }
    return (!selected || selected===p.id) && (!keyword || (p.name+' '+p.client).toLocaleLowerCase().includes(keyword));
  });
  const ids=new Set(projects.map(p=>p.id));
  const scoped={...data,projects};
  for (const key of ['payments','milestones','comms','risks','customerIssues','activities','ops']) {
    scoped[key]=(data[key]||[]).filter(r=>ids.has(r.projectId) || key==='ops' && !r.projectId && !keyword && !selected && !from && !to && (!get('owner') || owners(r).includes(get('owner'))));
  }
  return {data:scoped,candidates,selected,schedules};
}
export function projectHealth(p,data,date=today()) {
  const group=k=>(data[k]||[]).filter(r=>r.projectId===p.id);
  const weights=data.settings.weights;
  const stages=group('milestones'),risks=group('risks'),issues=group('customerIssues'),comms=group('comms'),payments=group('payments');
  const complete=p.actualEnd || ['已结项','运维中'].includes(p.stage);
  const unknownStages=stages.filter(s=>s.status!=='已完成' && !stageInProgress(s.status)).length;
  const late=stages.filter(s=>s.dueOn && s.dueOn<date && stageInProgress(s.status));
  const daysLate=p.planEnd&&!complete?Math.max(0,diff(p.planEnd,date)):0;
  const over=p.actualDays!=null && p.estimatedDays!=null && p.actualDays>p.estimatedDays;
  const high=risks.filter(r=>r.status==='开放' && /^高/.test(r.level||'')).length;
  const medium=risks.filter(r=>r.status==='开放' && /^中/.test(r.level||'')).length;
  const recentComms=comms.filter(r=>included(r.date,new Date(Date.parse(date)-30*dayMs).toISOString().slice(0,10),date));
  const recent=recentComms.filter(r=>['积极','中性','消极','正面','负面'].includes(r.mood));
  const pendingMoods=recentComms.length-recent.length;
  const negative=recent.filter(r=>['消极','负面'].includes(r.mood)).length;
  const missing=issues.filter(r=>!r.materialComplete).length;
  const overdue=payments.filter(r=>r.overdue>0);
  const unsigned=p.contractStatus==='未补签';
  const pct=stages.length && !unknownStages?stages.filter(s=>s.status==='已完成').length/stages.length:null;
  const consumed=p.estimatedDays>0 && p.actualDays!=null?p.actualDays/p.estimatedDays:null;
  let costScore=null;
  if(over) costScore=consumed==null?0:Math.max(0,60-Math.round((consumed-1)*100));
  else if(consumed!=null && pct!=null) costScore=Math.max(0,100-Math.round(Math.max(0,consumed-pct)*100));
  const dims={
    progress:[!unknownStages && (stages.length || daysLate || complete)?100-(stages.length?Math.round(late.length/stages.length*40):0)-(daysLate?Math.min(30,10+Math.floor(daysLate/7)*5):0):null,
      [late.length && late.length+' 个节点延期',unknownStages && unknownStages+' 个节点状态待核实',daysLate && '整体延期 '+daysLate+' 天'].filter(Boolean).join('，') || (complete?'交付已结束':'暂无已登记延期')],
    cost:[costScore,
      '实际 '+fm(p.actualDays)+' / 预计 '+fm(p.estimatedDays)+' 人天'],
    risk:[risks.length?100-Math.min(60,high*30)-Math.min(36,medium*12):null,risks.length?'开放高风险 '+high+' 项、中风险 '+medium+' 项':'暂无风险记录'],
    customer:[issues.length||recent.length?Math.max(0,100-Math.min(50,negative*25)-(issues.length?20:0)-(missing?15:0)):null,
      ['客户问题 '+issues.length+' 项','材料待补 '+missing+' 项',recent.length?'近 30 天消极沟通 '+negative+' 次':'近 30 天暂无已判断的情绪',
        pendingMoods && pendingMoods+' 条沟通情绪待判断'].filter(Boolean).join('，')],
    business:[unsigned || overdue.length || payments.length && payments.every(r=>r.balance!=null && (r.balance<=0 || r.dueDate))?
      Math.max(0,100-(unsigned?40:0)-Math.min(30,overdue.length*15)):null,
      [unsigned && '合同未补签',overdue.length && '逾期 '+fm(p.overdue)+' 元',p.paymentNeedsReview && '分期资料待核实'].filter(Boolean).join('，') || '暂无已知逾期']
  };
  const gaps=[!stages.length && '阶段计划',unknownStages && '阶段状态',p.estimatedDays==null && '预计人天',p.actualDays==null && '实际人天',p.paymentNeedsReview && '回款资料'].filter(Boolean);
  const active=Object.keys(dims).filter(k=>dims[k][0]!=null && weights[k]>0);
  const score=active.length && !gaps.length?Math.round(active.reduce((s,k)=>s+dims[k][0]*weights[k],0)/active.reduce((s,k)=>s+weights[k],0)):null;
  const alerts=[daysLate && '项目延期 '+daysLate+' 天',late.length && late.length+' 个阶段延期',over && '超出预计 '+fm(p.actualDays-p.estimatedDays)+' 人天',
    high && high+' 个开放高风险',unsigned && '合同未补签',overdue.length && '到期未回 '+fm(p.overdue)+' 元',missing && '客户确认材料待补'].filter(Boolean);
  const priority=!!(daysLate||high||overdue.length||unsigned);
  let level=score==null?'待完善':score>=80?'健康':score>=60?'关注':'风险';
  if (priority && ['健康','待完善'].includes(level)) level='关注';
  return {dims,score,level,gaps,alerts,priority,daysLate};
}
export function healthDetails(ctx,p) {
  const h=projectHealth(p,ctx.data),e=ctx.escapeHtml;
  return '<details class="health-detail"><summary>项目健康度　'+h.level+'　'+(h.score??'—')+'</summary>'+
    (h.gaps.length?'<p>待完善　'+e(h.gaps.join('、'))+'</p>':'')+
    Object.entries(h.dims).map(([k,[score,reason]])=>'<p><b>'+labels[k]+'</b>　'+(score==null?'暂未计分':score+' 分')+' · 权重 '+ctx.data.settings.weights[k]+'%　'+e(reason)+'</p>').join('')+'</details>';
}
const names={all:'整体态势',delivery:'交付与进度',finance:'经营与回款',service:'风险·客户·运维',daily:'每日分析'};
const shiftDay=(date,n)=>new Date(Date.parse(date)+n*dayMs).toISOString().slice(0,10);

function gridTable(title,headers,rows,action='') {
  return '<section class="ov-panel dash-table"><header class="dash-section-head"><h2>'+title+'</h2>'+action+'</header>'+(rows.length?
    '<div class="ov-table-scroll"><table class="ov-table"><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':
    '<p class="ov-empty">当前范围暂无记录</p>')+'</section>';
}
function effortRows(projects,detail) {
  const scale=Math.max(1,...projects.flatMap(p=>[p.actualDays||0,p.estimatedDays||0]));
  return projects.map(p=>{
    const actual=p.actualDays,estimate=p.estimatedDays;
    const over=actual!=null && estimate!=null && actual>estimate;
    const bar=actual==null?'':'<i class="'+(over?'over':'')+'" style="width:'+actual/scale*100+'%"></i>';
    const marker=estimate==null?'':'<b style="left:'+estimate/scale*100+'%"></b>';
    return '<div class="effort-row">'+detail(p)+'<div class="effort-track">'+bar+marker+'</div><span>'+
      (actual==null?'待填报':fm(actual))+' / '+(estimate==null?'待评估':fm(estimate))+'</span></div>';
  }).join('') || '<p class="ov-empty">当前范围暂无项目</p>';
}
function effortPanel(title,projects,detail) {
  return '<section class="ov-panel dash-table"><h2>'+title+'</h2><p class="ov-panel-meta">实际 / 预计（人天）</p>'+
    effortRows(projects,detail)+'</section>';
}
function knownTotal(rows,key,unknown) {
  const known=rows.filter(p=>Number.isFinite(p[key]));
  return known.length?fm(known.reduce((s,p)=>s+p[key],0)):unknown;
}
function overviewPanel(ctx,data,ranked,detail,link) {
  const e=ctx.escapeHtml;
  const serviceIds=new Set(data.ops.filter(s=>s.expiresOn && diff(today(),s.expiresOn)<=30).map(s=>s.projectId));
  const issueIds=new Set(data.customerIssues.map(r=>r.projectId));
  const groups=[
    ['progress','进度',({h})=>h.daysLate>0 || h.alerts.some(a=>a.includes('阶段延期'))],
    ['business','商务',({p})=>p.contractStatus==='未补签' || p.overdue>0 || (p.contract>0 && p.collected===0)],
    ['service','运维',({p})=>serviceIds.has(p.id)],['customer','客户',({p})=>issueIds.has(p.id)]
  ];
  const problem=ranked.filter(r=>r.h.alerts.length || groups.some(([, ,test])=>test(r)));
  const problemSet=new Set(problem.map(r=>r.p.id));
  groups.push(['normal','暂无已登记问题',r=>!problemSet.has(r.p.id)]);
  const chosen=ctx.route.query.get('problem');
  const legacy={delay:'progress',overdue:'business',issue:'all'};
  const selected=groups.find(([k])=>k===(legacy[chosen]||chosen));
  const items=selected?ranked.filter(selected[2]):chosen==='priority'?ranked.filter(r=>r.h.priority):
    chosen==='incomplete'?ranked.filter(r=>r.h.gaps.length):chosen==='effort'?ranked.filter(r=>r.p.actualDays!=null&&r.p.estimatedDays!=null&&r.p.actualDays>r.p.estimatedDays):problem;
  const recorded=data.projects.filter(p=>p.actualDays!=null).length,estimated=data.projects.filter(p=>p.estimatedDays!=null).length;
  const metrics=[
    ['待处理项目',problem.length,'个','其中 '+problem.filter(r=>r.h.priority).length+' 个有高优先级事项'],
    ['已录实际投入',knownTotal(data.projects,'actualDays','待填报'),recorded?'人天':'',recorded+' / '+data.projects.length+' 个项目已有工时'],
    ['已评估投入',knownTotal(data.projects,'estimatedDays','待评估'),estimated?'人天':'',(data.projects.length-estimated)+' 个项目评估待补'],
    ['当前项目',data.projects.length,'个','关闭留档项目不参与统计']
  ];
  const cards='<div class="dash-summary">'+metrics.map(([name,value,unit,note],i)=>'<div><span>'+name+'</span><i class="board-kpi-icon" aria-hidden="true">'+ctx.icon(['alert','clock','stages','briefcase'][i],16)+'</i><strong>'+value+(unit?'<small>'+unit+'</small>':'')+'</strong><span>'+note+'</span></div>').join('')+'</div>';
  const categories='<div class="dash-issues">'+groups.map(([k,label,test])=>'<a href="'+link('all',{problem:k})+'" '+(selected?.[0]===k?'aria-current="true"':'')+'>'+label+' <strong>'+ranked.filter(test).length+'</strong></a>').join('')+'</div>';
  const rows=(chosen?items:items.slice(0,5)).map(({p,h})=>{
    const labels=[[/阶段延期/,'里程碑延期'],[/项目延期/,'项目超期'],[/到期未回/,'应收逾期'],[/超出预计/,'超出预计人天'],[/开放高风险/,'高风险'],[/合同未补签/,'未补签'],[/客户确认/,'缺确认材料']];
    const issues=labels.flatMap(([rule,label],index)=>h.alerts.filter(note=>rule.test(note)).map(note=>({label,note,urgent:index<3 || index===4})));
    if (serviceIds.has(p.id)) issues.push({label:'运维到期',note:'运维到期或临期'});
    if (issueIds.has(p.id) && !h.alerts.includes('客户确认材料待补')) issues.push({label:'客户问题',note:'已登记客户问题'});
    if (p.contract>0 && p.collected===0) issues.push({label:'零回款',note:'合同尚未回款'});
    return '<li>'+detail(p,'<span class="dash-problem-main"><strong>'+e(p.name)+'</strong><small>'+e([p.client,p.owner].filter(Boolean).join(' · '))+'</small>'+
      '<span class="dash-problem-tags">'+issues.slice(0,3).map(issue=>'<span class="'+(issue.urgent?'urgent':'attention')+'">'+issue.label+'</span>').join('')+'</span>'+
      '<span class="dash-problem-note">'+e(issues[0]?.note || (h.gaps.length?'资料待完善':'暂无已登记问题'))+'</span></span>'+
      '<span class="dash-problem-count">'+issues.length+'<small>项</small></span>')+'</li>';
  }).join('');
  const effort=data.projects.map(p=>({p,over:p.actualDays!=null && p.estimatedDays!=null?Math.max(0,p.actualDays-p.estimatedDays):0}))
    .sort((a,b)=>b.over-a.over).slice(0,5).map(({p,over})=>{
      const actual=p.actualDays,estimate=p.estimatedDays,max=Math.max(1,actual ?? 0,estimate ?? 0);
      const bar=(kind,days,offset=0)=>'<i class="'+kind+'" style="left:'+offset/max*100+'%;width:'+days/max*100+'%"></i>';
      return '<div class="dash-effort-row">'+detail(p,'<span class="dash-effort-values"><strong>'+e(p.name)+'</strong><span>'+
        '<b class="'+(over?'overrun':'')+'">'+(actual==null?'待填报':fm(actual))+'</b> / '+(estimate==null?'待评估':fm(estimate))+
        (over?'<small class="overrun">超出 '+fm(over)+' 人天</small>':'')+'</span></span>'+
        (actual==null && estimate==null?'':'<span class="dash-effort-bar" aria-hidden="true">'+(estimate==null?'':bar('planned',estimate))+
          (actual==null?'':bar('actual',over?estimate:actual))+(over?bar('overrun',over,estimate):'')+'</span>'))+'</div>';
    }).join('');
  return cards+'<div class="dash-pair dash-overall"><section class="ov-panel dash-table"><header class="dash-section-head"><h2>优先处理</h2>'+
    '<a class="rec-btn" href="'+link('all',{problem:chosen?'':'all'})+'">'+(chosen?'收起清单':'查看全部 '+problem.length+' 个')+'</a></header>'+categories+'<ul class="dash-problem-list">'+
    (rows || '<li class="ov-empty">当前筛选范围暂无此类项目</li>')+'</ul></section>'+
    '<section class="ov-panel dash-table"><header class="dash-section-head"><h2>实际与预计投入</h2><small>项目累计 · 人天</small></header>'+
    '<div class="dash-effort-legend"><span class="actual">实际</span><span class="planned">预计</span><span class="overrun">超出预计</span></div>'+
    (effort || '<p class="ov-empty">暂无项目投入数据</p>')+'<p class="dash-effort-note">依据已录工时与当前评估。未填报表示暂无实际投入记录。</p></section></div>';
}
function stageNodes(schedule) {
  const nodes=[];
  schedule.items.forEach((item,index)=>{
    const stage=schedule.stages[index];
    for(const segment of item.segments) {
      const actual=segment.kind==='actual';
      const startOnly=segment.kind==='milestone' && segment.source==='registered' && stage.planStart && !stage.dueOn && !stage.planDate;
      nodes.push({date:segment.end,actual,label:segment.label,stageId:item.id,status:item.status,startOnly});
    }
  });
  return nodes;
}
function ganttMarks(project,schedule,at,first,last,escape) {
  const days=new Map();
  for(const [index,item] of schedule.items.entries()) {
    const stage=schedule.stages[index];
    for(const plan of item.segments) {
      if(plan.kind==='actual' || plan.end<first || plan.end>last)continue;
      const actual=item.segments.find(s=>s.kind==='actual' && s.label===plan.label)?.end;
      const start=plan.kind==='range'?plan.start:'';
      const startOnly=plan.source==='registered' && stage?.planStart && !stage.planDate && !stage.dueOn;
      const title=startOnly?'计划开始节点':'计划完成节点';
      const dates=plan.kind==='launch'?['上线日期：'+plan.end]:[title,'计划开始：'+(start || (startOnly?plan.start:'尚未登记')),
        '计划完成：'+(startOnly?'尚未登记':plan.end),'实际完成：'+(actual || '尚未登记')];
      const info=[project.name+' · '+plan.label,...dates,'状态：'+(item.status || '待核实')].join('\n');
      if(!days.has(plan.end))days.set(plan.end,[]);
      days.get(plan.end).push({label:plan.label,status:item.status,info});
    }
  }
  return [...days].map(([date,items])=>{
    const tone=items.some(item=>item.status==='延期')?' is-late':items.every(item=>item.status==='已完成')?' is-done':'';
    const label=[project.name,date,...items.map(item=>item.label)].join(' · ');
    return `<button class="gantt-mark${tone}" type="button" data-date="${escape(date)}" style="left:${at(date)}%" aria-label="${escape(label)}" data-chart-tooltip="${escape(items.map(item=>item.info).join('\n\n'))}"></button>`;
  }).join('');
}
function ganttChart(ctx,data,detail,schedules) {
  const e=ctx.escapeHtml,q=ctx.route.query,todayDate=today();
  const eligible=data.projects.filter(p=>schedules.get(p.id).start);
  const undated=data.projects.filter(p=>!schedules.get(p.id).start);
  const expanded=q.get('gantt')==='all',projects=expanded?eligible:eligible.slice(0,20);
  const query=new URLSearchParams(q);
  if(expanded)query.delete('gantt');else query.set('gantt','all');
  const undatedList=undated.length?'<details class="gantt-undated"><summary>待补日期的项目（'+undated.length+'）</summary><ul>'+
    undated.map(p=>{
      const {items,rangeNote}=schedules.get(p.id);
      const issues=[...new Set(items.flatMap(item=>item.issues))];
      if(rangeNote)issues.push(rangeNote);
      return '<li data-gantt-undated="'+e(p.id)+'">'+detail(p)+'<span>'+e(issues.join('；') || '尚未登记项目或阶段日期')+'</span></li>';
    }).join('')+'</ul></details>':'';
  const summary='<h2>项目甘特图</h2><div class="gantt-summary"><span>展示 '+projects.length+' / '+eligible.length+
    ' 个可绘项目 · 当前共 '+data.projects.length+' 个项目 · 悬停或点击圆点查看里程碑</span>'+
    (eligible.length>20?'<a href="#/overview?'+e(query.toString())+'" aria-expanded="'+expanded+'">'+(expanded?'收起至 20 个项目':'展开全部项目')+'</a>':'')+'</div>';
  if(!projects.length)return '<section class="ov-panel dash-table">'+summary+'<p class="ov-empty">当前范围暂无可定位到日期的项目。</p>'+undatedList+'</section>';
  const dates=[todayDate];
  for(const p of projects) {
    const schedule=schedules.get(p.id);
    dates.push(schedule.start,schedule.stop);
    if(schedule.end)dates.push(schedule.end);
    for(const item of schedule.items)for(const seg of item.segments)dates.push(seg.start,seg.end);
    if(p.planEnd)dates.push(p.planEnd);
    if(p.actualEnd)dates.push(p.actualEnd);
  }
  const {at,ticks,start:axisStart,end:axisEnd}=ganttScale(dates);
  const grid=ticks.map(t=>'<i class="gantt-grid-line" style="left:'+t.at+'%"></i>').join('');
  const rows=projects.map(p=>{
    const sch=schedules.get(p.id),level=projectHealth(p,data).level;
    const tone=p.stage==='已结项'?'closed':level==='风险'?'risk':level==='关注'?'warn':level==='健康'?'healthy':'unknown';
    const hasPlan=p.startDate && p.planEnd && p.startDate<=p.planEnd;
    const start=hasPlan?p.startDate:sch.start,end=hasPlan?p.planEnd:sch.stop;
    const range=start===end?start:start+' 至 '+end;
    const marks=ganttMarks(p,sch,at,start,end,e);
    const note=(hasPlan?'项目总体计划':sch.source)+' '+range+(p.actualEnd?' · 实际完成 '+p.actualEnd:'')+
      (sch.rangeNote?' · '+sch.rangeNote:'');
    const pending=sch.pendingCount?' · '+sch.pendingCount+' 项待核对':'';
    const url='#/projects/'+encodeURIComponent(p.id)+'?tab=delivery&from=overview&back='+encodeURIComponent(q.toString());
    return '<div class="gantt-row" data-gantt-project="'+e(p.id)+'"><div>'+detail(p)+'<small>'+e(sch.source+pending)+
      (sch.rangeNote?' · '+e(sch.rangeNote):'')+'</small></div>'+
      '<div class="gantt-track"><a class="gantt-row-open" tabindex="-1" aria-hidden="true" href="'+e(url)+'" title="'+e(note)+'"></a>'+grid+
      '<i class="today-line" data-gantt-cursor-line style="left:'+at(todayDate)+'%"></i><span class="gantt-span '+tone+(start===end?' gantt-point':'')+
      '" data-start="'+start+'" data-end="'+end+'" style="left:'+at(start)+'%;width:'+(at(end)-at(start))+'%" title="'+e(note)+'">'+
      [['move','移动项目计划'],['start','调整计划开始日期'],['end','调整计划完成日期']].map(([key,label])=>'<button type="button" data-gantt-mode="'+key+'" aria-label="'+e(p.name+' · '+label)+'" title="'+label+'（方向键调整，回车确认）"></button>').join('')+'</span>'+marks+'</div></div>';
  }).join('');
  return '<section class="ov-panel dash-table" data-gantt-axis-start="'+axisStart+'" data-gantt-axis-end="'+axisEnd+'">'+summary+'<div data-gantt-cursor-controls></div>'+
    '<div class="gantt-scroll"><div class="gantt-canvas" style="min-width:'+Math.max(585,195+ticks.length*48)+'px"><div class="gantt-row"><b>项目</b><div class="gantt-axis" data-gantt-cursor-axis>'+
    ticks.map(t=>'<small style="left:'+t.at+'%">'+e(t.text)+'</small>').join('')+'</div></div>'+rows+'</div></div>'+
    '<p class="gantt-key"><span class="healthy">健康</span><span class="warn">关注</span><span class="risk">风险</span><span class="closed">已结项</span><span class="unknown">待完善</span><span class="milestone">里程碑</span>│ 参考线</p>'+
    '<p data-gantt-edit-note role="status">拖动条形可整体平移，拖动两端可调整起止日期，松开后确认保存。</p>'+undatedList+'</section>';
}
function bindGanttEdits(ctx,panel,projects) {
  if(!panel)return;
  const origin=panel.dataset.ganttAxisStart,end=panel.dataset.ganttAxisEnd,span=diff(origin,end);
  const info=panel.querySelector('[data-gantt-edit-note]'),help=info.textContent;
  const byId=new Map(projects.map(p=>[p.id,p]));
  let edit=null;
  function paint(bar,start,stop) {
    bar.style.left=100*diff(origin,start)/span+'%';bar.style.width=100*diff(start,stop)/span+'%';
    bar.classList.toggle('gantt-point',start===stop);
  }
  function reset() {
    if(!edit)return;
    const {bar,control,pointer}=edit;edit=null;
    paint(bar,bar.dataset.start,bar.dataset.end);bar.classList.remove('is-editing');info.textContent=help;
    if(pointer!=null && control.hasPointerCapture(pointer))control.releasePointerCapture(pointer);
  }
  function start(control,pointer=null,x=0) {
    reset();
    const bar=control.closest('.gantt-span'),id=bar.closest('[data-gantt-project]').dataset.ganttProject;
    edit={bar,control,mode:control.dataset.ganttMode,p:byId.get(id),pointer,x,start:bar.dataset.start,end:bar.dataset.end,delta:0,moved:false};
    if(pointer!=null)control.setPointerCapture(pointer);
  }
  function shift(days) {
    const st=edit,bar=st.bar,baseStart=bar.dataset.start,baseEnd=bar.dataset.end;
    const lo=st.mode==='end'?diff(baseEnd,baseStart):diff(baseStart,origin);
    const hi=st.mode==='start'?diff(baseStart,baseEnd):diff(baseEnd,end);
    st.delta=Math.max(lo,Math.min(hi,days));
    st.start=st.mode==='end'?baseStart:shiftDay(baseStart,st.delta);
    st.end=st.mode==='start'?baseEnd:shiftDay(baseEnd,st.delta);
    bar.classList.add('is-editing');paint(bar,st.start,st.end);
    info.textContent=st.p.name+' · 计划开始 '+st.start+' · 计划完成 '+st.end+'（待保存）';
  }
  async function confirmRange() {
    if(!edit)return;
    const {p,start,end,bar}=edit;reset();
    const {openForm,submitJson}=await import('./records.js');
    if(!bar.isConnected || document.querySelector('dialog[open]'))return;
    const e=ctx.escapeHtml,path='api/workspace/projects/'+encodeURIComponent(p.id);
    let explanation=p.startDate && p.planEnd?'已登记总体计划：'+p.startDate+' 至 '+p.planEnd:'原条形根据已知日期绘制。本次为项目登记总体计划，阶段日期及其原文依据将保留。';
    if(p.actualEnd)explanation+=' 已登记的实际完成日期为 '+p.actualEnd+'。';
    openForm(ctx,{title:'调整项目总体计划',submitText:'保存总体计划',
      fields:'<p class="rec-form-context rec-field-wide">'+e(p.name)+' · '+e(explanation)+'</p>'+
        '<label class="rec-field"><span>计划开始</span><input type="date" name="startDate" required value="'+start+'"></label>'+
        '<label class="rec-field"><span>计划完成</span><input type="date" name="planEnd" required value="'+end+'"></label>',
      submit:values=>submitJson(ctx,path,'PATCH',{version:ctx.data.version,revision:p.revision,startDate:values.startDate,planEnd:values.planEnd})});
  }
  for(const control of panel.querySelectorAll('[data-gantt-mode]')) {
    let skipClick=false;
    control.onpointerdown=event=>{
      if(!event.isPrimary || event.button!==0)return;
      skipClick=false;event.stopPropagation();start(control,event.pointerId,event.clientX);
    };
    control.onpointermove=event=>{
      if(!edit || edit.pointer!==event.pointerId || edit.control!==control)return;
      const pixels=event.clientX-edit.x;
      if(!edit.moved && Math.abs(pixels)<4)return;
      edit.moved=true;event.preventDefault();
      shift(Math.round(pixels*span/edit.bar.parentElement.getBoundingClientRect().width));
    };
    control.onpointerup=event=>{
      if(!edit || edit.pointer!==event.pointerId || edit.control!==control)return;
      skipClick=edit.moved;event.stopPropagation();
      if(edit.moved && edit.delta!==0)confirmRange();else reset();
    };
    control.onlostpointercapture=event=>{if(edit?.pointer===event.pointerId)reset();};
    control.onpointercancel=()=>{skipClick=true;reset();};
    control.onkeydown=event=>{
      if(!['ArrowLeft','ArrowRight','Escape','Enter',' '].includes(event.key))return;
      if(event.key==='Escape'){if(edit){event.preventDefault();reset();}return;}
      event.preventDefault();event.stopPropagation();
      if(edit?.control!==control)start(control);
      if(event.key==='Enter' || event.key===' '){confirmRange();return;}
      edit.moved=true;shift(edit.delta+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?7:1));
    };
    control.onblur=()=>{if(edit?.control===control && edit.pointer==null)reset();};
    control.onclick=event=>{
      event.stopPropagation();
      if(skipClick){skipClick=false;return;}
      if(control.dataset.ganttMode==='move' && event.detail>0){control.closest('.gantt-track').querySelector('.gantt-row-open').click();return;}
      start(control);confirmRange();
    };
  }
}
function deliveryPanel(ctx,data,detail,schedules) {
  const e=ctx.escapeHtml,q=ctx.route.query;
  const until=q.get('weekTo')||today(),from=q.get('weekFrom')||shiftDay(until,-30);
  const gantt=ganttChart(ctx,data,detail,schedules);
  const warnings=[];
  for(const p of data.projects){
    const nodes=stageNodes(schedules.get(p.id));
    const actual=nodes.filter(n=>n.actual);
    for(const n of nodes){
      const completed=actual.some(a=>a.stageId===n.stageId && a.label===n.label);
      if(!n.actual && !n.startOnly && !completed && n.status!=='已完成' && included(n.date,from,until))warnings.push({p,...n});
    }
  }
  warnings.sort((a,b)=>a.date.localeCompare(b.date));
  const dated=gridTable('里程碑预警',['项目','阶段','计划节点','进度'],warnings.map(n=>[detail(n.p),e(n.label),e(n.date),
    !stageInProgress(n.status)?'完成状态待核实':n.date<today()?'已延期 '+diff(n.date,today())+' 天':diff(today(),n.date)+' 天后到期']));
  const range='<form class="dash-filters" data-load-range><label>预警与负载区间<input type="date" name="weekFrom" required aria-label="负载开始日期" value="'+e(from)+'"></label>'+
    '<label>至<input type="date" name="weekTo" required aria-label="负载结束日期" value="'+e(until)+'"></label></form>';
  return {from,until,html:gantt+range+'<section class="ov-panel dash-table"><h2>人力负载 · 每周投入</h2><div data-weekly>正在读取工时…</div></section>'+dated+
    '<div class="dash-pair">'+effortPanel('人天投入分布',[...data.projects].sort((a,b)=>(b.actualDays??-1)-(a.actualDays??-1)),detail)+
    '<section class="ov-panel dash-table"><h2>成员负载</h2><div data-members>正在读取成员工时…</div></section></div>'};
}
async function loadWorkload(ctx,scope,host,from,until) {
  const q=ctx.route.query,ids=new Set(scope.data.projects.map(p=>p.id));
  const params=new URLSearchParams({weekFrom:from,weekTo:until});
  if(q.get('owner') || scope.selected || q.get('q') || q.get('from') || q.get('to')) for(const id of ids.size?ids:[''])params.append('scopeProject',id);
  const dates=new URLSearchParams({from,to:until});
  const chart=host.querySelector('[data-weekly]'),roster=host.querySelector('[data-members]');
  try {
    const {workspaceFetch}=await import('./auth.js');
    const read=async path=>{const response=await workspaceFetch(ctx.session,path,{cache:'no-store'}),json=await response.json();if(!response.ok)throw new Error(json.error||'读取工时失败');return json;};
    const [model,log,view]=await Promise.all([read('api/workspace/workhours/analysis?'+params),read('api/workspace/workhours?'+dates),import('./workhours-analysis.js')]);
    if (!host.isConnected) return;
    chart.innerHTML=view.renderWeeklyChart(model.weekly)+'<a class="rec-link" href="#/workhours?tab=analysis&amp;'+ctx.escapeHtml(params.toString())+'">查看工时明细与区间</a>';
    view.initializeWorkloadTooltips();
    const totals=new Map();
    for(const row of log.rows) if(ids.has(row.projectId) && ['项目经理','PM','开发'].includes(row.contributionRole) && row.hours>0) totals.set(row.memberId,(totals.get(row.memberId)||0)+row.hours);
    const people=new Map(model.weekly.rows.map(r=>[r.id,r.name]));
    const inactive=new Set((ctx.data.directory || []).filter(m=>m.active===false).map(m=>m.name));
    for(const row of log.rows) if(totals.has(row.memberId) && !inactive.has(row.memberName) && !isProjectOnlyPerson(row.memberName))people.set(row.memberId,row.memberName);
    let workdays=0;
    const span=Math.max(0,diff(from,until)+1),weeks=Math.floor(span/7);workdays=weeks*5;
    for(let i=weeks*7;i<span;i++){const d=new Date(Date.parse(from)+i*dayMs).getUTCDay();if(d>0&&d<6)workdays++;}
    roster.innerHTML=people.size?'<ul class="dash-alert-list">'+[...people].map(([id,name])=>'<li><strong>'+ctx.escapeHtml(name)+'</strong><span>'+
      (totals.has(id)?fm(totals.get(id))+' 小时'+(workdays?' · 工作日日均 '+fm(totals.get(id)/workdays)+' 小时':''):'未填报')+'</span></li>').join('')+'</ul>':'<p class="ov-empty">当前范围暂无已登记成员</p>';
  } catch(error) {if(host.isConnected){chart.textContent=error.message;roster.textContent=error.message;}}
}
function financePanel(ctx,data,stagePanel) {
  const e=ctx.escapeHtml,q=ctx.route.query,expanded=q.get('cost')==='all',next=new URLSearchParams(q);
  if(expanded)next.delete('cost');else next.set('cost','all');
  const href=p=>'#/projects/'+encodeURIComponent(p.id)+'?from=overview&amp;back='+encodeURIComponent(q.toString());
  const bar=(value,showEmptyTrack=false)=>{
    if(value==null && !showEmptyTrack)return '<span class="finance-pending">待核实</span>';
    const fill=value==null?'':'<i style="width:'+Math.max(0,Math.min(100,value))+'%"></i>';
    return '<span class="finance-meter"><span class="finance-track" aria-hidden="true">'+fill+'</span><span>'+(value==null?'待核实':value+'%')+'</span></span>';
  };
  const levels=['超支','预警','待填报','未评估','正常'];
  const badge=(label,tone='')=>'<span class="finance-badge '+tone+'">'+label+'</span>';
  const costs=data.projects.map(p=>{
    const stages=data.milestones.filter(s=>s.projectId===p.id);
    const progress=stages.length && stages.every(s=>s.status==='已完成' || stageInProgress(s.status))?
      Math.round(stages.filter(s=>s.status==='已完成').length/stages.length*100):null;
    const actual=p.actualDays,est=p.estimatedDays,burn=est>0 && actual!=null?actual/est:null;
    const status=!(est>0)?'未评估':actual==null?'待填报':actual>est?'超支':
      p.stage!=='已结项' && (burn>=0.85 || progress!=null && burn>progress/100+0.15)?'预警':'正常';
    return {p,progress,actual,est,burn,status};
  }).sort((a,b)=>levels.indexOf(a.status)-levels.indexOf(b.status) || (b.burn??-1)-(a.burn??-1));
  const costRows=(expanded?costs:costs.slice(0,5)).map(({p,progress,actual,est,burn,status})=>{
    const tone=status==='超支'?'danger':status==='预警'?'warning':status==='正常'?'good':'';
    return '<tr><td><a href="'+href(p)+'">'+e(p.name)+'</a></td><td>'+e(p.owner || '待补')+'</td><td>'+bar(progress)+'</td>'+
      '<td>'+(est==null?'—':fm(est))+'</td><td class="'+(status==='超支'?'danger':'')+'">'+(actual==null?(p.workhoursNeedReview?'待核实':'待填报'):fm(actual))+'</td>'+
      '<td class="'+tone+'">'+(burn==null?'—':Math.round(burn*100)+'%')+'</td><td>'+(est==null || actual==null?'—':fm(Math.max(0,actual-est)))+'</td><td>'+badge(status,tone)+'</td></tr>';
  });
  const pay=data.projects.map(p=>{
    const installments=data.payments.filter(r=>r.projectId===p.id),noPlan=!installments.length;
    const contract=p.contract??(installments.length && installments.every(r=>r.due!=null)?installments.reduce((s,r)=>s+Math.round(r.due*100),0)/100:null);
    const overdue=p.overdue>0, pending=p.paymentNeedsReview,rate=contract>0 && p.collected!=null?Math.round(p.collected/contract*100):null;
    return {p,noPlan,contract,overdue,pending,rate,balance:contract!=null && p.collected!=null?Math.max(0,contract-p.collected):null,rank:overdue?2:pending?1:0};
  }).filter(x=>x.contract>0 || x.p.collected>0).sort((a,b)=>b.rank-a.rank || (b.p.overdue||0)-(a.p.overdue||0));
  const payRows=pay.slice(0,12).map(({p,noPlan,contract,overdue,pending,rate,balance})=>{
    const label=overdue?'逾期未收齐':noPlan?'待补回款计划':pending?'回款待核实':balance===0?'已收齐':'计划内待回';
    const due=overdue?'逾期 ¥'+fm(p.overdue):pending || balance==null?'回款资料待补':'计划未回 ¥'+fm(balance);
    return '<a class="finance-pay-row" href="'+href(p)+'"><span><b>'+e([p.client,p.name].filter(Boolean).join(' · '))+'</b><small>'+e(p.owner || '负责人待补')+' · 合同 '+(contract==null?'待核实':'¥'+fm(contract))+'</small></span>'+
      bar(pending?null:rate,true)+'<span class="finance-due"><b class="'+(overdue?'danger':'')+'">'+due+'</b>'+badge(label,overdue?'danger':'')+'</span></a>';
  }).join('');
  const paySummary='<div class="finance-pay-summary">'+badge('逾期 '+pay.filter(x=>x.overdue).length+' 个 · 回款资料待补 '+pay.filter(x=>x.pending).length+' 个',pay.some(x=>x.overdue)?'danger':'')+'</div>';
  const head=(title,tag,action)=>'<header class="dash-section-head"><h2>'+title+'</h2>'+tag+action+'</header>';
  return '<div class="dash-pair finance-pair"><section>'+head('人天投入','<small>不健康优先</small>',
    (costs.length>5?'<a class="rec-btn" aria-expanded="'+expanded+'" href="#/overview?'+e(next.toString())+'">'+(expanded?'收起':'展开全部')+'</a>':''))+
    '<div class="ov-panel finance-cost" tabindex="0" role="region" aria-label="人天投入表"><table class="ov-table"><thead><tr>'+['项目','PM','进度','评估人天','实际人天','消耗率','超出人天','状态'].map(t=>'<th scope="col">'+t+'</th>').join('')+'</tr></thead><tbody>'+
    (costRows.join('')||'<tr><td colspan="8">暂无项目</td></tr>')+'</tbody></table></div></section><section>'+
    head('回款概览','','<a class="rec-btn" href="#/payments">进回款页 ›</a>')+
    '<div class="ov-panel finance-pay"><div id="finance-pay-list">'+(payRows?paySummary+payRows:'<p class="ov-empty">暂无合同或回款数据</p>')+'</div>'+
    '<button type="button" class="rec-btn finance-expand" aria-expanded="false" aria-controls="finance-pay-list" hidden>展开全部</button></div></section></div>'+stagePanel();
}
function servicePanel(ctx,data,detail) {
  const e=ctx.escapeHtml,byId=new Map(data.projects.map(p=>[p.id,p]));
  const grade={'高风险':3,'中风险':2,'低风险':1};
  const risks=data.risks.filter(r=>r.status==='开放').sort((a,b)=>(grade[b.level]||0)-(grade[a.level]||0));
  const services=data.ops.filter(o=>o.expiresOn && diff(today(),o.expiresOn)<=30).sort((a,b)=>a.expiresOn.localeCompare(b.expiresOn));
  return '<div class="dash-pair">'+gridTable('高优先级风险',['项目','风险','等级','责任人'],risks.slice(0,6).map(r=>[detail(byId.get(r.projectId)),e(r.description),e(r.level),e(r.owner)]))+
    gridTable('客户问题与责任确认',['项目','问题类型','确认材料'],data.customerIssues.slice(0,4).map(r=>[detail(byId.get(r.projectId)),e(r.type),r.materialComplete?'齐全':'待补']),
      '<a class="rec-btn" href="#/overview?'+e(new URLSearchParams({...Object.fromEntries(ctx.route.query),section:'all',problem:'customer'}).toString())+'">全部 '+new Set(data.customerIssues.map(r=>r.projectId)).size+' ›</a>')+'</div>'+
    gridTable('运维到期',['服务','到期日期','负责人'],services.map(o=>['<a href="#/ops/'+encodeURIComponent(o.id)+'?from=overview&amp;back='+encodeURIComponent(ctx.route.query.toString())+'">'+e(o.name||o.client)+'</a>',e(o.expiresOn),e(o.owner||'待补')]),
      '<a class="rec-btn" href="#/ops">进运维页 ›</a>');
}
export function addDashboard(ctx,scope,stagePanel) {
  const {root,escapeHtml:e}=ctx,q=ctx.route.query,data=scope.data;
  const section=Object.hasOwn(names,q.get('section'))?q.get('section'):'all',host=root.querySelector('.dashboard-content');
  const finance=section==='finance';
  function link(area,changes={}) {
    const crossesAnalysis=(area==='daily')!==(section==='daily');
    const s=new URLSearchParams(crossesAnalysis?undefined:q);
    s.set('section',area);
    for(const [k,v] of Object.entries(changes)) {if(v)s.set(k,v);else s.delete(k);}
    return '#/overview?'+e(s.toString());
  }
  const nav='<nav class="dash-tabs overview-tabs" aria-label="总览分区">'+Object.entries(names).map(([k,title])=>'<a href="'+link(k)+'" '+(k===section?'aria-current="page"':'')+'>'+title+'</a>').join('')+'</nav>';
  if(section==='daily'){
    host.innerHTML=nav+'<section data-daily>正在读取工时…</section>';
    renderViewLinks(host.querySelector('.overview-tabs'));
    const daily=host.querySelector('[data-daily]');
    import('./workhours-analysis.js').then(mod=>{if(daily.isConnected)mod.renderHourAnalysis(daily,ctx,q);}).catch(error=>{daily.textContent=error.message;});
    return;
  }
  const opts=(rows,selected)=>rows.map(([v,t])=>'<option value="'+e(v)+'" '+(v===selected?'selected':'')+'>'+e(t)+'</option>').join('');
  const dateInput=(name,label)=>'<input id="dash-period-'+name+'" aria-label="'+label+'" type="date" name="'+name+'" value="'+e(q.get(name)||'')+'"'+
    ' aria-describedby="overview-filter-scope">';
  const startInput=dateInput('from','项目周期开始日期'),endInput=dateInput('to','项目周期结束日期');
  const period='<div class="overview-filter-period"><label for="dash-period-from">时间周期</label>'+startInput+'<span>至</span>'+endInput+'</div>';
  const filters='<form class="dash-filters dashboard-project-filters overview-inline-filters" aria-label="总览筛选">'+managerSwitch(ctx,q.get('owner'))+
    '<div class="overview-filter-controls">'+period+
    '<label class="overview-project-field">项目<select name="project"><option value="">全部项目</option>'+opts(scope.candidates.map(p=>[p.id,p.name]),scope.selected)+'</select></label>'+
    '<input type="search" name="q" aria-label="搜索项目或客户" placeholder="搜索项目 / 客户" value="'+e(q.get('q')||'')+'">'+
    '<span class="overview-filter-count">'+data.projects.length+' 个项目</span>'+(['owner','from','to','q','project'].some(k=>q.get(k))?'<a class="rec-btn" href="#/overview?section='+section+'">重置筛选</a>':'')+
    '</div><p id="overview-filter-scope">按项目计划周期筛选。实际与预计均为项目累计人天。未填日期时不限制项目周期，填写后完全缺少计划日期的项目不纳入时间筛选。</p></form>';
  const detail=(p,content)=>p?'<a href="#/projects/'+encodeURIComponent(p.id)+'?from=overview&amp;back='+encodeURIComponent(q.toString())+'">'+(content ?? e(p.name))+'</a>':'—';
  const ranked=data.projects.map(p=>({p,h:projectHealth(p,data)})).sort((a,b)=>Number(b.h.priority)-Number(a.h.priority)||b.h.alerts.length-a.h.alerts.length);
  let delivery,content;
  if(section==='all')content=overviewPanel(ctx,data,ranked,detail,link);
  if(section==='delivery'){delivery=deliveryPanel(ctx,data,detail,scope.schedules);content=delivery.html;}
  if(finance)content=financePanel(ctx,data,stagePanel);
  if(section==='service')content=servicePanel(ctx,data,detail);
  host.innerHTML=nav+filters+content;
  renderViewLinks(host.querySelector('.overview-tabs'));
  if(finance){
    const list=host.querySelector('#finance-pay-list'),toggle=host.querySelector('.finance-expand');
    function clamp(){toggle.hidden=list.scrollHeight<=380;list.classList.toggle('finance-clamped',!toggle.hidden && toggle.getAttribute('aria-expanded')==='false');}
    function setExpanded(open){toggle.setAttribute('aria-expanded',String(open));toggle.textContent=open?'收起':'展开全部';clamp();}
    toggle.onclick=()=>setExpanded(toggle.getAttribute('aria-expanded')!=='true');
    list.addEventListener('focusin',event=>{
      if(list.classList.contains('finance-clamped') && event.target.offsetTop+event.target.offsetHeight>list.clientHeight-28){
        setExpanded(true);list.scrollTop=0;event.target.scrollIntoView({block:'nearest'});
      }
    });
    clamp();
    const resize=new ResizeObserver(()=>{if(list.isConnected)clamp();else resize.disconnect();});
    resize.observe(list.parentElement);
    for(const row of host.querySelectorAll('.finance-cost tbody tr'))row.onclick=event=>{if(!event.target.closest('a'))row.querySelector('a')?.click();};
  }
  const form=host.querySelector('[aria-label="总览筛选"]');
  form.onsubmit=event=>{
    event.preventDefault();
    const fields=Object.fromEntries(new FormData(form));
    if(fields.from && fields.to && fields.from>fields.to){ctx.toast('起始日期不能晚于截至日期');return;}
    if(fields.owner && fields.project && !ctx.data.projects.some(p=>p.id===fields.project && owners(p).includes(fields.owner)))fields.project='';
    ctx.navigate('overview','',{...Object.fromEntries(q),...fields,section});
  };
  form.querySelectorAll('select,input[type=date]').forEach(s=>s.onchange=()=>form.requestSubmit());
  bindFilterActions(form);
  if(delivery){
    const panel=host.querySelector('[data-gantt-axis-start]');
    bindGanttCursor(panel);
    bindGanttEdits(ctx,panel,data.projects);
    globalThis.WorkloadCharts?.installTooltips(document);
    const range=host.querySelector('[data-load-range]');
    range.onsubmit=event=>{event.preventDefault();const fields=Object.fromEntries(new FormData(range));
      if(fields.weekFrom>fields.weekTo){ctx.toast('负载开始日期不能晚于结束日期');return;}
      ctx.navigate('overview','',{...Object.fromEntries(q),...fields,section});};
    range.onchange=()=>range.requestSubmit();
    loadWorkload(ctx,scope,host,delivery.from,delivery.until);
  }
}
