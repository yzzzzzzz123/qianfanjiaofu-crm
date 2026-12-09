import { workspaceFetch } from './auth.js';
import {openForm,field,option,href} from './records.js';
import {customerSectionNav} from './customer.js';

const apiPath = 'api/workspace/minutes';
const pageSize = 20;
const badge=(label,tone)=>'<span class="rec-badge rec-'+tone+'">'+label+'</span>';

function dingUrl(value, login = false) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const hostAllowed = login ? url.hostname === 'login.dingtalk.com' :
      url.hostname === 'dingtalk.com' || url.hostname.endsWith('.dingtalk.com');
    return hostAllowed ? url.href : '';
  } catch { return ''; }
}

function showRecord(row,ctx,trigger) {
  if (document.querySelector('dialog[open]')) return;
  const esc = ctx.escapeHtml;
  const meta = [row.date,row.ownerName].filter(Boolean).map(esc).join(' · ');
  const fields = [['纪要摘要',row.summary],['关键词',row.keywords],['待办事项',row.todos]]
    .filter(([,value]) => typeof value === 'string' && value.trim())
    .map(([label,value]) => '<dt>'+label+'</dt><dd>'+esc(value)+'</dd>').join('');
  const pending = [['summary','纪要摘要'],['keywords','关键词'],['todos','待办事项']]
    .filter(([key])=>row.pendingArtifacts?.includes(key)).map(([,label])=>label);
  const url = dingUrl(row.url);
  const link = url ? '<a class="rec-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">打开钉钉原文 '+ctx.icon('arrow-up-right',13)+'</a>' : '';
  const project=ctx.route.query.get('project');
  const projectLink=row.communicationId?'<a class="rec-link" href="'+esc(href('comms',row.communicationId,{from:'minutes',...(project && {project})}))+'">查看关联的项目沟通</a>':
    row.linked?'<span>已关联项目沟通</span>':row.recordVersion && ctx.data.projects.length?
      '<button type="button" class="rec-btn" data-act="link" data-id="'+esc(row.sourceId)+'" data-record="'+esc(row.id)+'">关联项目</button>':'';
  const dialog=document.createElement('dialog');
  dialog.className='rec-dialog minute-detail';
  dialog.setAttribute('aria-labelledby','minute-detail-title');
  dialog.innerHTML='<header><div><h2 id="minute-detail-title">'+esc(row.title || '未命名听记')+'</h2><p>'+meta+'</p></div>'+
    '<form method="dialog"><button class="rec-close" aria-label="关闭听记详情">'+ctx.icon('x')+'</button></form></header>'+
    '<div class="minute-content">'+(fields ? '<dl>'+fields+'</dl>' : pending.length?'':'<p>暂无纪要内容</p>')+
    (pending.length?'<p class="minute-pending">待补齐 · '+pending.join('、')+'</p>':'')+'</div>'+
    (link || projectLink?'<footer class="minute-links">'+link+projectLink+'</footer>':'');
  trigger.closest('.minute-page').append(dialog);
  dialog.addEventListener('close',()=>{
    dialog.remove();
    if (trigger.isConnected && !document.querySelector('dialog[open]')) trigger.focus();
  },{once:true});
  dialog.showModal();
}

function connectionPanel(data,ctx) {
  const esc=ctx.escapeHtml, member=data.member;
  if (member.role === 'owner') return '';
  if (!data.pending && data.sources.some(source=>source.ownerId===member.id && source.status==='connected')) {
    return '<div class="minute-auth-actions"><button type="button" class="rec-btn" data-act="authorize">连接其他组织</button></div>';
  }
  const actions=data.pending?'<div class="minute-auth-actions"><button type="button" class="rec-btn rec-primary" data-act="copy">复制授权链接</button>'+
    '<button type="button" class="minute-text-btn" data-act="cancel" aria-label="取消本次钉钉授权">取消</button></div>':
    '<button type="button" class="rec-btn rec-primary" data-act="authorize">连接钉钉账号</button>';
  return '<section class="rec-panel minute-connections" aria-label="个人听记账号"><div class="minute-panel-head"><div>'+
    '<h2>'+esc(member.name)+'的听记账号</h2><p>'+ (data.pending?'请把授权链接转发给账号本人，由本人在钉钉选择要连接的组织并确认。':
      '连接本人的钉钉账号后可在这里查看已收录的听记。')+'</p></div>'+
    actions+'</div></section>';
}

