import {publicMemberName,publicOwnerNames,workspaceFetch} from './auth.js';
import {bindLedgerFilters,ledgerFilters,openForm} from './records.js';
import {renderAdminSettings} from './admin-settings.js';
import {mountPlanning} from './planning.js';
import {peoplePicker} from './people-picker.js';

export async function businessRequest(ctx,path,method='GET',body) {
  const response=await workspaceFetch(ctx.session,'api/workspace/'+path,{method,cache:'no-store',
    ...(body && {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const result=await response.json();
  if (!response.ok) throw new Error(result.error || '读取交付记录失败');
  return result;
}
const control=(title,input)=>'<label class="rec-field"><span>'+title+'</span>'+input+'</label>';
const action=(id,title)=>'<button type="button" class="rec-btn" data-management="'+id+'">'+title+'</button>';
const display=v=>v==null || v===''?'—':v;
const weightsLabels={progress:'进度',cost:'人天',risk:'风险',customer:'客户',business:'商务'};
export function projectDetailFields(ctx,p) {
  const e=ctx.escapeHtml;
  const money=(key,title)=>control(title,'<input type="number" min="0" step=".01" name="'+key+'" value="'+e(p[key]??'')+'">');
  const members=(key,label)=>{
    const selected=p[key] || [];
    const available=new Map((ctx.data.directory || ctx.data.members)
      .filter(m=>m.active!==false || selected.includes(m.id))
      .map(m=>[m.id,{...m,role:m.active===false?'原关联':m.role}]));
    for(const id of selected) if(!available.has(id)) available.set(id,{id,name:id,role:'原关联'});
    return peoplePicker(e,{name:key,label,people:[...available.values()],selected});
  };
  const choices=(name,values,empty)=>'<select name="'+name+'">'+[...new Set(['',...values,p[name] || ''])].map(v=>
    '<option value="'+e(v)+'"'+(v===(p[name]||'')?' selected':'')+'>'+e(v||empty)+'</option>').join('')+'</select>';
  return {
    actualEnd:control('实际完成日期','<input name="actualEnd" type="date" value="'+e(p.actualEnd||'')+'">'),
    priority:control('项目优先级',choices('priority',['高','中','低'],'未填写')),
    business:control('合同手续',choices('contractStatus',['已签','待签','未补签','待核实'],'待补'))+
      money('contract','合同总额（元）')+money('productAmount','产品金额（元）')+money('serviceAmount','开发服务包（元）'),
    developers:members('developerIds','关联开发'),
    sales:members('salesIds','关联销售')
  };
}
export function projectDetailsChanges(values,p) {
  const changes={};
  for(const key of ['actualEnd','priority','contractStatus']) {
    if(Object.hasOwn(values,key) && values[key] !== (p[key] || '')) changes[key]=values[key];
  }
  for(const key of ['contract','productAmount','serviceAmount']) {
    if(!Object.hasOwn(values,key)) continue;
    const next=values[key]===''?null:Number(values[key]);
    if(next!==(p[key]??null)) changes[key]=next;
  }
  for(const key of ['developerIds','salesIds']) {
    if(!Object.hasOwn(values,key)) continue;
    const ids=values[key].toSorted();
    if(JSON.stringify(ids)!==JSON.stringify((p[key]||[]).toSorted())) changes[key]=ids;
  }
  return changes;
}
export function projectActions(ctx,p) {
  const host=ctx.root.querySelector('.rec-actions');
  if (!host || !p) return;
  const request=(command,input)=>businessRequest(ctx,'projects/'+encodeURIComponent(p.id)+'/'+command,'POST',
    {version:ctx.data.version,revision:p.revision,...input});
  function edit(section) {
    const sections=projectDetailFields(ctx,p);
    const title={actualEnd:'修改实际完成日',priority:'设置项目优先级',business:'维护经营资料',developers:'维护关联开发',sales:'维护关联销售'};
    openForm(ctx,{title:title[section],fields:sections[section],submit:values=>{
      const changes=projectDetailsChanges(values,p);
      if (!Object.keys(changes).length) throw new Error('尚未修改资料');
      return request('details',{changes});
    }});
  }
  for(const field of ctx.root.querySelectorAll('[data-project-field]')) {
    const section=field.dataset.projectField;
    if(['developers','sales','business','actualEnd','priority'].includes(section))field.onclick=()=>edit(section);
  }
  const close=host.querySelector('[data-management=close]');
  if (close) close.onclick=()=>openForm(ctx,{title:'关闭项目并留档',submitText:'确认关闭',
    fields:control('关闭类型','<select name="type"><option>终止</option><option>取消</option><option>重复建项</option><option>其他</option></select>')+
    control('关闭日期','<input type="date" name="date" required>')+control('关闭原因','<textarea name="reason" required maxlength="2000"></textarea>'),
    submit:values=>request('close',values),after:()=>ctx.navigate('archive',p.id)});
}
export async function renderArchive(ctx) {
  const e=ctx.escapeHtml,{id,query}=ctx.route;
  const archiveHref=recordId=>'#/archive'+(recordId?'/'+encodeURIComponent(recordId):'')+(query.size?'?'+query.toString():'');
  if (!id) {
    const q=query.get('q')||'',manager=query.get('owner')||'';
    const owners=p=>(p.owner||'').split(/[、，,；;]/).map(s=>s.trim()).filter(Boolean);
    const rows=ctx.data.archived.filter(p=>(!manager || owners(p).includes(manager)) &&
      [p.name,p.client].some(v=>String(v||'').toLowerCase().includes(q.trim().toLowerCase())));
    ctx.root.innerHTML='<div class="rec-page"><header class="rec-head"><div><h1>已关闭项目</h1><p>已关闭项目只读留档。负责人重新打开后，可继续维护并纳入日常统计。</p></div></header>'+
      ledgerFilters(ctx,{placeholder:'搜索已关闭项目 / 客户'})+'<section class="rec-panel">'+
      '<div class="rec-scroll"><table class="rec-table"><thead><tr>'+['项目','客户','关闭类型','原因','关闭日期'].map(label=>'<th scope="col">'+label+'</th>').join('')+
      '</tr></thead><tbody>'+ (rows.length?rows.map(p=>'<tr><td><a class="rec-link" href="'+e(archiveHref(p.id))+'">'+e(p.name)+'</a></td>'+
        [p.client,p.closed.type,p.closed.reason,p.closed.date].map(v=>'<td>'+e(display(v))+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="5">'+(q||manager?'没有符合条件的留档项目':'暂无已关闭项目')+'</td></tr>')+
      '</tbody></table></div></section></div>';
    const form=ctx.root.querySelector('form');
    bindLedgerFilters(form,values=>ctx.navigate('archive','',values));
    return;
  }
  const marker=document.createElement('section'); ctx.root.replaceChildren(marker);marker.textContent='正在读取留档…';
  try {
    const data=await businessRequest(ctx,'archive/'+encodeURIComponent(id));
    if (!marker.isConnected) return;
    const p=data.projects[0];
    const section=(title,rows,keys)=>'<h2>'+title+'</h2>'+(rows.length?'<ul>'+rows.map(row=>'<li>'+keys.map(k=>e(display(k==='owner'?publicOwnerNames(row[k]):k==='memberName'?publicMemberName(row[k]):row[k]))).join(' · ')+'</li>').join('')+'</ul>':'<p>暂无记录</p>');
    marker.className='rec-page';
    marker.innerHTML='<a href="'+e(archiveHref(''))+'" class="rec-link">返回已关闭项目</a><h1>'+e(p.name)+'</h1><article class="rec-panel rec-detail-pad"><p>'+
      e(p.client)+' · '+e(display(publicOwnerNames(p.owner)))+'</p><p>'+e(p.closed.type)+' · '+e(p.closed.date)+' · '+e(p.closed.reason)+'</p>'+
      (ctx.session.user?.role==='owner'?action('reopen','重新打开项目'):'')+
      section('阶段计划',data.milestones,['name','status','dueOn'])+section('分期回款（元）',data.payments,['stage','due','received','receivedDate'])+
      section('运维服务',data.ops,['name','owner','expiresOn'])+section('跟进记录',data.activities,['kind','body'])+
      section('客户沟通',data.comms||[],['date','title','brief'])+section('风险',data.risks||[],['description','level','status'])+
      section('客户问题',data.customerIssues||[],['type','description','confirmedOn'])+
      section('工时明细',data.hours||[],['date','memberName','hours','content'])+
      '<p>累计实际投入 '+e(display(p.actualDays))+' 人天</p>'+
      '<details><summary>查看留档计划</summary><div data-arch-plan></div></details>'+
      '<details><summary>查看售前工作量及原件</summary><div data-arch-workload></div></details></article>';
    for (const part of ['plan','workload']) {
      const host=marker.querySelector('[data-arch-'+part+']');
      host.parentNode.addEventListener('toggle',()=>{
        if (!host.parentNode.open || host.childNodes.length) return;
        mountPlanning({...ctx,data},p,part,host,{readOnly:true});
      });
    }
    const button=marker.querySelector('[data-management=reopen]');
    if (button) button.onclick=()=>openForm(ctx,{title:'重新打开项目',fields:'<p>恢复「'+e(p.name)+'」的日常统计和业务维护。</p>',
      submitText:'确认重新打开',submit:()=>businessRequest(ctx,'projects/'+encodeURIComponent(p.id)+'/reopen','POST',
        {version:data.version,revision:p.revision}),after:()=>ctx.navigate('projects',p.id)});
  } catch(err) {if (marker.isConnected) marker.textContent=err.message;}
}
export function renderSettings(ctx) {
  const {weights,revision}=ctx.data.settings,e=ctx.escapeHtml;
  const owner=ctx.session.user?.role==='owner',defaults={progress:30,cost:20,risk:20,customer:15,business:15};
  ctx.root.innerHTML='<div class="rec-page settings-page"><header class="rec-head"><div><h1>设置</h1><p>成员与统一评分规则</p></div></header>'+
    '<section class="rec-panel rec-detail-pad" data-member-settings><h2>成员</h2>'+
    (owner?'':(ctx.data.directory||ctx.data.members).map(m=>'<p>'+e(m.name)+'　'+e(display(m.role))+(m.active===false?'　已停用':'')+'</p>').join(''))+
    '</section><section class="rec-panel rec-detail-pad"><h2>健康度权重</h2><p>全员使用统一权重，五项合计 100%。</p>'+
    Object.entries(weightsLabels).map(([k,name])=>'<div class="settings-weight"><span>'+name+'</span><meter min="0" max="100" value="'+e(weights[k])+'" aria-label="'+name+'权重">'+e(weights[k])+'%</meter><b>'+e(weights[k])+'%</b></div>').join('')+
    (owner?'<div class="rec-actions">'+action('weights','调整权重')+action('default-weights','恢复默认权重')+'</div>':'')+'</section></div>';
  const host=ctx.root.querySelector('.settings-page');
  const saveWeights=newWeights=>businessRequest(ctx,'settings','PUT',{weights:newWeights,revision});
  if(owner){
    host.querySelector('[data-management=weights]').onclick=()=>openForm(ctx,{title:'调整健康度权重',submitText:'保存统一权重',
      fields:Object.entries(weightsLabels).map(([k,name])=>control(name+'（%）','<input type="number" name="'+k+'" min="0" max="100" step="1" required value="'+e(weights[k])+'">')).join(''),
      submit:values=>saveWeights(Object.fromEntries(Object.entries(values).map(([k,v])=>[k,Number(v)])))});
    host.querySelector('[data-management=default-weights]').onclick=()=>openForm(ctx,{title:'恢复默认权重',submitText:'确认恢复',
      fields:'<p>'+Object.entries(defaults).map(([k,v])=>weightsLabels[k]+' '+v+'%').join('　')+'</p>',submit:()=>saveWeights(defaults)});
    renderAdminSettings(host,ctx);
  }
}
