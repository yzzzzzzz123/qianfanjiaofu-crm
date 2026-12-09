'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context={};vm.createContext(context);
vm.runInContext(`let count=0;const uid=()=> 'new-'+(++count);const todayStr=()=> '2026-10-17';const MILESTONE_STATUS=['未开始','进行中','已完成','延期'];const memberById=id=>({name:id==='pm'?'经理':'开发'});`,context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/project-plan.js'),'utf8'),context);
const {validateProjectPlan,mergeImportedPlan,planWorkbookData}=context;
const plain=x=>JSON.parse(JSON.stringify(x));
const project=()=>({name:'虚构计划测试',client:'虚构客户',startDate:'2026-10-01',planEnd:'2026-11-30',estDays:10});
const stage=()=>({id:'s1',_version:'v1',name:'阶段一',planStart:'2026-10-01',planDate:'2026-10-20',ownerId:'pm',status:'进行中',actualDate:'',deliverable:'确认文档'});
const members=[{id:'pm',name:'经理'},{id:'dev',name:'开发'}];
test('新建项目一次验证总体及阶段，允许并行阶段且保留零人天',()=>{
 const p={...project(),estDays:0},rows=[stage(),{...stage(),id:'s2',name:'阶段二',planStart:'2026-10-05'}];
 assert.equal(validateProjectPlan(p,rows),true);assert.throws(()=>validateProjectPlan({...p,startDate:''},rows),/项目开始/);
 assert.throws(()=>validateProjectPlan(p,[{...stage(),planStart:''}]),/计划开始/);
});
test('日期真实有效、阶段起止顺序和完成状态均在写入前校验',()=>{
 assert.throws(()=>validateProjectPlan({...project(),startDate:'2026-02-30'},[]),/日期无效/);
 assert.throws(()=>validateProjectPlan(project(),[{...stage(),planDate:'2026-09-30'}]),/早于/);
 assert.equal(validateProjectPlan(project(),[{...stage(),planStart:'2026-09-30',planDate:'2026-12-01'}]),true);
 assert.throws(()=>validateProjectPlan(project(),[{...stage(),status:'已完成'}]),/实际完成/);
 assert.throws(()=>validateProjectPlan(project(),[{...stage(),status:'已完成',actualDate:'2026-10-18'}]),/晚于今天/);
 assert.equal(validateProjectPlan(project(),[{...stage(),status:'已完成',actualDate:'2026-10-17'}]),true);
});
test('历史资料缺失允许无关编辑，人天调整仍要求原因',()=>{
 const old={...project(),startDate:'',planEnd:''},s={...stage(),planStart:'',planDate:''};
 assert.equal(validateProjectPlan({...old,desc:'补备注'},[s],old,[s]),true);
 assert.throws(()=>validateProjectPlan({...old,estDays:11},[s],old,[s]),/评估调整原因/);
 assert.equal(validateProjectPlan({...old,estDays:11,budgetReason:'新增范围'},[s],old,[s]),true);
});
test('Excel导入按编号更新、空编号新增、未列出阶段保留且不改原草稿',()=>{
 const p=project(),s=stage(),others={...s,id:'s2',name:'保留阶段'};
 const incoming={project:{...p,estDays:0},stages:[{...s,ownerName:'开发',planDate:'2026-10-21'},{name:'新阶段',planStart:'2026-11-01',planDate:'2026-11-10',ownerName:'经理'}]};
 const result=mergeImportedPlan(incoming,p,[s,others],false,members);
 assert.equal(result.added,1);assert.equal(result.updated,1);assert.equal(result.stages.length,3);
 assert.equal(result.stages[0].id,'s1');assert.equal(result.stages[0]._version,'v1');assert.equal(result.stages[0].ownerId,'dev');
 assert.equal(result.stages[1].name,'保留阶段');assert.equal(result.project.estDays,0);assert.equal(s.planDate,'2026-10-20');
 assert.equal(p.estDays,10);
});
test('Excel外国项目编号、重复编号、同名新增和未知重名人员均阻断',()=>{
 const attempt=(rows,people=members)=>()=>mergeImportedPlan({project:project(),stages:rows},project(),[stage()],false,people);
 assert.throws(attempt([{...stage(),id:'foreign',ownerName:'经理'}]),/不属于当前项目/);
 assert.throws(attempt([{...stage(),ownerName:'经理'},{...stage(),ownerName:'经理'}]),/编号重复/);
 assert.throws(attempt([{...stage(),id:'',ownerName:'经理'}]),/同名阶段/);
 assert.throws(attempt([{...stage(),ownerName:'陌生人'}]),/未登记/);
 assert.throws(attempt([{...stage(),ownerName:'经理'}],[...members,{id:'pm2',name:'经理'}]),/重名/);
});
test('新项目复用Excel时不复用已存阶段编号，未知人天保持空',()=>{
 const result=mergeImportedPlan({project:{...project(),estDays:null},stages:[{...stage(),ownerName:'经理'}]},project(),[],true,members);
 assert.notEqual(result.stages[0].id,'s1');assert.equal(result.project.estDays,null);
 assert.equal(result.stages[0]._version,undefined);assert.equal(result.added,1);
});
test('导出保留阶段编号，未保存草稿也可同编号往返',()=>{
 const result=plain(planWorkbookData(project(),[stage(),{...stage(),id:'temporary',_version:undefined}]));
 assert.equal(result.stages[0].id,'s1');assert.equal(result.stages[1].id,'temporary');
 const draft={...stage(),id:'temporary',_version:undefined};const merged=mergeImportedPlan({project:project(),stages:[{...draft,ownerName:'经理'}]},project(),[draft],true,members);assert.equal(merged.updated,1);assert.equal(merged.added,0);assert.equal(result.stages[0].ownerName,'经理');
});
test('总体计划和已登记阶段可以分开调整',()=>{
 assert.equal(validateProjectPlan({...project(),planEnd:'2026-10-10'},[stage()],project(),[stage()]),true);
});
test('只修改计划时，项目编辑器保留停用或目录外的原有人员选项',()=>{
 const p={...project(),id:'p',pmId:'inactive-pm',salesIds:['inactive-sales'],developerIds:['linked-dev']};let modal;
 Object.assign(context,{projectById:()=>p,msByProject:()=>[],memberOptions:()=>[{value:'active-pm',label:'在职经理'}],currentUser:{role:'owner'},field:(key,label,type,opts)=>({key,label,type,...opts}),PROJECT_STATUS:['立项'],openModal:spec=>{modal=spec;}});
 context.openProjectEditor('p');
 for(const [key,id] of [['pmId','inactive-pm'],['salesIds','inactive-sales'],['developerIds','linked-dev']]){
  const field=modal.fields.find(f=>f.key===key);assert.ok(field.options.some(o=>o.value===id));assert.deepEqual(plain(field.value),p[key]);
 }
});

test('修改历史阶段日期时须补齐两端，避免保存项目后才发现阶段无效',()=>{
 const s={...stage(),planStart:''};
 assert.throws(()=>validateProjectPlan(project(),[{...s,planDate:'2026-10-21'}],project(),[s]),/计划开始/);
 assert.equal(validateProjectPlan(project(),[{...s,name:'改名称'}],project(),[s]),true);
});
