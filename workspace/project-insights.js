import {workspaceFetch} from './auth.js';

const days=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
const offset=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
const beijingDay=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3});
const fmt=value=>number.format(value);
const opportunityKeywords=['扩容','增购','新需求','二期','三期','追加','续签','升级','推荐','预算','新项目','合作','扩产','新增'];
const pendingOrNone=/^(?:无|暂无|未提及|待确认|待判断|待核实|待分析|尚未生成|尚未分析|分析中|生成中|(?:暂?无|未(?:识别到|发现|提及))(?:明确)?(?:待办|商机|风险)(?:线索|提示)?)[。.!！]?$/;
const recorded=s=>typeof s==='string' && s.trim() && !pendingOrNone.test(s.trim());
const area=(title,body)=>'<section class="project-insight"><h3>'+title+'</h3>'+body+'</section>';
const note=text=>'<p class="pi-note">'+text+'</p>';
const list=items=>'<ul class="pi-rows">'+items.map(item=>'<li>'+item+'</li>').join('')+'</ul>';
const activeStages=new Set(['未开始','进行中','延期']);

function detailLink(kind,row,e) {
  const url='#/'+kind+'/'+encodeURIComponent(row.id)+'?project='+encodeURIComponent(row.projectId);
  return '<a class="rec-link" href="'+e(url)+'">'+e(row.title||row.description||'查看记录')+'</a>';
}
function milestones(project,stages,date,e) {
  const ended=project.actualEnd || project.closed || ['已结项','运维中'].includes(project.stage);
  const overdue=project.planEnd && !ended?days(project.planEnd,date):0;
  const confirmed=stages.filter(s=>activeStages.has(s.status) && s.dueOn);
  const late=confirmed.filter(s=>s.dueOn<date);
  const upcoming=confirmed.filter(s=>s.dueOn>=date && s.dueOn<=offset(date,14));
  const unresolved=stages.filter(s=>!activeStages.has(s.status) && s.status!=='已完成');
  const pastUnresolved=unresolved.filter(s=>s.dueOn && s.dueOn<date).length;
  const undated=stages.filter(s=>activeStages.has(s.status) && !s.dueOn).length;
  const rows=late.map(s=>e(s.name)+' · 计划 '+e(s.dueOn)+' · 已延期 '+fmt(days(s.dueOn,date))+' 天');
  rows.push(...upcoming.map(s=>e(s.name)+' · '+e(s.dueOn)+' · 14 天内到期'));
  let body=overdue>0?note('项目计划于 '+e(project.planEnd)+' 完成，已超过计划日期 '+fmt(overdue)+' 天。'):'';
  if(rows.length) body+=list(rows);
  if(unresolved.length) body+=note(unresolved.length+' 个阶段的执行状态待核实'+(pastUnresolved?'，其中 '+pastUnresolved+' 个已过计划完成日':'')+'。');
  if(undated) body+=note(undated+' 个未完成阶段待补计划完成日期。');
  if(!stages.length) body+=note('尚未登记里程碑，阶段进度待补充。');
  if(stages.length && !late.length && confirmed.length && !unresolved.length) body+=note('当前已登记阶段暂无到期未完成项。');
  if(!body) body=note('已登记阶段均已完成。');
  return area('进度与里程碑偏差',body);
}
function advice(project,sets,date) {
  const high=sets.risks.filter(r=>r.status==='开放' && r.level==='高风险').length;
  const late=sets.milestones.filter(s=>activeStages.has(s.status) && s.dueOn && s.dueOn<date).length;
  const negative=sets.comms.filter(r=>r.date>=offset(date,-29) && r.date<=date && ['消极','负面'].includes(r.mood)).length;
  let text;
  if(high)text='优先跟进 '+high+' 项开放高风险，核对缓解措施、责任人和时限。';
  else if(late)text='核对 '+late+' 个延期阶段的前置工作与交付日期。';
  else if(negative)text='请负责人核对近期消极沟通的诉求与跟进安排。';
  else if(project.planEnd && project.planEnd<date && !project.actualEnd && !['已结项','运维中'].includes(project.stage))text='项目已超过计划完成日，请核对当前排期和验收状态。';
  else if(sets.milestones.some(s=>!activeStages.has(s.status) && s.status!=='已完成'))text='先核实阶段执行状态，再评估进度偏差。';
  else if(project.actualDays==null || project.estimatedDays==null)text='请补齐实际工时或预计人天后核对投入。';
  else text='按阶段计划跟进并更新实际投入、沟通与风险记录。';
  return area('处置建议',note(text));
}
function riskAlerts(risks,e) {
  const open=risks.filter(r=>r.status==='开放');
  const levels=['高风险','中风险','低风险','待判断'];
  const entries=levels.flatMap(level=>{
    const rows=open.filter(r=>(levels.includes(r.level)?r.level:'待判断')===level);
    if(!rows.length)return [];
    return ['<b>'+level+' · '+rows.length+' 项</b>'+list(rows.map(r=>detailLink('risks',r,e)+(r.owner?' · '+e(r.owner):'')+(r.mitigation?' · '+e(r.mitigation):'')))];
  });
  let body=entries.join('')||note('暂无已登记的开放风险。');
  const unknown=risks.filter(r=>!['开放','已缓解','已关闭'].includes(r.status)).length;
  if(unknown)body+=note(unknown+' 条风险状态待核实。');
  return area('风险预警',body);
}
function effort(project,stages,e) {
  const actual=project.actualDays,estimated=project.estimatedDays;
  const knownActual=Number.isFinite(actual),knownEstimate=Number.isFinite(estimated);
  let body='<div class="pi-comparison">';
  const max=Math.max(knownActual?actual:0,knownEstimate?estimated:0);
  for(const [label,val,missing] of [['预计投入',estimated,'待评估'],['实际投入',actual,project.workhoursNeedReview?'待核实':'待填报']]){
    const value=Number.isFinite(val);
    body+='<div><span>'+label+'</span>'+ (knownActual && knownEstimate && max>0?'<meter aria-label="'+label+'" min="0" max="'+max+'" value="'+val+'"></meter>':'')+
      '<strong>'+(value?fmt(val)+' 人天':missing)+'</strong></div>';
  }
  body+='</div>';
  if(knownActual && knownEstimate){
    const diff=actual-estimated;
    body+=note((diff>0?'超出评估 '+fmt(diff)+' 人天':diff<0?'剩余评估 '+fmt(-diff)+' 人天':'实际投入与评估持平')+
      (estimated>0?' · 消耗 '+fmt(actual/estimated*100)+'%':'')+'。');
    const allStatesKnown=stages.length>0 && stages.every(s=>activeStages.has(s.status) || s.status==='已完成');
    const fraction=allStatesKnown?stages.filter(s=>s.status==='已完成').length/stages.length:null;
    if(estimated>0 && diff<=0 && !project.actualEnd && !['已结项','运维中'].includes(project.stage) &&
       (actual/estimated>=0.85 || (fraction!==null && actual/estimated>fraction+0.15))) body+=note('投入预警，请核对剩余工作量与当前评估。');
  }
  body+='<a class="rec-link" href="'+e('#/projects/'+encodeURIComponent(project.id)+'?tab=workload')+'">查看工作量清单及核定历史</a>';
  return area('人天投入与评估',body);
}
function communicationInsights(rows,date,e) {
  const recent=rows.filter(r=>r.date>=offset(date,-29) && r.date<=date);
  const judged=recent.filter(r=>['积极','中性','消极','正面','负面'].includes(r.mood));
  const negative=judged.filter(r=>['消极','负面'].includes(r.mood));
  const todos=recent.filter(r=>recorded(r.todos));
  let body=recent.length?note('近 30 天有 '+recent.length+' 条沟通，'+judged.length+' 条已判断情绪，'+(recent.length-judged.length)+' 条待判断。'):
    note('近 30 天暂无客户沟通记录。');
  if(negative.length)body+='<h4>消极沟通 · '+negative.length+' 次</h4>'+list(negative.map(r=>detailLink('comms',r,e)+' · '+e(r.date)+' · '+e(r.contact||'联系人待补')));
  if(todos.length)body+='<h4>沟通待办 · '+todos.length+' 条</h4>'+list(todos.map(r=>e(r.todos)+' · '+detailLink('comms',r,e)));
  const opportunities=[];
  for(const row of rows){
    const hint=(row.opportunity||'').trim();
    const explicit=recorded(hint);
    if(hint && !explicit && !/^待|尚未|分析中|生成中/.test(hint)) continue;
    const matches=opportunityKeywords.filter(k=>[row.summary,row.keywords].some(s=>s?.includes(k)));
    if(!explicit && !matches.length)continue;
    opportunities.push('<strong>'+e(explicit?hint:matches.join('、'))+'</strong> · '+(explicit?'已记录线索':'关键词匹配，待确认')+
      ' · '+detailLink('comms',row,e)+(row.date?' · '+e(row.date):''));
  }
  return area('客户沟通洞察',body)+area('新商机 / 项目机会',opportunities.length?list(opportunities):note(rows.length?'已登记的沟通中暂无明确商机线索。':'尚无沟通记录可供核对。'));
}
function hoursTable(rows,e) {
  if(!rows.length)return note('暂无已登记的项目工时明细。');
  const ordered=rows.slice().sort((a,b)=>b.date.localeCompare(a.date));
  return '<div class="rec-scroll"><table class="rec-table"><thead><tr>'+['日期','成员','工时','类型'].map(label=>'<th scope="col">'+label+'</th>').join('')+
    '</tr></thead><tbody>'+ordered.slice(0,10).map(r=>'<tr><td>'+e(r.date)+'</td><td>'+e(r.memberName||'姓名待核实')+
      '<small>录入：'+e(r.recorderName||'历史未记录')+'</small></td><td>'+fmt(r.hours)+' 小时</td><td>'+e(r.workType||'待补录')+
      (r.content?'<small>'+e(r.content)+'</small>':'')+'</td></tr>').join('')+'</tbody></table></div>';
}
function labor(rows,project,date,e) {
  const from=offset(date,-13),byMember=new Map();
  let sum=0;
  for(const r of rows){
    if(r.date<from || r.date>date)continue;
    const id=r.memberId||r.memberName,prior=byMember.get(id)||{name:r.memberName||'姓名待核实',hours:0};
    prior.hours+=r.hours;sum+=r.hours;byMember.set(id,prior);
  }
  const total=Number.isFinite(project.actualDays)?fmt(project.actualDays)+' 人天':project.workhoursNeedReview?'待核实':'待填报';
  let body=note('累计投入 '+total+' · 近 14 天（'+from+' 至 '+date+'）');
  if(!byMember.size)body+=note('该时段暂无已登记的交付工时。');
  else{
    const ordered=[...byMember.values()].sort((a,b)=>b.hours-a.hours);
    body+=note(fmt(sum)+' 小时 · '+fmt(sum/8)+' 人天 · '+ordered.length+' 位投入人员。')+
      '<div class="pi-contributors">'+ordered.map(r=>'<div><span>'+e(r.name)+'</span><meter min="0" max="'+ordered[0].hours+'" value="'+r.hours+'" aria-label="'+e(r.name)+'工时"></meter><strong>'+fmt(r.hours)+' 小时 / '+fmt(r.hours/8)+' 人天</strong></div>').join('')+'</div>';
  }
  return body;
}

