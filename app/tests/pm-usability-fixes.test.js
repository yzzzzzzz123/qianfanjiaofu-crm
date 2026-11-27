'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');

// Reuse the existing frontend harness without executing its independent tests.
// Application functions and delegated DOM events still execute from public/app.js.
const harnessPath=path.join(__dirname,'frontend.test.js');
const harnessSource=fs.readFileSync(harnessPath,'utf8');
const harnessModule=new Module(harnessPath,module);
harnessModule.filename=harnessPath;harnessModule.paths=Module._nodeModulePaths(__dirname);
harnessModule._compile(harnessSource.slice(0,harnessSource.indexOf('\ntest(')).replace(' return ctx.H;',' ctx.H.eval=code=>vm.runInContext(code,ctx);return ctx.H;')+'\nmodule.exports={harness,raw,setup,clone};',harnessPath);
const {harness,setup,clone}=harnessModule.exports;

function projectFixture(){
 const h=harness(),s=setup(h),first=s.projects[0];
 s.members.push({id:'other-pm',name:'另一经理',role:'项目经理',status:'在职'});
 s.projects.push({...clone(first),id:'p2',name:'第二项目',client:'第二客户',closed:null});
 s.projects.push({...clone(first),id:'foreign',name:'其他经理项目',client:'其他客户',pmId:'other-pm',closed:null});
 s.projects.push({...clone(first),id:'closed',name:'已关闭项目',closed:{type:'其他',reason:'测试归档',date:'2026-10-01'}});
 return {h,s};
}
const optionIds=h=>clone(h.eval('projectOptions()')).map(option=>option.value);
const can=(h,action,id,pid)=>h.eval('canDo('+[action,id??null,pid??null].map(value=>JSON.stringify(value)).join(',')+')');

test('D01 项目候选独立于列表关键字与经理筛选，负责人仍能编辑筛选外记录',()=>{
 const {h}=projectFixture();
 for(const search of ['仅在沟通摘要中出现','第二项目']){
  h.eval('searchQ='+JSON.stringify(search)+';viewPM="other-pm"');
  assert.deepEqual(optionIds(h),['p','p2','foreign']);
 }
});

test('D01 项目经理候选只含本人未关闭项目，视图筛选不能扩权或清空候选',()=>{
 const {h,s}=projectFixture();h.role('pm');
 h.eval('searchQ="找不到任何项目";viewPM="other-pm"');
 assert.deepEqual(optionIds(h),['p','p2']);
 s.members[0].userId='pm-user';h.eval('currentUser={role:"pm",userId:"pm-user"}');
 assert.deepEqual(optionIds(h),['p','p2'],'UserId 登录与 UnionId 项目关系仍能对齐');
 s.ops.push({id:'own-service',projectId:'p',client:'虚构公司',name:'本人服务'});
 const edit=h.modalFor('edit-ops','own-service'),editProject=edit.fields.find(field=>field.key==='projectId');
 assert.equal(editProject.value,'p');assert.deepEqual(clone(editProject.options).map(option=>option.value),['p','p2'],'运维编辑复用统一身份映射后的项目候选');
 const created=h.modalFor('new-ops',undefined,'p2'),newProject=created.fields.find(field=>field.key==='projectId');
 assert.equal(newProject.value,'p2');assert.deepEqual(clone(newProject.options).map(option=>option.value),['p','p2'],'UserId 登录仍可从项目进入新增运维');
});

test('D01 搜索摘要后编辑沟通、风险、回款、里程碑、运维仍保留原关联项目',()=>{
 const {h,s}=projectFixture();h.role('pm');h.eval('searchQ="仅摘要匹配"');
 const records=[['comms','edit-comm',{id:'comm',projectId:'p',date:h.todayStr(),summary:'仅摘要匹配',source:'手工'}],['risks','edit-risk',{id:'risk',projectId:'p',desc:'仅摘要匹配',status:'开放'}],['payments','edit-payment',{id:'pay',projectId:'p',stage:'首付款',receivable:100}],['milestones','edit-milestone',{id:'mile',projectId:'p',name:'阶段一'}],['ops','edit-ops',{id:'ops',projectId:'p',client:'虚构公司',name:'运维服务'}]];
 for(const [key,action,row] of records){
  s[key].push(row);const spec=h.modalFor(action,row.id),field=spec.fields.find(item=>item.key==='projectId');
  assert.equal(field.value,'p',action);assert.deepEqual(clone(field.options).map(option=>option.value),['p','p2'],action);
 }
 assert.equal(s.comms.find(row=>row.id==='comm').projectId,'p','打开与筛选不会改变原关联');
});