function recordsPanel(data,ctx) {
  const esc=ctx.escapeHtml;
  const options=data.members.filter(member=>member.role==='pm').map(member=>option(member.id,'',member.name)).join('');
  const owner=data.member.role==='owner'?'<label>所属成员<select name="owner" aria-label="筛选听记所属成员"><option value="">全部成员</option>'+options+'</select></label>':'';
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  return '<div class="minute-totals" role="group" aria-label="按状态筛选">'+
    [['all','听记总数'],['unlinked','待关联项目'],['pending','内容待补齐']].map(([key,label])=>
      '<button type="button" data-act="view" data-id="'+key+'" aria-pressed="false"><span>'+label+'</span><strong>0</strong></button>').join('')+'</div>'+
    '<section class="rec-panel minute-list" aria-label="听记记录"><div class="minute-panel-head"><h2>听记记录</h2></div>'+
    '<form class="minute-tools"><label>搜索听记<input type="search" name="q" placeholder="标题或关键词" autocomplete="off"></label>'+owner+
    '<fieldset><legend>发生日期</legend><div><input type="date" name="from" aria-label="开始日期" max="'+esc(today)+'">'+
    '<span>至</span><input type="date" name="to" aria-label="结束日期" max="'+esc(today)+'"></div></fieldset>'+
    '<div class="minute-tool-actions"><button type="submit" class="rec-btn rec-primary">查询</button>'+
    '<button type="button" class="rec-btn" data-act="reset">重置</button></div></form><div class="minute-results"></div></section>';
}

function listHtml(records,page,ctx) {
  const esc=ctx.escapeHtml,total=records.length;
  const pages=Math.max(1,Math.ceil(total/pageSize)),position=page;
  const limit=position*pageSize;
  const list=total?'<table class="rec-table minute-table"><thead><tr><th scope="col">听记与发生日期</th><th scope="col">项目关联</th><th scope="col">内容状态</th><th scope="col">操作</th></tr></thead><tbody>'+
    records.slice(limit-pageSize,limit).map((row,i)=>{
      const details='data-act="detail" data-id="'+(limit-pageSize+i)+'"';
      const meta=[row.ownerName,row.date].filter(Boolean).map(esc).join(' · ');
      const pending=row.pendingArtifacts?.length;
      const hasContent=[row.summary,row.keywords,row.todos].some(value=>value?.trim());
      return '<tr class="minute-record"><td class="minute-record-main"><button type="button" class="rec-edit-row minute-title" '+details+'>'+esc(row.title || '未命名听记')+'</button>'+
        '<small class="rec-secondary">'+meta+'</small></td><td>'+ (row.linked?badge('已关联','green'):badge('待关联','gray'))+'</td>'+
        '<td>'+(pending?badge('待补齐','amber'):hasContent?badge('已收录','green'):badge('暂无纪要','gray'))+'</td>'+
        '<td class="minute-row-actions"><button type="button" class="rec-edit-row" '+details+'>查看详情</button>'+
        (row.deleteVersion?' <button type="button" class="rec-edit-row" data-act="delete" data-id="'+(limit-pageSize+i)+'">删除</button>':'')+'</td></tr>';
    }).join('')+'</tbody></table>':
    '<div class="rec-empty">'+ctx.icon('microphone',24)+'<strong>没有符合条件的听记</strong></div>';
  return list+'<div class="rec-paging"><span>共 '+total+' 条听记</span>'+
    (pages>1?'<nav aria-label="听记分页"><button type="button" class="rec-pagebtn" data-act="prev"'+
      (position<=1?' disabled':'')+'>上一页</button><span>'+position+' / '+pages+'</span><button type="button" class="rec-pagebtn" data-act="next"'+(position>=pages?' disabled':'')+'>下一页</button></nav>':'')+'</div>';
}

