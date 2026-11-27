'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');

// Execute the production functions and delegated events with the established
// frontend fixture. Reuse the harness without registering its separate tests.
const harnessPath=path.join(__dirname,'frontend.test.js');
const source=fs.readFileSync(harnessPath,'utf8');
const fixture=new Module(harnessPath,module);
fixture.filename=harnessPath;fixture.paths=Module._nodeModulePaths(__dirname);
fixture._compile(source.slice(0,source.indexOf('\ntest(')).replace('addEventListener(){},focus(){}','addEventListener(type,fn){(this.listeners ||= {})[type]=fn;},focus(){}').replace(' return ctx.H;',' ctx.H.eval=code=>vm.runInContext(code,ctx);return ctx.H;')+'\nmodule.exports={harness,setup,clone};',harnessPath);
const {harness,setup,clone}=fixture.exports;

function makeFixture(){
 const h=harness(),s=setup(h),base=clone(s.projects[0]);
 s.members.push({id:'pm-other',name:'乙经理',role:'项目经理',status:'在职',color:'var(--chart-2)'});
 s.projects=[
  {...clone(base),id:'alpha',name:'十月实施项目',client:'甲客户',startDate:'2026-10-01',planEnd:'2026-10-31',estDays:2,devAmt:100,customerIssue:{type:'甲方确认',desc:'甲项目客户问题',file:'确认.pdf'}},
  {...clone(base),id:'beta',name:'九月接口项目',client:'乙客户',startDate:'2026-09-01',planEnd:'2026-09-30',estDays:10,devAmt:200,customerIssue:{type:'乙方确认',desc:'乙项目客户问题',file:'确认.pdf'}},
  {...clone(base),id:'gamma',name:'十一月数据项目',client:'丙客户',pmId:'pm-other',startDate:'2026-11-01',planEnd:'2026-11-30',estDays:12,devAmt:300,customerIssue:null},
  {...clone(base),id:'closed',name:'已关闭测试项目',client:'关闭客户',startDate:'2026-10-01',planEnd:'2026-10-31',closed:{type:'其他',date:'2026-10-01'}}
 ];
 const stamp=h.todayStr();
 s.timesheets=[
  {id:'ta-old',projectId:'alpha',memberId:'pm',date:'2026-09-15',hours:8,contributionRole:'项目经理',workType:'交付实施'},
  {id:'ta',projectId:'alpha',memberId:'dev',date:'2026-10-15',hours:16,contributionRole:'开发',workType:'开发'},
  {id:'ta-sale',projectId:'alpha',memberId:'sale',date:'2026-10-15',hours:80,contributionRole:'销售',workType:'售前'},
  {id:'tb',projectId:'beta',memberId:'pm',date:'2026-10-15',hours:40,contributionRole:'项目经理',workType:'交付实施'},
  {id:'tg',projectId:'gamma',memberId:'pm-other',date:'2026-10-15',hours:64,contributionRole:'项目经理',workType:'交付实施'}
 ];
 s.milestones=s.projects.slice(0,3).map((p,i)=>({id:'m'+i,projectId:p.id,name:['甲里程碑','乙里程碑','丙里程碑'][i],planDate:'2026-10-15',status:'进行中'}));
 s.risks=s.projects.slice(0,3).map((p,i)=>({id:'r'+i,projectId:p.id,desc:['甲风险','乙风险','丙风险'][i],status:'开放',prob:'高',impact:'高',ownerId:p.pmId}));
 s.payments=s.projects.slice(0,3).map((p,i)=>({id:'pay'+i,projectId:p.id,stage:'尾款',receivable:(i+1)*100,received:(i+1)*10,receivableDate:'2026-01-01'}));
 s.ops=s.projects.slice(0,3).map((p,i)=>({id:'o'+i,projectId:p.id,client:p.client,name:['甲运维','乙运维','丙运维'][i],expiry:stamp,ownerId:p.pmId}));
 s.ops.push({id:'unlinked',projectId:'',client:'未关联客户',name:'未关联服务',expiry:stamp});
 h.eval('activeTab="dash";dashSection="g1";dashboardFilters={from:"",to:"",projectId:"all"};dashboardFilterManager="all";dashFrom="2026-10-01";dashTo="2026-10-31";pageDates.wf={from:"",to:""}');
 return {h,s};
}
const ids=h=>clone(h.eval('visibleProjects().map(p=>p.id)')).sort();
const options=h=>clone(h.eval('dashboardProjectChoices().map(p=>p.value)')).sort();
const filters=h=>clone(h.eval('dashboardFilters'));
function change(h,key,value){return h.event('change',{id:'dashboard-'+key,value});}
function period(h,from,to){change(h,'from',from);change(h,'to',to);}
function panel(h,section){h.event('click',{dataset:{dashTab:section}});const html=h.viewDash();return html.slice(html.indexOf('<section class="dash-group"'));}

