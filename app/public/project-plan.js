/* Project planning editor. Draft changes stay local until the user saves. */
function planDateValid(value){return /^\d{4}-\d{2}-\d{2}$/.test(value||'')&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;}
function planStageValues(stage){return Object.fromEntries(['name','planStart','planDate','ownerId','status','actualDate','deliverable'].map(key=>[key,stage[key]||'']));}
function validateProjectPlan(project,stages,oldProject,oldStages=[]){
 if(!project.name?.trim()||!project.client?.trim())throw new Error('请填写项目名称和客户名称。');
 const dateChanged=!oldProject||['startDate','planEnd','actualEnd'].some(k=>(project[k]||'')!==(oldProject[k]||''));
 if(dateChanged){
  if(!oldProject&&(!project.startDate||!project.planEnd))throw new Error('请在“项目计划与阶段”填写项目开始和计划完成日期。');
  for(const key of ['startDate','planEnd','actualEnd'])if(project[key]&&!planDateValid(project[key]))throw new Error('项目日期无效，请使用有效的年、月、日。');
  if(project.startDate&&project.planEnd&&project.planEnd<project.startDate)throw new Error('项目计划完成不能早于开始日期。');
  if(project.actualEnd&&(project.actualEnd>todayStr()||project.startDate&&project.actualEnd<project.startDate))throw new Error('项目实际完成日期不能晚于今天或早于开始日期。');
 }
 if(project.estDays!=null&&(!Number.isFinite(project.estDays)||project.estDays<0))throw new Error('预计人天必须是非负数字，未评估请留空。');
 if(oldProject&&project.estDays!==oldProject.estDays&&!project.budgetReason?.trim())throw new Error('调整预计人天时，请填写评估调整原因。');
 if(stages.length>100)throw new Error('一个项目最多编辑 100 个阶段，请拆分后处理。');
 const ids=new Set();
 stages.forEach((s,index)=>{
  const label='阶段 '+(index+1)+'：',old=oldStages.find(x=>x.id===s.id);
  if(!s.id||ids.has(s.id))throw new Error(label+'阶段编号重复，请重新导入或添加。');ids.add(s.id);
  const changed=!old||JSON.stringify(planStageValues(old))!==JSON.stringify(planStageValues(s));
  const datesChanged=!old||['planStart','planDate','actualDate'].some(key=>(s[key]||'')!==(old[key]||''));
  if(changed){
   if(!s.name?.trim())throw new Error(label+'请填写阶段名称。');
   if(datesChanged&&(!s.planStart||!s.planDate))throw new Error(label+'请填写计划开始和计划完成日期。');
   for(const key of ['planStart','planDate','actualDate'])if(s[key]&&!planDateValid(s[key]))throw new Error(label+'日期无效。');
   if(!MILESTONE_STATUS.includes(s.status))throw new Error(label+'请选择有效状态。');
   if(s.planStart&&s.planDate&&s.planStart>s.planDate)throw new Error(label+'计划完成不能早于计划开始。');
   if(s.actualDate&&(s.actualDate>todayStr()||s.planStart&&s.actualDate<s.planStart))throw new Error(label+'实际完成不能晚于今天或早于计划开始。');
   if(s.status==='已完成'&&!s.actualDate)throw new Error(label+'已完成的阶段需要填写实际完成日期。');
  }
  if(datesChanged||dateChanged){
   if(project.startDate&&s.planStart&&s.planStart<project.startDate||project.planEnd&&s.planDate&&s.planDate>project.planEnd)throw new Error(label+'阶段日期超出项目总体计划，请一并调整。');
  }
 });
 return true;
}
function mergeImportedPlan(imported,project,stages,isNew,members){
 const nextProject={...project,...Object.fromEntries(['name','client','startDate','planEnd','estDays','desc'].map(key=>[key,imported.project[key]??(key==='estDays'?null:'')]))};
 const nextStages=stages.map(s=>({...s})),seen=new Set();let added=0,updated=0;
 for(const [index,row] of imported.stages.entries()){
  const label='阶段计划第 '+(index+2)+' 行：';
  let ownerId='';
  if(row.ownerName){const matches=members.filter(m=>m.name===row.ownerName);if(matches.length!==1)throw new Error(label+'负责人“'+row.ownerName+'”'+(matches.length?'有重名，请在系统中手工选择负责人。':'未登记，请先登记成员或留空后手工选择。'));ownerId=matches[0].id;}
  let existing=row.id?nextStages.find(s=>s.id===row.id):null;
  if(!isNew&&row.id&&!existing)throw new Error(label+'阶段编号不属于当前项目或已删除，请重新导出后填写。');
  // A blank ID is a new stage; matching named stages require the exported ID.
  if(!existing&&nextStages.some(s=>s.name===row.name))throw new Error(label+'已存在同名阶段，请使用导出的阶段编号更新，避免重复新增。');
  const id=existing?.id||uid();if(seen.has(id))throw new Error(label+'阶段编号重复。');seen.add(id);
  const next={...(existing||{}),...planStageValues({...row,ownerId,status:row.status||'未开始'}),id};
  if(existing){Object.assign(existing,next);updated++;}else{nextStages.push(next);added++;}
 }
 if(nextStages.length>100)throw new Error('导入后的阶段总数超过 100，请分项目整理。');
 return {project:nextProject,stages:nextStages,added,updated};
}
function planWorkbookData(project,stages){return {project,stages:stages.map(s=>({...s,id:s.id||'',ownerName:s.ownerId?memberById(s.ownerId).name:''}))};}
function downloadPlanWorkbook(data,template=false){
 if(!window.PlanExcel)throw new Error('Excel 功能未加载，请刷新页面后重试。');
 const bytes=window.PlanExcel.write(data,{template});
 const blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),a=document.createElement('a');
 const name=(data?.project?.name||'项目计划').replace(/[\\/:*?"<>|]/g,'_');
 a.href=URL.createObjectURL(blob);a.download=template?'项目计划导入模板.xlsx':name+'_项目计划_'+todayStr()+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function exportProjectPlan(id){const p=projectById(id);if(!p)return;try{downloadPlanWorkbook(planWorkbookData(p,msByProject(id)));}catch(e){toast(e.message);}}
function openProjectEditor(id,initialPanel='basic',pickFile=false){
 const old=projectById(id),oldStages=old?msByProject(id):[],defaults={pmId:currentUser.role==='pm'?(currentUser.unionId||currentUser.userId):memberOptions(/项目经理/)[0]?.value||'',status:'立项',priority:'中',contractStatus:'已签',salesIds:[],developerIds:[],estDays:null};
 let draftStages=oldStages.map(s=>({...s})),formRef,pendingImport=null,pendingSource=null,importBusy=false;
 const updateBudgetReason=()=>{const el=formRef.elements.budgetReason;if(el)el.closest('.field').hidden=(formRef.elements.estDays.value===''?null:Number(formRef.elements.estDays.value))===old.estDays;};
 const peopleOptions=(ids=[],role)=>{const options=memberOptions(role);for(const id of ids.filter(Boolean))if(!options.some(o=>o.value===id))options.push({value:id,label:memberById(id).name+'（当前关联）'});return options;};
 const input=(key,label,type='text',opts={})=>field(key,label,type,{...opts,value:old?.[key]??defaults[key]});
 const fields=[input('name','项目名称','text',{required:true}),input('client','客户名称','text',{required:true}),...(currentUser.role==='owner'?[input('pmId','负责项目经理','select',{options:peopleOptions([old?.pmId],/项目经理/),required:true})]:[]),input('status','项目阶段','select',{options:PROJECT_STATUS}),input('priority','优先级','select',{options:['高','中','低']}),input('salesIds','关联销售','multiple',{options:peopleOptions(old?.salesIds),help:'按住 Command / Ctrl 可多选；销售不计交付工时。'}),input('developerIds','关联开发','multiple',{options:peopleOptions(old?.developerIds),help:'按住 Command / Ctrl 可多选。'}),input('desc','项目说明','textarea'),input('startDate','项目开始日期','date',{required:!old}),input('planEnd','项目计划完成','date',{required:!old}),input('actualEnd','项目实际完成','date'),input('estDays','预计总投入（人天）','number',{min:0,step:'0.0001',help:'PM 与开发合计；未评估请留空。'}),...(old?[input('budgetReason','人天评估调整原因','textarea',{help:'调整预计人天时必填。'})]:[]),input('prodAmt','产品金额（元）','number',{min:0,step:'0.01'}),input('devAmt','开发服务包金额（元）','number',{min:0,step:'0.01'}),input('contractStatus','合同状态','select',{options:['已签','未补签','已补签']})];
 const readProject=()=>Object.fromEntries(fields.map(f=>{const el=formRef.elements[f.key];return [f.key,f.type==='multiple'?[...el.selectedOptions].map(o=>o.value):f.type==='number'?(el.value===''?null:Number(el.value)):el.value.trim()];}));
 const readStages=()=>{for(const el of formRef.querySelectorAll('[data-stage-field]')){const stage=draftStages.find(s=>s.id===el.dataset.stageId);if(stage)stage[el.dataset.stageField]=el.value.trim();}return draftStages;};
 const error=message=>{document.getElementById('formError').textContent=message;};
 const switchPanel=(panel,focus=false)=>{
  formRef.querySelectorAll('[data-editor-panel]').forEach(el=>el.hidden=el.dataset.editorPanel!==panel);
  formRef.querySelectorAll('[data-editor-tab]').forEach(el=>{const on=el.dataset.editorTab===panel;el.setAttribute('aria-selected',String(on));el.tabIndex=on?0:-1;if(on&&focus)el.focus();});
  document.getElementById('planNext').hidden=panel==='plan';document.getElementById('msave').textContent=old?'保存项目及计划':'创建项目及计划';
 };
 const renderStages=()=>{
  const target=document.getElementById('planStageRows');
  target.innerHTML=draftStages.map((s,index)=>{
   const control=(key,label,type='text')=>`<div class="field ${key==='deliverable'?'stage-deliverable':''}"><label for="stage-${esc(s.id)}-${key}">${label}</label>${type==='textarea'?`<textarea id="stage-${esc(s.id)}-${key}" data-stage-id="${esc(s.id)}" data-stage-field="${key}" rows="2">${esc(s[key])}</textarea>`:`<input id="stage-${esc(s.id)}-${key}" data-stage-id="${esc(s.id)}" data-stage-field="${key}" type="${type}" value="${esc(s[key])}">`}</div>`;
   const select=(key,label,options)=>`<div class="field"><label for="stage-${esc(s.id)}-${key}">${label}</label><select id="stage-${esc(s.id)}-${key}" data-stage-id="${esc(s.id)}" data-stage-field="${key}">${options.map(o=>`<option value="${esc(o.value)}" ${s[key]===o.value?'selected':''}>${esc(o.label)}</option>`).join('')}</select></div>`;
   const members=memberOptions();if(s.ownerId&&!members.some(m=>m.value===s.ownerId))members.push({value:s.ownerId,label:memberById(s.ownerId).name+'（原负责人）'});
   return `<fieldset class="plan-stage"><legend>阶段 ${index+1}</legend><div class="stage-heading">${control('name','阶段 / 里程碑名称')}${!s._version||currentUser.role==='owner'?`<button class="btn btn-ghost stage-remove" type="button" data-remove-stage="${esc(s.id)}" aria-label="移除阶段 ${index+1}">移除</button>`:''}</div><div class="stage-fields">${control('planStart','计划开始','date')}${control('planDate','计划完成','date')}${select('ownerId','负责人',[{value:'',label:'未分配'},...members])}${select('status','状态',MILESTONE_STATUS.map(value=>({value,label:value})))}${control('actualDate','实际完成','date')}${control('deliverable','交付物 / 验收要求','textarea')}</div></fieldset>`;
  }).join('')||'<p class="plan-empty">还没有阶段。添加阶段后，系统会按各阶段的起止时间生成甘特图，并以完成日期作为里程碑。</p>';
  document.getElementById('planStageCount').textContent=draftStages.length+' 个阶段';
  const removed=oldStages.filter(s=>!draftStages.some(x=>x.id===s.id)).length;document.getElementById('planSaveNote').textContent=removed?'保存时将删除 '+removed+' 个已录阶段；尚未保存。':'保存后同步更新项目甘特图与里程碑';
 };
 const showImport=imported=>{
  readStages();const current={...defaults,...old,...readProject()};
  pendingImport=mergeImportedPlan(imported,current,draftStages,!old,state.members);pendingSource=imported;
  const box=document.getElementById('planImportPreview'),p=pendingImport.project;
  const label={name:'项目名称',client:'客户',startDate:'项目开始',planEnd:'计划完成',estDays:'预计人天',desc:'项目说明'};
  box.hidden=false;box.innerHTML=`<h4>核对 Excel 导入内容</h4><p>新增 ${pendingImport.added} 个阶段，更新 ${pendingImport.updated} 个阶段。未列出的已有阶段保留。</p><dl class="plan-import-facts">${Object.keys(label).map(k=>`<div><dt>${label[k]}</dt><dd>${esc(current[k]??'未填写')} <span>→</span> ${esc(p[k]??'未填写')}</dd></div>`).join('')}</dl><div class="plan-preview-rows">${imported.stages.map(s=>`<p><strong>${esc(s.name)}</strong><span>${esc(s.planStart||'待填开始')} → ${esc(s.planDate||'待填完成')} · ${esc(s.ownerName||'未分配')} · ${esc(s.status||'未开始')}</span></p>`).join('')||'<p>Excel 中没有阶段记录。</p>'}</div><div class="plan-tools"><button class="btn btn-primary" type="button" data-plan-tool="apply">应用到编辑草稿</button><button class="btn" type="button" data-plan-tool="discard">取消导入</button></div><p class="muted">应用后可继续修改，点击底部保存按钮才会写入系统。</p>`;
  switchPanel('plan');box.scrollIntoView({block:'nearest'});box.querySelector('button').focus();
 };
 openModal({title:old?'编辑项目与计划':'新建项目与计划',wide:true,fields,onReady:form=>{
  formRef=form;const modal=form.closest('.modal');modal.classList.add('project-plan-modal');modal.style.maxWidth='1060px';
  form.beforeClose=()=>{if(importBusy){toast('Excel 正在读取，请完成后再关闭。');return false;}return true;};
  form.guardSnapshot=()=>({stages:readStages().map(s=>({id:s.id,...planStageValues(s)})),pendingImport});
  const fieldNodes=new Map(fields.map(f=>[f.key,form.elements[f.key].closest('.field')]));
  const shell=document.createElement('div');shell.innerHTML=`<p class="plan-intro">先填写项目信息、总体计划和阶段。售前工作量清单可在项目建立后补充，不影响创建。${currentUser.role==='pm'?' 负责项目经理：'+esc(currentUser.name)+'（本人）。':''}</p><div class="plan-tools"><button class="btn btn-sm" type="button" data-plan-tool="template">下载 Excel 模板</button><button class="btn btn-sm" type="button" data-plan-tool="import">导入 Excel</button><button class="btn btn-sm" type="button" data-plan-tool="export">导出当前草稿</button><input id="planExcelFile" type="file" accept=".xlsx" hidden aria-label="选择项目计划 Excel"></div><div class="plan-editor-tabs" role="tablist" aria-label="项目录入分组"><button type="button" role="tab" id="editor-tab-basic" data-editor-tab="basic" aria-controls="editor-panel-basic">项目信息</button><button type="button" role="tab" id="editor-tab-plan" data-editor-tab="plan" aria-controls="editor-panel-plan">项目计划与阶段</button></div><section id="editor-panel-basic" data-editor-panel="basic" role="tabpanel" aria-labelledby="editor-tab-basic"><div class="plan-basic-grid"></div><details class="plan-contract"><summary>合同信息（选填）</summary><div class="plan-contract-grid"></div></details></section><section id="editor-panel-plan" data-editor-panel="plan" role="tabpanel" aria-labelledby="editor-tab-plan"><div id="planImportPreview" class="plan-import-preview" hidden></div><h4 class="plan-section-title">总体计划</h4><div class="plan-dates-grid"></div><div class="section-h plan-stage-head"><h4>阶段划分与里程碑</h4><span id="planStageCount" class="muted"></span><div class="spacer"></div><button class="btn btn-sm" type="button" data-plan-tool="common">添加常用阶段</button></div><div id="planStageRows"></div><button class="btn" type="button" data-plan-tool="add">添加阶段</button><p class="muted plan-help">每个阶段可独立设置起止日期，支持并行；计划完成日即该阶段的里程碑。</p></section>`;
  form.prepend(shell);
  for(const [key,node] of fieldNodes){const parent=['prodAmt','devAmt','contractStatus'].includes(key)?'.plan-contract-grid':['startDate','planEnd','actualEnd','estDays','budgetReason'].includes(key)?'.plan-dates-grid':'.plan-basic-grid';shell.querySelector(parent).append(node);if(['desc','budgetReason'].includes(key))node.classList.add('plan-field-wide');}
  const footer=modal.querySelector('.modal-f'),note=document.createElement('span');note.id='planSaveNote';note.className='muted plan-save-note';footer.prepend(note);
  const next=document.createElement('button');next.id='planNext';next.type='button';next.className='btn';next.textContent='下一步：项目计划';next.onclick=()=>switchPanel('plan',true);footer.insertBefore(next,document.getElementById('msave'));
  updateBudgetReason();form.elements.estDays.addEventListener('input',updateBudgetReason);
  form.noValidate=true;form.prepareValidation=()=>{const first=form.querySelector('input:invalid,select:invalid,textarea:invalid');if(!first)return;const panel=first.closest('[data-editor-panel]');if(panel)switchPanel(panel.dataset.editorPanel);const details=first.closest('details');if(details)details.open=true;};
  form.addEventListener('keydown',e=>{if(!e.target.dataset.editorTab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();switchPanel(e.key==='Home'?'basic':e.key==='End'?'plan':e.target.dataset.editorTab==='basic'?'plan':'basic',true);});
  form.addEventListener('click',async e=>{
   const tab=e.target.closest('[data-editor-tab]');if(tab){switchPanel(tab.dataset.editorTab);return;}
   const remove=e.target.closest('[data-remove-stage]'),tool=e.target.closest('[data-plan-tool]');if(!remove&&!tool)return;
   if(saving||importBusy){error('正在处理，请稍候。');return;}
   error('');try{
    if(remove){readStages();draftStages=draftStages.filter(s=>s.id!==remove.dataset.removeStage);renderStages();return;}
    const action=tool.dataset.planTool;
    if(action==='template')downloadPlanWorkbook(null,true);
    if(action==='export'){readStages();downloadPlanWorkbook(planWorkbookData({...defaults,...old,...readProject()},draftStages));}
    if(action==='import')document.getElementById('planExcelFile').click();
    if(action==='add'||action==='common'){
     readStages();const names=action==='common'?['需求确认','方案设计','实施交付','验收交接'].filter(name=>!draftStages.some(s=>s.name===name)):[''];
     if(names.length+draftStages.length>100)throw new Error('最多可编辑 100 个阶段。');
     for(const name of names)draftStages.push({id:uid(),name,planStart:'',planDate:'',actualDate:'',ownerId:form.elements.pmId?.value||old?.pmId||defaults.pmId||'',status:'未开始',deliverable:''});renderStages();
     if(names.length)document.getElementById('planStageRows').lastElementChild.querySelector('input').focus();
    }
    if(action==='discard'){pendingImport=null;pendingSource=null;document.getElementById('planImportPreview').hidden=true;}
    if(action==='apply'&&pendingImport){
     pendingImport=mergeImportedPlan(pendingSource,{...defaults,...old,...readProject()},readStages(),!old,state.members);
     for(const key of ['name','client','startDate','planEnd','estDays','desc'])form.elements[key].value=pendingImport.project[key]??'';
     draftStages=pendingImport.stages;pendingImport=null;pendingSource=null;document.getElementById('planImportPreview').hidden=true;updateBudgetReason();renderStages();error('');toast('已应用到草稿，请核对后保存。');
    }
   }catch(err){error(err.message);}
  });
  document.getElementById('planExcelFile').onchange=async e=>{
   const file=e.target.files[0];if(!file)return;
   if(saving||importBusy)return;
   importBusy=true;pendingImport=null;document.getElementById('planImportPreview').hidden=true;document.getElementById('msave').disabled=true;error('正在读取 Excel…');
   try{if(!/\.xlsx$/i.test(file.name))throw new Error('请选择 .xlsx 格式；旧版 .xls 请先另存为 .xlsx。');if(file.size>5*1024*1024)throw new Error('Excel 文件不能超过 5 MB。');if(!window.PlanExcel)throw new Error('Excel 功能未加载，请刷新页面后重试。');const imported=await window.PlanExcel.read(await file.arrayBuffer());if(!form.isConnected)return;showImport(imported);error('');}catch(err){if(form.isConnected)error(err.message);}finally{importBusy=false;e.target.value='';if(form.isConnected)document.getElementById('msave').disabled=false;}
  };
  renderStages();switchPanel(initialPanel);
  if(pickFile)document.getElementById('planExcelFile').click();
 },onSubmit:async data=>{
  if(syncBlocked||saving)throw new Error('当前保存尚未核对，请先处理保存提示。');
  if(importBusy)throw new Error('请等待 Excel 读取完成。');
  if(pendingImport)throw new Error('请先应用或取消 Excel 导入预览，再保存。');
  readStages();const project={...defaults,...old,...data};validateProjectPlan(project,draftStages,old,oldStages);
  if(currentUser.role!=='owner'&&oldStages.some(s=>!draftStages.some(x=>x.id===s.id)))throw new Error('仅负责人可删除已录阶段。');
  const projectId=old?.id||uid();
  if(old)Object.assign(old,data);else state.projects.push({...project,id:projectId});
  state.milestones=state.milestones.filter(s=>s.projectId!==projectId).concat(draftStages.map(s=>({...s,projectId})));
  projectDetailId=projectId;projectSection=old?'delivery':'workload';activeTab='projects';
  return persist();
 }});
}