export function renderMinutes(ctx) {
  const project=ctx.route.query.get('project');
  ctx.root.innerHTML='<div class="rec-page minute-page"><header class="rec-head"><h1>钉钉听记</h1></header>'+
    customerSectionNav('minutes',project)+
    '<div class="minute-message" role="status" aria-live="polite" hidden></div><div class="minute-workspace"></div></div>';
  const root=ctx.root.querySelector('.minute-page'),content=root.querySelector('.minute-workspace');
  const message=root.querySelector('.minute-message');
  let data,filters={},view='all',shown=[],page=1,busy=false,checking=false,version=0,pollTimer;

  function status(text,error=false) {
    message.hidden=!text;
    message.textContent=text;
    message.classList.toggle('minute-error',error);
  }
  async function request(path,body) {
    const options={cache:'no-store',credentials:'same-origin'};
    if (body!==undefined) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const res=await workspaceFetch(ctx.session,path,options);
    if (body===undefined && res.status===401 && root.isConnected) {
      location.reload();
      throw new Error('正在更新登录状态');
    }
    const result=await res.json();
    if (!res.ok) throw Object.assign(new Error(result.error || '听记服务暂时无法读取'),{status:res.status});
    return result;
  }
  function paint() {
    content.innerHTML=connectionPanel(data,ctx)+recordsPanel(data,ctx);
    const form=content.querySelector('.minute-tools');
    for (const [name,value] of Object.entries(filters)) {
      const field=form.elements.namedItem(name);
      if (field) field.value=value;
    }
    paintList();
  }
  function paintList() {
    const {q='',owner='',from='',to=''}=filters;
    const keyword=q.trim().toLocaleLowerCase();
    const matched=data.records.filter(row=>(!owner || row.ownerId===owner) &&
      (!(from || to) || !!row.date && (!from || row.date>=from) && (!to || row.date<=to)) &&
      (!keyword || [row.title,row.keywords].some(text=>text?.toLocaleLowerCase().includes(keyword))));
    const groups={all:matched,unlinked:matched.filter(row=>!row.linked),pending:matched.filter(row=>row.pendingArtifacts?.length)};
    for (const button of content.querySelectorAll('[data-act="view"]')) {
      button.setAttribute('aria-pressed',String(button.dataset.id===view));
      button.querySelector('strong').textContent=groups[button.dataset.id].length;
    }
    shown=groups[view];
    page=Math.min(page,Math.max(1,Math.ceil(shown.length/pageSize)));
    content.querySelector('.minute-results').innerHTML=listHtml(shown,page,ctx);
  }
  function applyFilters(form) {
    const value=Object.fromEntries(new FormData(form));
    const start=form.elements.from;
    start.setCustomValidity(value.from && value.to && value.from>value.to?'开始日期不能晚于结束日期':'');
    if (!form.reportValidity()) return;
    filters=value;
    page=1;
    paintList();
  }
  function scheduleCheck(delay=8000) {
    clearTimeout(pollTimer);
    if (!root.isConnected || !data?.pending || busy || checking) return;
    const remaining=Date.parse(data.pending.expiresAt)-Date.now();
    if (!Number.isFinite(remaining)) return;
    pollTimer=setTimeout(checkAuthorization,Math.max(0,Math.min(delay,remaining)));
  }
  async function checkAuthorization() {
    const pending=data?.pending;
    if (!root.isConnected || !pending || busy || checking) return;
    if (Date.parse(pending.expiresAt)<=Date.now()) {
      status('授权链接已到期，可以重新发起。',true);
      await load();
      return;
    }
    checking=true;
    let delay=8000;
    try {
      const result=await request(apiPath+'/poll',{flowId:pending.flowId});
      if (!root.isConnected || busy || data?.pending?.flowId!==pending.flowId) return;
      if (result.status==='connected') {
        status('钉钉授权已核验。');
        await load();
      }
    } catch(err) {
      if (!root.isConnected || busy || data?.pending?.flowId!==pending.flowId) return;
      if (err.status!==409) status(err.message,true);
      if (!err.status || err.status>=500) delay=30000;
      if ([400,401,403,404,410].includes(err.status)) await load();
    } finally {
      checking=false;
      scheduleCheck(delay);
    }
  }
  async function load() {
    const sequence=++version;
    content.setAttribute('aria-busy','true');
    content.innerHTML='<p class="rec-empty">正在读取听记…</p>';
    try {
      const result=await request(apiPath);
      if (!root.isConnected || sequence!==version) return;
      if (!result.member?.id || !Array.isArray(result.records) || !Array.isArray(result.sources) || !Array.isArray(result.members)) {
        throw new Error('听记服务返回的账号信息不完整');
      }
      data=result;
      paint();
      scheduleCheck();
    } catch(err) {
      if (!root.isConnected || sequence!==version) return;
      data=null;
      content.innerHTML='<div class="rec-panel rec-empty"><strong role="alert">'+ctx.escapeHtml(err.message)+'</strong>'+
        '<button type="button" class="rec-btn" data-act="retry">重新读取</button></div>';
    } finally {
      if (sequence===version) content.removeAttribute('aria-busy');
    }
  }
  root.addEventListener('input',event=>{
    if (event.target.matches('.minute-tools input[type="date"]')) event.target.form.elements.from.setCustomValidity('');
  });
  root.addEventListener('change',event=>{
    if (event.target.matches('.minute-tools select[name="owner"]') && !busy) applyFilters(event.target.form);
  });
  root.addEventListener('submit',event=>{
    if (!event.target.matches('.minute-tools')) return;
    event.preventDefault();
    if (!busy) applyFilters(event.target);
  });
  root.addEventListener('click',async event=>{
    const button=event.target.closest('button[data-act]');
    if (!button || busy) return;
    const action=button.dataset.act;
    if (action==='retry') {status('');await load();return;}
    if (action==='prev' || action==='next') {
      page+=action==='prev'?-1:1;
      paintList();
      const next=root.querySelector('[data-act="'+action+'"]:not(:disabled)') || root.querySelector('.minute-title');
      next?.focus();
      return;
    }
    if (!data) return;
    if (action==='view' || action==='reset') {
      if (action==='reset') {
        const form=button.form;
        form.reset();
        form.elements.from.setCustomValidity('');
        filters={};
      }
      view=action==='view'?button.dataset.id:'all';
      page=1;
      paintList();
      return;
    }
    if (action==='detail') {
      const row=shown[Number(button.dataset.id)];
      if (row) showRecord(row,ctx,button);
      return;
    }
    if (action==='copy') {
      const url=dingUrl(data.pending?.url,true);
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        status('已复制钉钉官方授权链接，可以转发给账号本人。');
      } catch {
        status('无法写入剪贴板，请检查浏览器的剪贴板权限。',true);
      }
      return;
    }
    if(action==='link') {
      const row=data.records.find(r=>r.sourceId===button.dataset.id && r.id===button.dataset.record && r.ownerId===data.member.id);
      if(!row?.recordVersion || row.linked)return;
      button.closest('dialog')?.close();
      const projects=ctx.data.projects.filter(p=>!p.closed);
      const labels=projects.map(p=>[p.name,p.client,p.owner].filter(Boolean).join(' · '));
      const choices=projects.map((p,i)=>option(p.id,'',labels.indexOf(labels[i])===labels.lastIndexOf(labels[i])?
        labels[i]:labels[i]+' · '+p.id)).join('');
      const fields='<p class="rec-form-context">'+ctx.escapeHtml(row.title)+' · '+ctx.escapeHtml(row.ownerName)+'</p>'+
        field('关联到哪个项目','<select name="projectId" required>'+option('','','请选择一个项目')+choices+'</select>',true,true)+
        '<p class="rec-form-context">确认后，有权查看该项目的成员可阅读本次听记的摘要、关键词和待办，并看到原文链接。</p>';
      openForm(ctx,{title:'将个人听记关联到项目',fields,submitText:'确认关联',
        submit:values=>request(apiPath+'/link',{version:ctx.data.version,sourceId:row.sourceId,recordId:row.id,
          recordVersion:row.recordVersion,projectId:values.projectId,confirmed:true}),
        after:saved=>ctx.navigate('comms',saved.communicationId,{from:'minutes',project})});
      return;
    }
    let body={};
    if (action==='delete') {
      const row=shown[Number(button.dataset.id)];
      if (!row?.deleteVersion || !window.confirm('从 CRM 删除「'+(row.title || '未命名听记')+'」？后续同步会跳过这条听记。')) return;
      body={sourceId:row.sourceId,recordId:row.id,recordVersion:row.deleteVersion,confirmed:true};
    } else if (action==='cancel') {
      if (!data.pending) return;
      body={flowId:data.pending.flowId};
    } else if (action!=='authorize') return;
    busy=true;
    for (const control of content.querySelectorAll('button,select')) control.disabled=true;
    status('正在处理…');
    try {
      await request(apiPath+'/'+action,body);
      if (!root.isConnected) return;
      if (action==='delete') status('听记已删除。');
      else if (action==='cancel') status('已取消授权请求。');
      else status('');
    } catch(err) {
      if (root.isConnected) status(err.message,true);
    } finally {
      if (root.isConnected) await load();
      busy=false;
      scheduleCheck();
    }
  });
  load();
}