test('D02 关闭项目所有关联新增、编辑与删除入口对两种角色统一只读',()=>{
 const {h,s}=projectFixture();
 const kinds={milestone:'milestones',ts:'timesheets',comm:'comms',risk:'risks',payment:'payments',ops:'ops'};
 for(const [kind,key] of Object.entries(kinds))s[key].push({id:'closed-'+kind,projectId:'closed'});
 for(const role of ['pm','owner']){
  h.role(role);
  for(const kind of Object.keys(kinds)){
   assert.equal(can(h,'new-'+kind,undefined,'closed'),false,role+' new-'+kind);
   assert.equal(can(h,'edit-'+kind,'closed-'+kind),false,role+' edit-'+kind);
   assert.equal(can(h,'del-'+kind,'closed-'+kind),false,role+' del-'+kind);
  }
  for(const action of ['edit-project','edit-plan','edit-workload','edit-workload-estimate','new-cissue','edit-cissue','del-cissue','close-project'])assert.equal(can(h,action,'closed'),false,role+' '+action);
 }
});

test('D02 原入口实际拦住关闭项目编辑，负责人可重开，查看和导出不受限',()=>{
 const {h,s}=projectFixture();s.comms.push({id:'closed-comm',projectId:'closed'});
 for(const role of ['pm','owner']){
  h.role(role);assert.equal(h.modalFor('edit-comm','closed-comm'),undefined);assert.match(h.eval('document.getElementById("toast").textContent'),/项目已关闭留档/);
  assert.equal(can(h,'reopen-project','closed'),role==='owner');
  for(const action of ['export-plan','export-workload','download-workload-file','export-draft'])assert.equal(can(h,action,'closed'),true,role+' '+action);
  assert.match(h.viewArchives(),/已关闭项目/);h.detail('closed');assert.equal(typeof h.viewProjectDetail(),'string');
 }
 h.role('pm');assert.equal(can(h,'edit-comm',undefined,'p'),true);assert.equal(can(h,'new-project'),true,'归档规则不应影响其他项目的正常录入');
});

for(const page of ['wf','cf','of']){
 test('D04 '+page+' 逆序与非法日期保留之前筛选并回退输入值',()=>{
  const h=harness();setup(h);h.eval('pageDates.'+page+'={from:"2026-10-01",to:"2026-10-31"}');
  for(const [edge,value,expected] of [['from','2026-11-01','2026-10-01'],['to','2026-09-30','2026-10-31'],['from','2026-02-30','2026-10-01'],['to','19/10/2026','2026-10-31']]){
   const event=h.event('change',{id:page+'-'+edge,value});
   assert.equal(event.target.value,expected);assert.deepEqual(clone(h.eval('pageDates.'+page)),{from:'2026-10-01',to:'2026-10-31'});
   assert.match(h.eval('document.getElementById("toast").textContent'),/请选择有效的日期|开始日期不能晚于结束日期/);
  }
 });
 test('D04 '+page+' 合法日期、同日区间与清空筛选正常生效',()=>{
  const h=harness();setup(h);h.eval('pageDates.'+page+'={from:"2026-10-01",to:"2026-10-31"}');
  h.event('change',{id:page+'-from',value:'2026-10-19'});h.event('change',{id:page+'-to',value:'2026-10-19'});
  assert.deepEqual(clone(h.eval('pageDates.'+page)),{from:'2026-10-19',to:'2026-10-19'});
  h.event('change',{id:page+'-from',value:''});assert.deepEqual(clone(h.eval('pageDates.'+page)),{from:'',to:'2026-10-19'});
  h.event('change',{id:page+'-to',value:''});assert.deepEqual(clone(h.eval('pageDates.'+page)),{from:'',to:''});
 });
}