export function renderProjectInsights(ctx,project,tab,sets,host) {
  if(!host || !['analysis','delivery'].includes(tab))return;
  const e=ctx.escapeHtml,date=beijingDay();
  const hourSlot='<div data-project-hours aria-live="polite">正在读取项目工时…</div>';
  const hoursQuery=new URLSearchParams({project:project.id,returnProject:project.id,projectBack:ctx.route.query.toString()});
  host.innerHTML=tab==='analysis'?advice(project,sets,date)+milestones(project,sets.milestones,date,e)+riskAlerts(sets.risks,e)+area('工时与人力投入',hourSlot)+
    effort(project,sets.milestones,e)+communicationInsights(sets.comms,date,e):'<section class="project-insight"><header class="project-panel-head"><h3>近期工时</h3><small data-project-total></small><a class="project-more" href="'+e('#/workhours?'+hoursQuery)+'">查看工时'+ctx.icon('chevron-right',14)+'</a></header>'+hourSlot+'</section>';
  const panel=host.querySelector('[data-project-hours]');
  async function load(){
    panel.textContent='正在读取项目工时…';
    try{
      const response=await workspaceFetch(ctx.session,'api/workspace/workhours?'+new URLSearchParams({project:project.id}),{cache:'no-store'});
      const data=await response.json();
      if(!response.ok || !Array.isArray(data.rows)) throw new Error(data.error||'无法读取项目工时');
      if(!host.isConnected)return;
      const rows=data.rows.filter(r=>r.projectId===project.id && ['项目经理','PM','开发'].includes(r.contributionRole) && Number.isFinite(r.hours) && r.hours>0);
      const total=host.querySelector('[data-project-total]');
      if(total) {const h=rows.reduce((sum,row)=>sum+row.hours,0);total.textContent=rows.length?'累计 '+fmt(h/8)+' 人天（'+fmt(h)+'h）':'未填报';}
      panel.innerHTML=tab==='delivery'?hoursTable(rows,e):labor(rows,project,date,e);
    }catch(err){
      if(!host.isConnected)return;
      panel.textContent=err.message+' ';
      const retry=document.createElement('button');retry.type='button';retry.className='rec-btn';retry.textContent='重新读取';retry.onclick=load;panel.append(retry);
    }
  }
  load();
}
