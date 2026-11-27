/* Project-owned handover workload. No workload is required to create a project. */
const workloadCache=new Map(),workloadReads=new Map();let workloadEpoch=0;
const WORKLOAD_ROLES=['PM','开发','实施','其他'];
const WORKLOAD_TEXT_LIMITS={module:200,name:300,description:4000,note:2000};
function workloadTime(value,dateOnly=false){const date=new Date(value);return value&&!Number.isNaN(+date)?new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',...(dateOnly?{}:{hour:'2-digit',minute:'2-digit',hour12:false})}).format(date):'—';}
function invalidateWorkloads(){workloadEpoch++;workloadCache.clear();workloadReads.clear();}
function workloadTotals(items=[]){const known=items.filter(i=>i.days!=null&&i.days!==''),sum=Math.round(known.reduce((n,i)=>n+Number(i.days),0)*10000)/10000;return {total:items.length&&known.length===items.length?sum:null,known:sum,missing:items.length-known.length};}
const workloadDays=v=>v==null?'待评估':v+' 人天';
const workloadEndpoint=id=>'/api/projects/'+encodeURIComponent(id)+'/workload';
async function loadWorkload(id,force=false){
 if(!force&&workloadCache.has(id))return workloadCache.get(id);
 const epoch=workloadEpoch,request=(workloadReads.get(id)||0)+1;workloadReads.set(id,request);workloadCache.set(id,{loading:true});
 try{const data=await apiJSON(workloadEndpoint(id));if(epoch!==workloadEpoch||request!==workloadReads.get(id))return;workloadCache.set(id,data);render();return data;}catch(e){if(epoch!==workloadEpoch||request!==workloadReads.get(id))return;workloadCache.set(id,{error:e.message});render();return null;}
}
function currentWorkload(id){if(!workloadCache.has(id)){workloadCache.set(id,{loading:true});queueMicrotask(()=>loadWorkload(id,true));}return workloadCache.get(id);}
function workloadBadge(p){const w=currentWorkload(p.id);if(w.loading)return '<span class="badge b-gray">清单读取中</span>';if(w.error)return '<span class="badge b-amber">清单读取失败</span>';return !w.items?.length?'<span class="badge b-amber">'+(w.attachments?.length?'原文件已保存 · 明细待补充':'工作量清单待补充')+'</span>':'';}
function workloadTable(items,empty='暂无清单明细'){
 if(!items?.length)return `<p class="workload-empty">${esc(empty)}</p>`;
 return `<div class="tbl-scroll workload-table"><table class="tbl"><thead><tr><th>模块 / 工作项</th><th>工作内容与交付物</th><th class="num">预计人天</th><th>投入角色</th><th>备注与边界</th></tr></thead><tbody>${items.map(i=>`<tr><td><span class="muted">${esc(i.module||'未分组')}</span><br><b>${esc(i.name)}</b></td><td class="workload-prose">${esc(i.description||'—')}</td><td class="num">${i.days==null?'待评估':esc(i.days)}</td><td>${esc(i.role||'其他')}</td><td class="workload-prose">${esc(i.note||'—')}</td></tr>`).join('')}</tbody></table></div>`;
}
function viewWorkload(p){
 const w=currentWorkload(p.id),buttons=`<button class="btn btn-sm" data-action="workload-template">下载清单模板</button><button class="btn btn-sm btn-primary" data-action="edit-workload" data-id="${esc(p.id)}" ${p.closed?'disabled data-record-readonly="true"':''}>${w.items?.length?'编辑清单 / 导入':'补充清单'}</button>`;
 let h=`<div class="section-h workload-heading"><h3>工作量清单</h3><div class="spacer"></div>${buttons}</div>`;
 if(w.loading)return h+'<p class="workload-empty" role="status">正在读取项目清单…</p>';
 if(w.error)return h+`<p class="form-error" role="alert">${esc(w.error)}</p><button class="btn" data-action="reload-workload" data-id="${esc(p.id)}">重新读取清单</button>`;
 const totals=workloadTotals(w.items),original=workloadTotals(w.baseline?.items),mismatch=totals.total!=null&&totals.total!==p.estDays;
 if(!w.items?.length)h+=w.attachments?.length?'<div class="workload-empty"><h4>原文件已保存，明细待整理</h4><p>可在下方下载已保存的原文件。工作项和人天尚未录入，可通过“补充清单”手工填写或导入模板；不影响项目计划和工时维护。</p></div>':'<div class="workload-empty"><h4>工作量清单待补充</h4><p>项目已建立，可继续安排计划、填报工时。拿到售前确认的清单后，在这里上传原始文件并整理明细。</p></div>';
 else{
  h+=`<dl class="workload-totals"><div><dt>原始清单（首次登记）</dt><dd>${workloadDays(original.total)}</dd></div><div><dt>当前清单合计</dt><dd>${workloadDays(totals.total)}</dd></div><div><dt>项目当前预计</dt><dd>${workloadDays(p.estDays)}</dd></div></dl>`;
  if(totals.missing)h+=`<p class="workload-reconcile-note">${totals.missing} 项人天待评估，已填 ${totals.known} 人天。补齐后可核对项目预计人天。</p>`;
  else if(mismatch)h+=`<div class="workload-reconcile"><p>清单合计 <strong>${totals.total} 人天</strong>，项目当前预计 <strong>${workloadDays(p.estDays)}</strong>。请核对范围后确认是否调整。</p><button class="btn" data-action="edit-workload-estimate" data-id="${esc(p.id)}" ${p.closed?'disabled data-record-readonly="true"':''}>核对并调整预计人天</button></div>`;
  else h+='<p class="muted workload-reconcile-note">清单合计与项目预计人天一致。</p>';
  h+=`<div class="section-h"><h4>当前确认清单 · ${w.items.length} 项</h4><div class="spacer"></div><button class="btn btn-sm" data-action="export-workload" data-id="${esc(p.id)}">导出 Excel</button></div>`+workloadTable(w.items);
 }
 h+=`<div class="section-h"><h4>原始文件</h4><span class="muted">每次上传均保留，可下载核对</span></div><div class="workload-files">${(w.attachments||[]).map(a=>`<button class="btn btn-sm" data-action="download-workload-file" data-id="${esc(p.id)}" data-pid="${esc(a.id)}">${esc(a.name)} <span class="muted">${Math.max(1,Math.round(a.size/1024))} KB</span></button>`).join('')||'<p class="muted">尚未上传原始文件，可通过“补充清单 / 编辑清单”添加。</p>'}</div>`;
 if(w.baseline)h+=`<details class="workload-record"><summary>原始清单（首次登记） · ${esc(workloadTime(w.baseline.at,true))} · ${esc(w.baseline.actor?.name||'')}</summary><p class="muted">保留首次登记的工作量，后续调整不覆盖这份记录。</p>${workloadTable(w.baseline.items)}</details>`;
 h+='<div class="section-h"><h4>变更记录</h4></div>';
 h+=(w.history||[]).slice().reverse().map(e=>`<details class="workload-record"><summary>${esc(e.reason||(e.items?.length?'首次登记清单':'首次保存原文件'))}<span class="muted">${esc(workloadTime(e.at))} · ${esc(e.actor?.name||'')} · ${workloadDays(workloadTotals(e.items).total)}</span></summary>${workloadTable(e.items,'本次仅补充原始文件，暂无明细')}</details>`).join('')||'<p class="muted">暂无变更记录。首次保存后保留原始清单，以后调整需说明原因。</p>';
 if(p.closed)h+='<p class="muted">项目已关闭，清单只供查看与导出。</p>';
 return h;
}
function downloadWorkloadExcel(items=[],template=false,name='工作量清单'){
 if(!window.WorkloadExcel)throw new Error('Excel 组件未加载，请刷新重试。');
 const bytes=window.WorkloadExcel.write({items},{template});workloadDownload(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),template?'工作量清单导入模板.xlsx':name.replace(/[\\/:*?"<>|]/g,'_')+'_工作量清单.xlsx');
}
function workloadDownload(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
async function downloadWorkloadFile(id,fileId){
 try{const epoch=workloadEpoch,a=workloadCache.get(id)?.attachments?.find(a=>a.id===fileId);if(!a)throw new Error('请重新读取清单后下载。');const response=await fetch(workloadEndpoint(id)+'/attachments/'+encodeURIComponent(fileId),{headers:{Authorization:'Bearer '+authToken}});if(!response.ok){let data;try{data=await response.json();}catch(_){}throw new Error(data?.error||'文件下载失败');}const blob=await response.blob();if(epoch===workloadEpoch)workloadDownload(blob,a.name);}catch(e){toast(e.message);}
}
function workloadComparable(items){return (items||[]).map(i=>({id:i.id,module:i.module||'',name:i.name||'',description:i.description||'',days:i.days??null,role:i.role||'其他',note:i.note||''}));}
function validateWorkloadDraft(items){
 if(items.length>200)throw new Error('清单最多 200 项，请拆分后整理。');const ids=new Set();
 items.forEach((i,n)=>{const label='第 '+(n+1)+' 项：';if(!i.name?.trim())throw new Error(label+'请填写工作项名称。');if(!i.id||!/^[A-Za-z0-9_-]{1,120}$/.test(i.id)||ids.has(i.id))throw new Error(label+'清单编号重复，请重新导入。');ids.add(i.id);for(const [key,max] of Object.entries(WORKLOAD_TEXT_LIMITS)){if(typeof (i[key]??'')!=='string'||(i[key]||'').length>max||/[\u0000]/.test(i[key]||''))throw new Error(label+({module:'模块',name:'工作项',description:'工作说明',note:'备注'}[key])+'最多 '+max+' 字，且不能含空字符。');}if(i.days!=null&&(!Number.isFinite(i.days)||i.days<0||!Number.isSafeInteger(Math.round(i.days*10000))||Math.abs(i.days*10000-Math.round(i.days*10000))>1e-7))throw new Error(label+'人天须为非负数字，最多 4 位小数；未评估请留空。');if(!WORKLOAD_ROLES.includes(i.role))throw new Error(label+'请选择 PM、开发、实施或其他投入角色。');});
 return items;
}
function readWorkloadFile(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,size:file.size,mime:file.type||'application/octet-stream',base64:String(reader.result).split(',')[1]});reader.onerror=()=>reject(new Error('读取文件失败，请重新选择。'));reader.onabort=()=>reject(new Error('文件读取已中断，请重新选择。'));reader.readAsDataURL(file);});}
async function openWorkloadEditor(id){
 const p=projectById(id);if(!p||p.closed)return;
 let source=await loadWorkload(id,true);if(!source||source.error)return;
 let rows=workloadComparable(source.items),attachment=null,pendingImport=null,formRef,blocked=false,busy=false,fileMessage='';
 const readRows=()=>{for(const el of formRef.querySelectorAll('[data-workload-field]')){const row=rows.find(r=>r.id===el.dataset.rowId);if(row)row[el.dataset.workloadField]=el.dataset.workloadField==='days'?(el.value===''?null:Number(el.value)):el.value.trim();}return rows;};
 const status=(message,error=true)=>{const el=document.getElementById('workloadEditorStatus');el.textContent=message;el.hidden=!message;el.className=error?'form-error workload-feedback-error':'workload-feedback';if(message&&error){el.scrollIntoView({block:'nearest'});el.focus();toast(message);}};
 const updateTotal=()=>{readRows();const t=workloadTotals(rows);document.getElementById('workloadDraftTotal').textContent=rows.length+' 项 · '+(!rows.length?'尚未录入明细':t.total==null?'已填 '+t.known+' 人天，'+t.missing+' 项待评估':'合计 '+t.total+' 人天');};
 const renderRows=()=>{
  document.getElementById('workloadEditorRows').innerHTML=rows.map((r,n)=>{
   const input=(k,label,type='text',wide=false)=>`<div class="field ${wide?'workload-editor-wide':''}"><label for="wl-${esc(r.id)}-${k}">${label}</label>${type==='textarea'?`<textarea rows="2" maxlength="${WORKLOAD_TEXT_LIMITS[k]}" id="wl-${esc(r.id)}-${k}" data-row-id="${esc(r.id)}" data-workload-field="${k}">${esc(r[k])}</textarea>`:`<input type="${type}" ${type==='number'?'min="0" step="0.0001"':`maxlength="${WORKLOAD_TEXT_LIMITS[k]}"`} id="wl-${esc(r.id)}-${k}" data-row-id="${esc(r.id)}" data-workload-field="${k}" value="${esc(r[k])}">`}</div>`;
   return `<fieldset class="workload-edit-row"><legend>工作项 ${n+1}</legend><div class="workload-edit-heading"><span class="muted">${r.id&&source.items.some(x=>x.id===r.id)?'已录工作项':'新增工作项'}</span><button type="button" class="btn btn-ghost btn-sm" data-wl-remove="${esc(r.id)}" aria-label="移除工作项 ${n+1}">移除</button></div><div class="workload-editor-grid">${input('module','模块 / 分类')}${input('name','工作项名称')}${input('description','工作内容与交付物','textarea',true)}${input('days','预计人天','number')}<div class="field"><label for="wl-${esc(r.id)}-role">投入角色</label><select id="wl-${esc(r.id)}-role" data-row-id="${esc(r.id)}" data-workload-field="role">${WORKLOAD_ROLES.map(v=>`<option ${r.role===v?'selected':''}>${v}</option>`).join('')}</select></div>${input('note','备注与边界','textarea',true)}</div></fieldset>`;
  }).join('')||'<p class="workload-empty">可以先上传原始清单文件，再逐项整理工作量；也可直接添加明细或导入模板。</p>';updateTotal();
 };
 openModal({title:'工作量清单 · '+p.name,wide:true,fields:[field('reason',source.updatedAt?'本次变更原因（修改时必填）':'交接说明（选填）','textarea')],onReady:form=>{
  formRef=form;form.closest('.modal').classList.add('workload-modal');form.closest('.modal').style.maxWidth='960px';
  const shell=document.createElement('div');shell.innerHTML=`<p class="plan-intro">补充售前确认的工作范围与预计人天。首次保存的明细作为原始清单保留；本次保存不会自动调整项目预计人天。</p><div class="plan-tools"><button type="button" class="btn btn-sm" data-wl-tool="template">下载 Excel 模板</button><button type="button" class="btn btn-sm" data-wl-tool="import">导入 Excel 明细</button><button type="button" class="btn btn-sm" data-wl-tool="attachment">上传原始清单</button><button type="button" class="btn btn-sm" data-wl-tool="export">下载当前草稿</button></div><input type="file" id="workloadExcelFile" accept=".xlsx" hidden><input type="file" id="workloadSourceFile" accept=".xlsx,.xls,.pdf,.docx,.doc,.png,.jpg,.jpeg" hidden><p id="workloadFileLabel" class="muted workload-file-help">选择文件后会显示识别结果，确认保存后才上传。支持 Excel、Word、PDF、图片，最大 5 MB。</p><div id="workloadSelectedFile" class="workload-selected-file" tabindex="-1" aria-live="polite" hidden></div><div id="workloadImportPreview" class="plan-import-preview" hidden></div><p id="workloadEditorStatus" role="status" tabindex="-1" hidden></p><div class="section-h"><h4>当前清单明细</h4><span class="muted" id="workloadDraftTotal"></span></div><div id="workloadEditorRows"></div><button type="button" class="btn" data-wl-tool="add">添加工作项</button><p class="muted workload-edit-help">人天未评估请留空，明确为零可填 0。角色指交付投入，销售投入不计入。</p>`;form.prepend(shell);
  const labelFile=()=>{
   const card=document.getElementById('workloadSelectedFile');card.hidden=!attachment;
   card.innerHTML=attachment?`<strong>已选择原文件 · 未保存</strong><p class="workload-file-name">${esc(attachment.name)} <span class="muted">${Math.max(1,Math.round(attachment.size/1024))} KB</span></p><p>${esc(fileMessage||'点击保存后，原文件将保存在当前项目中，之后可以下载核对。')}</p><div class="plan-tools">${pendingImport?'<button type="button" class="btn btn-sm" data-wl-tool="file-only">仅保留原文件</button>':'<button type="button" class="btn btn-sm btn-primary" data-wl-tool="save">保存原文件及清单</button>'}<button type="button" class="btn btn-sm btn-ghost" data-wl-tool="remove-file">移除本次文件</button></div>`:'';
   document.getElementById('msave').textContent=attachment?'保存原文件及清单':'保存工作量清单';
  };
  const revealFile=()=>{const card=document.getElementById('workloadSelectedFile');card.scrollIntoView({block:'nearest'});card.focus();};
  const showImport=(imported,savedFile)=>{
   const totals=workloadTotals(imported);pendingImport={rows:imported,attachment:savedFile};fileMessage=`已识别 ${imported.length} 个工作项。请核对下方明细，再选择应用明细或仅保留原文件。`;labelFile();
   const preview=document.getElementById('workloadImportPreview');preview.hidden=false;preview.innerHTML=`<h4>已识别清单，请核对</h4><p>文件：${esc(savedFile.name)}</p><p>将用这 ${imported.length} 项替换编辑中的清单，${totals.total==null?'已填 '+totals.known+' 人天，'+totals.missing+' 项待评估':'合计 '+totals.total+' 人天'}。应用到草稿后仍需保存；原始版本和变更记录继续保留。</p>${workloadTable(imported,'Excel 明细为空，应用后将清空当前草稿。')}<div class="plan-tools"><button type="button" class="btn btn-primary" data-wl-tool="apply-import">应用明细到草稿</button><button type="button" class="btn" data-wl-tool="file-only">仅保留原文件</button></div>`;preview.scrollIntoView({block:'nearest'});preview.querySelector('button').focus();status('');toast('已读取 '+imported.length+' 项，请核对预览。');
  };
  form.beforeClose=()=>{
   if(busy){toast('文件正在读取，请完成后再关闭。');return false;}
   return true;
  };
  form.guardSnapshot=()=>({items:workloadComparable(readRows()),attachment,pendingImport});
  form.addEventListener('input',e=>{if(e.target.dataset.workloadField==='days')updateTotal();});
  form.addEventListener('click',async e=>{
   const remove=e.target.closest('[data-wl-remove]'),button=e.target.closest('[data-wl-tool]');if(!remove&&!button)return;if(saving||busy){status('正在处理，请稍候。');return;}
   const action=button?.dataset.wlTool;status('');try{
    if(remove){readRows();rows=rows.filter(r=>r.id!==remove.dataset.wlRemove);renderRows();return;}
    if(action==='add'){readRows();if(rows.length>=200)throw new Error('最多 200 个工作项。');rows.push({id:uid(),module:'',name:'',description:'',days:null,role:'其他',note:''});renderRows();document.getElementById('workloadEditorRows').lastElementChild.querySelector('input').focus();}
    if(action==='template')downloadWorkloadExcel([],true);
    if(action==='export'){readRows();downloadWorkloadExcel(rows,false,p.name);}
    if(action==='import')document.getElementById('workloadExcelFile').click();
    if(action==='attachment')document.getElementById('workloadSourceFile').click();
    if(action==='file-only'||action==='cancel-import'){pendingImport=null;document.getElementById('workloadImportPreview').hidden=true;fileMessage='本次仅保留原文件，清单明细保持原样。请点击保存。';labelFile();revealFile();}
    if(action==='remove-file'){attachment=null;pendingImport=null;fileMessage='';document.getElementById('workloadImportPreview').hidden=true;labelFile();toast('本次文件已移除，已保存的原文件不受影响。');}
    if(action==='save'){form.requestSubmit();return;}
    if(action==='apply-import'&&pendingImport){rows=pendingImport.rows;attachment=pendingImport.attachment;pendingImport=null;document.getElementById('workloadImportPreview').hidden=true;fileMessage='明细已应用到编辑草稿。点击保存后，明细和原文件一并保存。';labelFile();renderRows();revealFile();toast('明细已应用，请点击保存原文件及清单。');}
   }catch(err){status(err.message);}
  });
  for(const type of ['Excel','Source'])document.getElementById('workload'+type+'File').onchange=async e=>{
   const file=e.target.files[0];if(!file)return;if(saving||busy)return;busy=true;pendingImport=null;document.getElementById('workloadImportPreview').hidden=true;document.getElementById('msave').disabled=true;status('正在读取 '+file.name+'…',false);
   try{
    if(file.size>5*1024*1024)throw new Error('文件不能超过 5 MB。');if(!file.size)throw new Error('文件内容为空，请重新选择。');if(!/\.(xlsx|xls|pdf|docx|doc|png|jpe?g)$/i.test(file.name))throw new Error('请选择 Excel、Word、PDF 或图片。');
    if(type==='Excel'&&!/\.xlsx$/i.test(file.name))throw new Error('导入明细请选择 .xlsx 文件。');
    const savedFile=await readWorkloadFile(file);if(!form.isConnected)return;
    attachment=savedFile;fileMessage='正在检查文件内容…';labelFile();
    if(/\.xlsx$/i.test(file.name)){
     try{
      if(!window.WorkloadExcel)throw new Error('Excel 读取组件未加载，请刷新后重试。');
      const parsed=await window.WorkloadExcel.read(await file.arrayBuffer());if(!form.isConnected)return;
      const imported=parsed.items.map(i=>({...i,id:i.id||uid(),module:i.module||'',description:i.description||'',note:i.note||''}));validateWorkloadDraft(imported);showImport(imported,savedFile);
     }catch(err){
      if(!form.isConnected)return;fileMessage='原文件已选好，尚未生成清单明细。'+err.message+' 可以先保存原文件，再按模板整理或手工补充明细。';labelFile();status('明细未能自动识别，原文件仍可保存。',false);revealFile();toast('原文件已选择；明细未识别，请查看说明。');
     }
    }else{
     fileMessage=file.name.toLowerCase().endsWith('.xls')?'已选择 Excel 原文件。旧版 .xls 需另存为 .xlsx 后才能尝试导入明细；现在可以先保存原文件。':'原文件已选好。此格式作为附件保留，不会自动生成工作项；明细可手工补充或通过 Excel 导入。点击保存后可在项目中下载原文件。';labelFile();status('文件已读取，尚未保存到项目。',false);revealFile();toast('原文件已选择，请点击保存原文件及清单。');
    }
   }catch(err){status(err.message);}finally{busy=false;e.target.value='';if(form.isConnected){document.getElementById('msave').disabled=blocked;labelFile();}}
  };
  renderRows();document.getElementById('msave').textContent='保存工作量清单';
 },onSubmit:async data=>{
  if(blocked)throw new Error('请先下载当前草稿，取消后重新读取清单核对；不要重复提交。');if(busy)throw new Error('请等待文件读取完成。');if(pendingImport)throw new Error('请先确认或取消导入预览。');
  readRows();validateWorkloadDraft(rows);const changed=JSON.stringify(workloadComparable(rows))!==JSON.stringify(workloadComparable(source.items));
  if((data.reason||'').length>2000)throw new Error('原因最多 2000 字。');
  if(!changed&&!attachment){toast('清单没有变更。');return true;}
  if(source.updatedAt&&(changed||attachment)&&!data.reason.trim())throw new Error('请填写本次变更原因。');
  saving=true;let acknowledged=false;document.getElementById('msave').disabled=true;status('正在保存并回读核对…',false);
  try{
   const written=await apiJSON(workloadEndpoint(id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:source.version,items:rows,reason:data.reason, ...(attachment?{attachment}:{})})});
   acknowledged=true;const got=await apiJSON(workloadEndpoint(id));if(got.version!==written.version||JSON.stringify(workloadComparable(got.items))!==JSON.stringify(workloadComparable(rows)))throw new Error('保存后回读结果已变化，请核对后继续。');
   workloadReads.set(id,(workloadReads.get(id)||0)+1);workloadCache.set(id,got);setNotice('success',attachment?('原文件“'+attachment.name+'”已保存，可在项目的“原始文件”中下载。'+(rows.length?'清单明细已回读确认。':'尚未录入清单明细，可稍后补充。')):'工作量清单已保存并回读确认；项目预计人天保持原值，可在清单内核对调整。');projectSection='workload';render();return true;
  }catch(e){blocked=acknowledged||![400,413].includes(e.status);status(e.message+(blocked?' 当前草稿保留，请下载后取消并重新读取核对。':' 请修改后重新保存。'));throw e;}finally{saving=false;document.getElementById('msave').disabled=blocked;render();}
 }});
}
async function reconcileWorkload(id){
 const p=projectById(id),w=await loadWorkload(id,true);if(!p||p.closed||!w)return;const t=workloadTotals(w.items);if(t.total==null){toast('请先补齐清单人天。');return;}if(t.total===p.estDays){toast('清单与项目预计人天一致。');return;}
 let blocked=false;
 openModal({title:'核对项目预计人天',fields:[field('reason','确认调整原因','textarea',{required:true})],onReady:form=>{const note=document.createElement('p');note.className='workload-reconcile-note';note.textContent='项目当前预计 '+workloadDays(p.estDays)+' → 清单合计 '+t.total+' 人天。确认后更新顶部预计人天，并登记评估调整记录。';form.prepend(note);document.getElementById('msave').textContent='确认调整预计人天';},onSubmit:async data=>{
  if(blocked)throw new Error('请取消后重新读取，核对是否已经完成调整。');saving=true;document.getElementById('msave').disabled=true;
  try{const result=await apiJSON(workloadEndpoint(id)+'/reconcile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:w.version,projectVersion:p._version,reason:data.reason})});await refreshFromAPI();projectHistory={};const current=projectById(id);if(current?.estDays!==t.total)throw new Error('项目预计人天尚未通过回读确认。');setNotice(result.warning||result.auditPending?'info':'success',result.warning||(result.auditPending?'项目预计人天已更新，审计记录需核对，请勿重复提交。':'项目预计人天已按清单更新，调整原因已记录。'));return true;}catch(e){blocked=true;throw e;}finally{saving=false;document.getElementById('msave').disabled=blocked;render();}
 }});
}
function handleWorkloadAction(action,id,fileId){
 if(action==='reload-workload'){loadWorkload(id,true);return true;}
 if(action==='edit-workload'){openWorkloadEditor(id).catch(e=>toast(e.message));return true;}
 if(action==='edit-workload-estimate'){reconcileWorkload(id).catch(e=>toast(e.message));return true;}
 if(action==='download-workload-file'){downloadWorkloadFile(id,fileId);return true;}
 if(action==='workload-template'){try{downloadWorkloadExcel([],true);}catch(e){toast(e.message);}return true;}
 if(action==='export-workload'){try{downloadWorkloadExcel(workloadCache.get(id)?.items||[],false,projectById(id)?.name||'项目');}catch(e){toast(e.message);}return true;}
 return false;
}
