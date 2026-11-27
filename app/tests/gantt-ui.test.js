'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../public/app.js'),'utf8');
const gantt=source.slice(source.indexOf('/* ---------------- Gantt'),source.indexOf('/* ---------------- Charts:'));
function harness(projects=[],milestones=[]){
 const ctx={TODAY:new Date('2026-10-17T00:00:00'),visibleProjects:()=>projects,msByProject:id=>milestones.filter(m=>m.projectId===id),projectHealth:()=>({level:'健康'}),todayStr:()=>'2026-10-17',fmt:d=>d||'—',esc:s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))};
 vm.createContext(ctx);vm.runInContext(gantt,ctx);
 vm.runInContext(`const originalScale=ganttScale;let latestDates=[];ganttScale=dates=>{latestDates=dates;return originalScale(dates);};globalThis.H={overview:renderGanttOverview,detail:renderGanttProject,expand(value){ganttExpanded=value;},dates:()=>latestDates};`,ctx);
 return ctx.H;
}
function project(i,extra={}){return{id:`p${i}`,name:`项目 ${i}`,startDate:'2026-10-01',planEnd:'2026-11-30',status:'执行交付',...extra};}
const rowCount=html=>(html.match(/data-open-project=/g)||[]).length;
const nodeCount=html=>(html.match(/data-chart-tooltip=/g)||[]).length;

test('总览甘特图默认只展示20个项目，展开全部后可再次收起',()=>{
 const ps=Array.from({length:25},(_,i)=>project(i+1));
 const h=harness(ps),initial=h.overview();
 assert.equal(rowCount(initial),20);assert.match(initial,/展示 20 \/ 25 个项目/);assert.match(initial,/展开全部 25 个项目/);assert.match(initial,/aria-expanded="false"/);
 h.expand(true);const expanded=h.overview();assert.equal(rowCount(expanded),25);assert.match(expanded,/收起至 20 个项目/);assert.match(expanded,/aria-expanded="true"/);
 h.expand(false);assert.equal(rowCount(h.overview()),20);
});
test('筛选范围少于20个项目时全部显示且没有多余展开按钮',()=>{
 const h=harness(Array.from({length:15},(_,i)=>project(i)));h.expand(true);
 const html=h.overview();assert.equal(rowCount(html),15);assert.match(html,/展示 15 \/ 15 个项目/);assert.doesNotMatch(html,/toggle-gantt/);
 assert.match(harness([]).overview(),/暂无可绘制的项目/);
});
test('收起状态不受隐藏项目及其里程碑日期影响坐标范围',()=>{
 const ps=Array.from({length:20},(_,i)=>project(i));ps.push(project(21,{startDate:'2020-01-01',planEnd:'2035-12-31'}));
 const h=harness(ps,[{projectId:'p21',planDate:'2040-01-01',name:'未来节点'}]);h.overview();
 assert.ok(!h.dates().includes('2020-01-01'));assert.ok(!h.dates().includes('2035-12-31'));assert.ok(!h.dates().includes('2040-01-01'));
 h.expand(true);h.overview();assert.ok(h.dates().includes('2020-01-01'));assert.ok(h.dates().includes('2040-01-01'));
});
test('里程碑节点支持鼠标与键盘提示，包含项目、名称、计划和实际日期以及状态',()=>{
 const p=project(1,{name:'客户 <一> "项目"'}),m={projectId:'p1',name:'上线 "确认" <script>',planStart:'2026-10-02',planDate:'2026-10-15',actualDate:'2026-10-16',status:'已完成'};
 const h=harness([p],[m]),html=h.overview();
 assert.match(html,/<button type="button" class="gt-marker" data-chart-tooltip=/);assert.match(html,/aria-label=/);
 assert.match(html,/客户 &lt;一&gt; &quot;项目&quot;/);assert.match(html,/上线 &quot;确认&quot; &lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
 for(const text of ['计划开始：2026-10-02','计划完成：2026-10-15','实际完成：2026-10-16','状态：已完成'])assert.ok(html.includes(text));
 const detail=h.detail(p);assert.equal(nodeCount(detail),2);assert.match(detail,/gt-row-actual/);assert.match(detail,/gt-marker-actual/);assert.match(detail,/实际完成节点/);
});
test('计划实际同日合为一个节点，缺失实际日期明确显示尚未登记',()=>{
 const p=project(1),m={projectId:'p1',name:'验收',planDate:'2026-10-15',actualDate:'2026-10-15',status:'已完成'};
 const h=harness([p],[m]);let html=h.detail(p);assert.equal(nodeCount(html),1);assert.match(html,/计划 \/ 实际完成节点/);assert.match(html,/计划开始：2026-10-01（按相邻节点推算）/);
 m.actualDate='';m.status='进行中';html=h.detail(p);assert.equal(nodeCount(html),1);assert.match(html,/实际完成：尚未登记/);assert.match(h.overview(),/计划开始：未填写/);
});