function opsFixture(){
 const {h,s}=projectFixture();s.projects.find(p=>p.id==='p2').pmId='other-pm';
 s.ops=[{id:'o1',projectId:'p',client:'第一服务客户',name:'第一服务',expiry:'2026-10-19',fee:100,server:20},{id:'o2',projectId:'p2',client:'第二服务客户',name:'第二服务',expiry:'2026-10-19',fee:200,server:30}];
 h.eval('opsCalMonth="2026-10";opsCalDay="";pageDates.of={from:"",to:""}');h.event('click',{dataset:{tab:'ops'}});
 return {h,s};
}
const selectedDetails=html=>html.match(/<section id="ops-day-details"[\s\S]*?<\/section>/)[0];

test('D05 同一天两条服务先展示全部项目选项，第二个项目可正确进入',()=>{
 const {h}=opsFixture();const before=h.viewOps();
 const day=before.match(/<button[^>]*data-ops-day="2026-10-19"[^>]*>/)[0];assert.doesNotMatch(day,/data-open-project/);assert.match(selectedDetails(before),/ hidden/);
 h.event('click',{dataset:{opsDay:'2026-10-19'}});assert.equal(h.navigation().tab,'ops');
 const details=selectedDetails(h.viewOps());assert.match(details,/2 项服务到期/);assert.match(details,/data-open-project="p"/);assert.match(details,/data-open-project="p2"/);assert.match(details,/第一服务/);assert.match(details,/第二服务/);
 h.event('click',{dataset:{openProject:'p2'}});assert.equal(h.navigation().tab,'projects');assert.equal(h.navigation().selected,'p2');assert.equal(h.navigation().origin.tab,'ops');
});

test('D05 切月清除旧日选择；筛选同日剩余项目即时更新，日期无结果才清除',()=>{
 const {h}=opsFixture();h.event('click',{dataset:{opsDay:'2026-10-19'}});
 h.event('change',{id:'barPM',value:'other-pm'});let details=selectedDetails(h.viewOps());
 assert.equal(h.eval('opsCalDay'),'2026-10-19');assert.match(details,/1 项服务到期/);assert.match(details,/data-open-project="p2"/);assert.doesNotMatch(details,/data-open-project="p"/);
 h.event('input',{id:'barSearch',value:'完全没有服务',dataset:{search:'ops'}});details=selectedDetails(h.viewOps());assert.equal(h.eval('opsCalDay'),'');assert.match(details,/ hidden/);
 h.event('input',{id:'barSearch',value:'',dataset:{search:'ops'}});h.event('click',{dataset:{opsDay:'2026-10-19'}});h.viewOps();
 h.event('change',{id:'of-from',value:'2026-10-20'});h.viewOps();assert.equal(h.eval('opsCalDay'),'');
 h.event('change',{id:'of-from',value:''});h.event('click',{dataset:{opsDay:'2026-10-19'}});h.viewOps();h.event('click',{dataset:{calnav:'2026-11'}});
 assert.equal(h.eval('opsCalDay'),'');assert.equal(h.eval('opsCalMonth'),'2026-11');assert.match(selectedDetails(h.viewOps()),/ hidden/);
});

test('D05 当日服务名称、项目名称和标识均转义，未关联服务仍可清楚展示',()=>{
 const {h,s}=opsFixture();s.projects[0].name='<img src=x onerror=alert(1)>';s.projects[0].id='p" onclick="alert(1)';s.ops[0].projectId=s.projects[0].id;s.ops[0].name='<script>服务</script>';s.ops[0].client='客户"标题';
 s.ops.push({id:'unlinked',projectId:'',client:'待关联客户',name:'独立服务',expiry:'2026-10-19',fee:null,server:null});
 h.event('click',{dataset:{opsDay:'2026-10-19'}});const html=h.viewOps(),details=selectedDetails(html);
 assert.match(details,/3 项服务到期/);assert.match(details,/&lt;img src=x onerror=alert\(1\)&gt;/);assert.match(details,/&lt;script&gt;服务&lt;\/script&gt;/);assert.match(details,/data-open-project="p&quot; onclick=&quot;alert\(1\)"/);assert.match(details,/尚未关联项目/);
 assert.doesNotMatch(details,/<script>|<img|data-open-project="p" onclick=/);
});
