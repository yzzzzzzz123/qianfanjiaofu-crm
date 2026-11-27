import {selectDashboard,addDashboard} from './dashboard.js';
import {openWorkhourForm,workhourButton} from './workhours.js';
const stageOrder=['立项','需求方案','执行交付','验收','已结项','运维中','暂停'];
const palette=['#1269ba','#245990','#2461d7','#233f63','#6c9ace'];
function groupStages(projects) {
  const counts = new Map();
  for (const project of projects) {
    const key = project.stage?.trim() || '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const additional=[...counts.keys()].filter(s=>!stageOrder.includes(s)).sort((a,b)=>!a?1:!b?-1:a.localeCompare(b,'zh-CN'));
  return [...stageOrder,...additional].map((stage,i)=>({stage,count:counts.get(stage),color:palette[i%palette.length]})).filter(s=>s.count);
}

function stagePanel(groups, total, ctx) {
  const legend = groups.map(group => {
    const label = ctx.escapeHtml(group.stage || '未填写阶段');
    const content = `<span class="ov-legend-swatch" style="background:${group.color}"></span><span class="ov-legend-label">${label}</span>
      <strong>${group.count}</strong><span class="ov-legend-percent">${Math.round(group.count / total * 100)}%</span>`;
    return group.stage
      ? `<button type="button" class="ov-legend-row" data-stage="${ctx.escapeHtml(group.stage)}" aria-label="查看${label}项目，${group.count} 个">${content}</button>`
      : `<div class="ov-legend-row">${content}</div>`;
  }).join('');
  return `<section class="finance-stages ov-stage-panel" aria-labelledby="ov-stage-title">
    <header class="dash-section-head"><h2 id="ov-stage-title">项目阶段分布</h2></header>
    <div class="ov-panel ov-stage-content">${total?`<div class="ov-ring" aria-hidden="true"><div class="ov-ring-center">
      <strong>${total}</strong><span>个项目</span>
    </div></div><div class="ov-legend">${legend}</div>`:'<p class="ov-empty">暂无项目</p>'}</div>
  </section>`;
}

function paintRing(container, groups, total) {
  if (!total) return;
  let start = 0;
  const segments = [];
  for (const group of groups) {
    const end = start + group.count / total * 360;
    const gap = groups.length > 1 ? Math.min(1.5, (end - start) / 8) : 0;
    segments.push(group.color + ' ' + start + 'deg ' + (end - gap) + 'deg');
    if (gap) segments.push('var(--surface,white) ' + (end - gap) + 'deg ' + end + 'deg');
    start = end;
  }
  container.style.backgroundImage = 'conic-gradient(' + segments.join(',') + ')';
}

export function renderOverview(ctx) {
  const scope=selectDashboard(ctx.data,ctx.route.query);
  const section=ctx.route.query.get('section') || 'all';
  const daily=section==='daily';
  const date=scope.data.asOf;
  ctx.root.innerHTML='<div class="ov-page"><header class="ov-page-head"><div><h1>'+
    (daily?'项目经理每日分析':'总览看板')+'</h1>'+(daily?'<p class="ov-asof">按天查看经理本人和负责项目的团队投入</p>':
    date?'<p class="ov-asof">数据截至 <time datetime="'+ctx.escapeHtml(date)+'">'+ctx.escapeHtml(date)+'</time></p>':'')+'</div>'+
    workhourButton(ctx,'data-overview-hour'+(daily || !ctx.data.projects.length?' disabled':''))+'</header>'+
    '<div class="dashboard-content"></div></div>';
  const groups=groupStages(scope.data.projects);
  addDashboard(ctx,scope,()=>stagePanel(groups,scope.data.projects.length,ctx));
  if(!daily) {
    const button=ctx.root.querySelector('[data-overview-hour]');
    button.onclick=()=>openWorkhourForm(ctx,{projectId:scope.selected || '',trigger:button});
  }
  const ring=ctx.root.querySelector('.ov-ring');
  if (ring) paintRing(ring,groups,scope.data.projects.length);
  for (const button of ctx.root.querySelectorAll('[data-stage]')) {
    button.onclick=()=>ctx.navigate('projects','',{stage:button.dataset.stage,dashboard:ctx.route.query.toString() || 'section=all'});
  }
}