test('总览默认不限制周期，三项筛选控件、累计口径和关闭项目排除一致',()=>{
 const {h}=makeFixture();assert.deepEqual(ids(h),['alpha','beta','gamma']);
 const html=h.viewDash();for(const id of ['dashboard-from','dashboard-to','dashboard-project'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(html,/实际与预计均为项目累计人天/);assert.doesNotMatch(html,/已关闭测试项目/);
 assert.deepEqual(filters(h),{from:'',to:'',projectId:'all'});
});

test('项目计划周期采用交集，包含起止边界和单日筛选',()=>{
 const {h}=makeFixture();period(h,'2026-09-30','2026-10-01');assert.deepEqual(ids(h),['alpha','beta']);
 change(h,'from','2026-10-01');assert.deepEqual(ids(h),['alpha']);
 change(h,'to','2026-10-31');change(h,'from','2026-10-31');assert.deepEqual(ids(h),['alpha']);
 change(h,'to','2026-11-01');change(h,'from','2026-11-01');assert.deepEqual(ids(h),['gamma']);
});

test('单边筛选与清空日期保持开放边界，不将空值当非法日期',()=>{
 const {h}=makeFixture();change(h,'from','2026-10-01');assert.deepEqual(ids(h),['alpha','gamma']);
 change(h,'from','');change(h,'to','2026-09-30');assert.deepEqual(ids(h),['beta']);
 change(h,'to','');assert.deepEqual(ids(h),['alpha','beta','gamma']);
});

test('项目缺一侧计划日期按开放边界，双缺或逆序日期仅在时间筛选时排除',()=>{
 const {h,s}=makeFixture(),base=s.projects[0];
 s.projects=[{...clone(base),id:'start-only',startDate:'2026-10-10',planEnd:''},{...clone(base),id:'end-only',startDate:'',planEnd:'2026-10-20'},{...clone(base),id:'undated',startDate:'',planEnd:''},{...clone(base),id:'invalid',startDate:'2026-02-30',planEnd:''},{...clone(base),id:'reversed',startDate:'2026-10-20',planEnd:'2026-10-10'}];
 assert.equal(ids(h).length,5);period(h,'2026-10-10','2026-10-20');assert.deepEqual(ids(h),['end-only','start-only']);
 change(h,'from','');change(h,'to','2026-10-09');assert.deepEqual(ids(h),['end-only']);
 change(h,'to','');change(h,'from','2026-10-21');assert.deepEqual(ids(h),['start-only']);
});

test('非法或逆序日期回退原值与原筛选，允许闰年合法日期',()=>{
 const {h}=makeFixture();period(h,'2026-10-01','2026-10-31');
 for(const [key,value,previous] of [['from','2026-11-01','2026-10-01'],['to','2026-09-30','2026-10-31'],['from','2026-02-30','2026-10-01'],['to','2026-13-01','2026-10-31'],['from','2025-02-29','2026-10-01'],['to','19/10/2026','2026-10-31']]){
  const event=change(h,key,value);assert.equal(event.target.value,previous);assert.deepEqual(filters(h),{from:'2026-10-01',to:'2026-10-31',projectId:'all'});assert.match(h.eval('document.getElementById("toast").textContent'),/有效|开始日期不能晚于结束日期/);
 }
 change(h,'from','2024-02-29');assert.equal(filters(h).from,'2024-02-29');
});

test('项目候选不受日期与关键字删减，选中筛选外项目会给空结果而不偷偷换项',()=>{
 const {h}=makeFixture();period(h,'2026-10-01','2026-10-31');
 h.event('input',{id:'dashSearch',value:'不存在的关键字'});assert.deepEqual(options(h),['alpha','beta','gamma']);
 change(h,'project','beta');assert.deepEqual(ids(h),[]);assert.equal(filters(h).projectId,'beta');
 assert.match(h.viewDash(),/<option value="beta" selected>乙客户 · 九月接口项目<\/option>/);
 h.event('input',{id:'dashSearch',value:''});assert.deepEqual(ids(h),[],'九月项目不能因被选择而越过十月周期条件');
 change(h,'project','alpha');assert.deepEqual(ids(h),['alpha']);
});

test('关键词同时收紧总览项目和关联记录集合，其他业务页保留原搜索逻辑',()=>{
 const {h}=makeFixture();h.event('input',{id:'dashSearch',value:'十月实施'});
 assert.deepEqual(ids(h),['alpha']);assert.deepEqual(clone(h.eval('[...visibleIds()]')),['alpha']);
 assert.match(h.eval('riskTop()'),/甲风险/);assert.doesNotMatch(h.eval('riskTop()'),/乙风险|丙风险/);
 h.event('click',{dataset:{tab:'comms'}});assert.deepEqual(clone(h.eval('[...visibleIds()]')).sort(),['alpha','beta','gamma']);
});

test('无匹配与空数据仍渲染全部总览页签，数字和图表不产生 NaN',()=>{
 const {h,s}=makeFixture();period(h,'2099-01-01','2099-01-31');assert.deepEqual(ids(h),[]);
 for(const section of ['g1','g2','g3','g4']){const html=panel(h,section);assert.equal(typeof html,'string');assert.doesNotMatch(html,/NaN|undefined|甲风险|甲运维|十月实施项目/);}
 s.projects=[];for(const section of ['g1','g2','g3','g4'])assert.doesNotMatch(panel(h,section),/NaN|undefined/);
});

test('时间筛选只选项目，不截断项目累计工时，也不纳入销售投入',()=>{
 const {h,s}=makeFixture();const before=clone(h.projectCost(s.projects[0]));period(h,'2026-10-01','2026-10-31');
 assert.deepEqual(ids(h),['alpha']);const after=clone(h.projectCost(s.projects[0]));assert.deepEqual(after,before);assert.equal(after.actualDays,3);assert.equal(after.estDays,2);assert.equal(after.overDays,1);
 const html=panel(h,'g1');assert.match(html,/超出 1 人天/);assert.match(html,/3<\/span> <span class="muted">\/ 2/);
});

test('交付分区甘特、里程碑、周负载、累计投入与在管项目数使用同一项目集',()=>{
 const {h}=makeFixture();period(h,'2026-10-01','2026-10-31');const html=panel(h,'g2');
 assert.match(html,/十月实施项目/);assert.doesNotMatch(html,/九月接口项目|十一月数据项目|乙里程碑|丙里程碑/);
 assert.match(html,/甲里程碑/);assert.match(h.eval('memberLoadList()'),/· 1个在管/);
 const weekly=clone(h.eval('WorkloadCharts.weeklyModel({...state,projects:visibleProjects(),from:dashFrom,to:dashTo})'));
 assert.equal(weekly.rows.reduce((sum,row)=>sum+row.hours,0),16,'周负载仍按独立工时日期区间统计，排除其他项目和销售');
 assert.equal(weekly.rows.some(row=>row.id==='pm-other'),false);
});

test('经营分区成本、回款和阶段汇总仅取筛选项目',()=>{
 const {h}=makeFixture();change(h,'project','beta');const html=panel(h,'g3');
 const rows=clone(h.payAggList());assert.equal(rows.length,1);assert.equal(rows[0].p.id,'beta');assert.equal(rows[0].contract,200);assert.equal(rows[0].collected,20);
 assert.match(html,/九月接口项目/);assert.doesNotMatch(html,/十月实施项目|十一月数据项目/);
 assert.match(h.eval('renderStatusFunnel()'),/100%/);
});

test('风险分区风险、客户问题、服务到期均跟随项目和周期；启用筛选排除未关联服务',()=>{
 const {h}=makeFixture();assert.match(h.eval('opsMini()'),/未关联服务/);
 period(h,'2026-10-01','2026-10-31');const html=panel(h,'g4');assert.match(html,/甲风险/);assert.match(html,/甲运维/);assert.match(html,/十月实施项目/);
 assert.doesNotMatch(html,/乙风险|丙风险|乙运维|丙运维|未关联服务|九月接口项目|十一月数据项目/);
});

test('钻取、项目详情和返回保留总览筛选；项目详情与其他业务页不套用周期项目限制',()=>{
 const {h}=makeFixture();period(h,'2026-10-01','2026-10-31');change(h,'project','alpha');
 const initial=filters(h);h.event('click',{dataset:{drill:'problem'}});assert.equal(h.navigation().tab,'drill');assert.deepEqual(ids(h),['alpha']);
 assert.match(h.eval('viewDrill()'),/十月实施项目/);assert.doesNotMatch(h.eval('viewDrill()'),/九月接口项目|十一月数据项目/);
 h.event('click',{dataset:{openProject:'alpha'}});assert.equal(h.navigation().tab,'projects');assert.deepEqual(ids(h),['alpha','beta','gamma']);assert.equal(h.navigation().origin.tab,'drill');
 h.event('click',{dataset:{action:'back-project-source'}});assert.equal(h.navigation().tab,'drill');assert.deepEqual(ids(h),['alpha']);assert.deepEqual(filters(h),initial);
 h.event('click',{dataset:{action:'back-dash'}});assert.equal(h.navigation().tab,'dash');assert.deepEqual(ids(h),['alpha']);
 h.event('click',{dataset:{tab:'timesheet'}});assert.deepEqual(ids(h),['alpha','beta','gamma']);assert.match(h.viewTimesheet(),/九月接口项目|十一月数据项目/);
 h.event('click',{dataset:{tab:'dash'}});assert.deepEqual(filters(h),initial);assert.deepEqual(ids(h),['alpha']);
});

test('每日分析及热力图保持自己的日期与经理范围；切经理返回总览清理不属于该经理的旧项目',()=>{
 const {h}=makeFixture();h.eval('dailyDate="2026-10-15";heatFrom="2026-10-15";heatTo="2026-10-15"');
 const dailyBefore=clone(h.dailyAnalysis()),heatBefore=clone(h.managerHeatModel());period(h,'2026-10-01','2026-10-31');change(h,'project','alpha');
 h.event('click',{dataset:{dashTab:'daily'}});assert.deepEqual(ids(h),['alpha','beta','gamma']);assert.deepEqual(clone(h.dailyAnalysis()),dailyBefore);assert.deepEqual(clone(h.managerHeatModel()),heatBefore);
 assert.doesNotMatch(h.viewDash(),/id="dashboard-from"|id="dashboard-to"|id="dashboard-project"/);
 h.event('click',{dataset:{dailyPm:'pm-other'}});h.event('click',{dataset:{dashTab:'g1'}});assert.deepEqual(ids(h),[],'保留十月周期，所以十一月的其他经理项目暂不匹配');assert.equal(filters(h).projectId,'all');
 change(h,'from','');change(h,'to','');assert.deepEqual(ids(h),['gamma']);assert.deepEqual(options(h),['gamma']);
});

test('并排切换经理时清理旧项目，保留仍属于该经理的选择；重置恢复负责人全量',()=>{
 const {h}=makeFixture();change(h,'project','alpha');h.event('click',{dataset:{projectPm:'pm'}});assert.deepEqual(ids(h),['alpha']);assert.equal(filters(h).projectId,'alpha');
 h.event('click',{dataset:{projectPm:'pm-other'}});assert.deepEqual(ids(h),['gamma']);assert.equal(filters(h).projectId,'all');
 period(h,'2026-11-01','2026-11-30');h.event('input',{id:'dashSearch',value:'数据'});change(h,'project','gamma');
 h.event('click',{dataset:{action:'reset-dashboard-filters'}});assert.deepEqual(filters(h),{from:'',to:'',projectId:'all'});assert.equal(h.eval('searchQ'),'');assert.equal(h.eval('viewPM'),'all');assert.deepEqual(ids(h),['alpha','beta','gamma']);
});

test('顶部经理视角与其他业务页经理选择返回总览时也会清理失效项目',()=>{
 const {h}=makeFixture();change(h,'project','alpha');assert.deepEqual(ids(h),['alpha']);
 h.eval('document.getElementById("pmView").listeners.change({target:{value:"pm-other"}})');assert.deepEqual(ids(h),['gamma']);assert.equal(filters(h).projectId,'all');
 change(h,'project','gamma');h.event('click',{dataset:{tab:'timesheet'}});h.event('change',{id:'barPM',value:'pm'});h.event('click',{dataset:{tab:'dash'}});
 assert.deepEqual(ids(h),['alpha','beta']);assert.equal(filters(h).projectId,'all');assert.deepEqual(options(h),['alpha','beta']);
});

test('PM 项目候选与重置受身份约束，伪造选择不能加入其他经理或归档项目',()=>{
 const {h}=makeFixture();h.role('pm');h.eval('viewPM="pm"');assert.deepEqual(options(h),['alpha','beta']);change(h,'project','alpha');assert.deepEqual(ids(h),['alpha']);
 for(const id of ['gamma','closed','missing']){change(h,'project',id);assert.equal(filters(h).projectId,'alpha');assert.match(h.eval('document.getElementById("toast").textContent'),/当前视角下可见/);}
 h.event('click',{dataset:{projectPm:'pm-other'}});assert.equal(h.eval('viewPM'),'pm');
 period(h,'2026-10-01','2026-10-31');h.event('click',{dataset:{action:'reset-dashboard-filters'}});assert.equal(h.eval('viewPM'),'pm');assert.deepEqual(ids(h),['alpha','beta']);assert.deepEqual(options(h),['alpha','beta']);
});

test('项目名称和 id 注入字符在筛选选项中安全转义，不改变候选值',()=>{
 const {h,s}=makeFixture();s.projects[0].id='p" onfocus="alert(1)';s.projects[0].name='<img src=x>';s.projects[0].client='客户 & 公司';
 const html=h.viewDash();assert.match(html,/value="p&quot; onfocus=&quot;alert\(1\)"/);assert.match(html,/客户 &amp; 公司 · &lt;img src=x&gt;/);assert.doesNotMatch(html,/value="p" onfocus=|<img src=x>/);
 change(h,'project',s.projects[0].id);assert.deepEqual(ids(h),[s.projects[0].id]);
});
