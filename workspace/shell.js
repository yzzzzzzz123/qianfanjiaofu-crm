import {renderBoardNav,releaseContent} from './board-workspace.js';
import './glasswork.js';
import { icon } from './icons.js';
import {renderWeekly,confirmWeeklyLeave,releaseWeeklyEditor} from './weekly.js';
import { renderMinutes } from './minutes.js';
import {renderCustomer} from './customer.js';
import { renderOverview } from './overview.js';
import {workhourNavigation} from './workhours.js';
import { renderArchive,renderSettings } from './management.js';
import { renderRecords, openProjectForm, openActivityForm } from './records.js';
import {confirmPlanningLeave,hasPlanningDraft,releasePlanningGuard} from './planning.js';
import { ensureSession, isProjectOnlyPerson, isProjectPeoplePage, logout, publicOwnerNames, switchView, watchDeveloperView, workspaceFetch } from './auth.js';
import { startPresence } from './presence.js';

const modules = [
  ['overview','总览','grid'], ['projects','项目','briefcase'], ['workhours','工时填报','clock'], ['weekly','项目周报','book'],
  ['comms','客户沟通','activity'], ['risks','风险','alert'], ['payments','回款','coins'],
  ['ops','运维','shield'], ['archive','已关闭项目','folder'], ['settings','设置','settings']
];
const subpages = [
  ['activities','项目跟进','activity','projects'], ['milestones','阶段计划','stages','projects'],
  ['team','团队投入','users','workhours'], ['minutes','钉钉听记','microphone','comms'],
  ['customerIssues','客户问题与责任','clipboard','comms']
];
const pages = new Map([...modules,...subpages].map(item=>[item[0],item]));
const root = document.getElementById('main');
const frame = document.getElementById('frame');
const searchDialog = document.getElementById('search-dialog');
const searchInput = document.getElementById('search-input');
const media = matchMedia('(max-width:820px)');
let currentData, session, toastTimer, requestSequence = 0, renderedHref='', approvedHashUrl='';
let lastWorkspaceBody, workspaceLoads=0;
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));

function routeUrl(page, id = '', query = {}) {
  const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value != null && value !== ''));
  return '#/' + encodeURIComponent(page) + (id ? '/' + encodeURIComponent(id) : '') + (search.size ? '?' + search.toString() : '');
}
function readRoute() {
  const hash = location.hash.slice(1);
  const split = hash.indexOf('?');
  const path = (split < 0 ? hash : hash.slice(0, split)).split('/').filter(Boolean);
  if (path[0] && !pages.has(path[0])) {
    history.replaceState(history.state, '', routeUrl('overview'));
    return {page:'overview',id:'',query:new URLSearchParams()};
  }
  let id = '';
  try { id = decodeURIComponent(path[1] || ''); } catch { /* invalid deep link shows the list */ }
  const page=path[0] || 'overview',query=new URLSearchParams(split < 0 ? '' : hash.slice(split + 1));
  if(!isProjectPeoplePage(page) && isProjectOnlyPerson(query.get('owner')))query.delete('owner');
  return {page,id,query};
}
function navigate(page, id = '', query = {}) {
  const url = routeUrl(page, id, query);
  if (location.hash === url) render();
  else location.hash = url;
}
function toast(message) {
  const box = document.getElementById('feedback');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
}
function isManager() { return session?.user?.role === 'pm'; }
function context() {
  const route=readRoute();
  const projectPage=isProjectPeoplePage(route.page);
  const projectOwners=rows=>rows?.map(row=>{
    const owner=publicOwnerNames(row.owner);
    return owner===row.owner?row:{...row,owner};
  });
  const visiblePeople=rows=>rows?.filter(row=>!isProjectOnlyPerson(row.name));
  const data=projectPage?currentData:{...currentData,projects:projectOwners(currentData.projects),archived:projectOwners(currentData.archived),
    ops:projectOwners(currentData.ops),members:visiblePeople(currentData.members),directory:visiblePeople(currentData.directory)};
  return {root, data, route, session, navigate, reload, render, toast, icon, escapeHtml,
    openProject: () => openProjectForm(context()), openActivity: (id = '') => openActivityForm(context(), id)};
}
function navState(open = false) {
  const mobile = media.matches;
  frame.classList.toggle('nav-open',mobile && open);
  document.getElementById('scrim').hidden = !mobile || !open;
  document.getElementById('rail').inert = mobile && !open;
}
function renderNav(route) {
  const parent=pages.get(route.page)[3] || route.page;
  const common=['overview','projects','workhours'];
  if (!common.includes(parent)) common[2]=parent;
  const mobile=document.getElementById('mobile-nav');
  mobile.innerHTML=common.map(id=>{
    const [,title,symbol]=pages.get(id);
    return '<a href="'+routeUrl(id)+'" '+(parent===id?'aria-current="page"':'')+'>'+icon(symbol)+'<span>'+title+'</span></a>';
  }).join('')+'<button type="button" aria-controls="rail">'+icon('more')+'<span>更多模块</span></button>';
  mobile.querySelector('button').onclick=()=>navState(true);
  const nav = document.getElementById('navigation');
  renderBoardNav(nav,modules,parent,routeUrl,icon,{
    projects:currentData.projects.length,archive:currentData.archived?.length
  });
}

function renderTeam() {
  const {members, projects} = context().data;
  const known = projects.filter(p => Number.isFinite(p.actualDays));
  const grouped = new Map();
  for (const project of projects) {
    for (const owner of new Set((project.owner || '').split(/[、,，;；\n]/).map(v=>v.trim()).filter(Boolean))) {
      if (!grouped.has(owner)) grouped.set(owner, []);
      grouped.get(owner).push(project);
    }
  }
  const people = new Map(members.map(m => [m.name,m.role]));
  grouped.forEach((_, name) => { if (!people.has(name)) people.set(name,'项目负责人'); });
  const rows = [...people].sort((a,b)=>(grouped.get(b[0])?.length||0)-(grouped.get(a[0])?.length||0)||a[0].localeCompare(b[0],'zh')).map(([name,role]) => {
    const ps = grouped.get(name)||[];
    return '<tr><td><strong>'+escapeHtml(name)+'</strong></td><td>'+escapeHtml(role||'—')+'</td><td>'+
      (ps.length?'<a href="'+escapeHtml(routeUrl('projects','',{owner:name}))+'">'+ps.length+' 个项目</a>':'—')+'</td></tr>';
  }).join('');
  const fmt = n => n.toLocaleString('zh-CN',{maximumFractionDigits:2});
  root.innerHTML = '<h1 class="tool-title">团队投入</h1>'+workhourNavigation('team')+'<div class="tool-grid"><div class="tool-card"><h2>实际投入</h2><strong>'+
    (known.length?fmt(known.reduce((sum,p)=>sum+p.actualDays,0))+' 人天':'尚无记录')+'</strong><p class="tool-info">'+known.length+' 个项目已登记项目级人天</p></div>'+
    '<div class="tool-card"><h2>项目负责人</h2><strong>'+grouped.size+' 人</strong><p class="tool-info">'+projects.length+' 个可见项目</p></div></div>'+
    '<h2 class="section-title">成员与项目</h2><div class="tool-card team-table"><table><thead><tr><th>成员</th><th>业务角色</th><th>负责项目</th></tr></thead><tbody>'+
    (rows||'<tr><td colspan="3">当前没有成员记录</td></tr>')+'</tbody></table></div>';
}
function confirmWorkspaceLeave() { return confirmPlanningLeave() && confirmWeeklyLeave(); }
function render() {
  if (!currentData) return;
  const approved=approvedHashUrl===location.href;approvedHashUrl='';
  if (!approved && !confirmWorkspaceLeave()) {
    if (renderedHref && location.href!==renderedHref) history.replaceState(history.state,'',renderedHref);
    return false;
  }
  releasePlanningGuard();
  releaseWeeklyEditor();
  releaseContent(root);
  globalThis.WorkloadCharts?.hideTooltip();
  renderedHref=location.href;
  const route = readRoute();
  const page = pages.get(route.page);
  renderNav(route);
  document.getElementById('crumb').textContent = route.page === 'projects' && route.id ? '项目详情' : page[1];
  document.title = document.getElementById('crumb').textContent + ' · 千帆交付 CRM';
  if (route.page === 'overview') renderOverview(context());
  else if (route.page === 'weekly') renderWeekly(context());
  else if (route.page === 'minutes') renderMinutes(context());
  else if (['comms','risks','customerIssues'].includes(route.page)) renderCustomer(context());
  else if (route.page === 'archive') renderArchive(context());
  else if (route.page === 'settings') renderSettings(context());
  else if (route.page === 'workhours') {
    const ctx=context();
    import('./workhours.js').then(module=>{if (readRoute().page==='workhours') module.renderWorkhours(ctx);})
      .catch(()=>toast('工时页面加载失败，请刷新重试'));
  }
  else if (route.page === 'team') renderTeam();
  else renderRecords(context());
  return true;
}
function canRefreshProjects() {
  return currentData && !globalThis.__deliveryOfflineURL && !frame.hidden && !document.hidden && readRoute().page==='projects' &&
    !document.querySelector('dialog[open]') && !document.activeElement?.matches('input,textarea,select,[contenteditable=true]') && !hasPlanningDraft();
}
function refreshProjects() {
  if (!workspaceLoads && canRefreshProjects()) void reload({background:true}).catch(()=>{});
}
async function reload({draw=true,background=false}={}) {
  const sequence = ++requestSequence;
  const href=location.href;
  workspaceLoads++;
  try {
    const response=await workspaceFetch(session,'api/workspace',{cache:'no-store',credentials:'same-origin',
      ...(background && {signal:AbortSignal.timeout(8000)})});
    const body=await response.text();
    if (sequence!==requestSequence || (background && (location.href!==href || !canRefreshProjects()))) return;
    if (response.status===401) { currentData=null;releasePlanningGuard();location.reload();return; }
    if (background && response.ok && body===lastWorkspaceBody) return;
    const data=JSON.parse(body);
    if (!response.ok) throw new Error(data.error || '未能读取交付台账');
    currentData=data;
    lastWorkspaceBody=body;
    if (draw) return render();
  } finally {
    workspaceLoads--;
  }
}
function searchResults() {
  const query = searchInput.value.trim().toLowerCase();
  const entries=query?[...modules,...subpages]:modules;
  const targets=entries.map(([page,title,symbol,parent])=>({title,detail:parent?pages.get(parent)[1]:'功能',symbol,href:routeUrl(page)}));
  if (query && currentData) {
    for (const p of currentData.projects) targets.push({title:p.name,detail:p.client+' · '+(publicOwnerNames(p.owner)||'项目详情'),symbol:'briefcase',href:routeUrl('projects',p.id)});
    for (const o of currentData.ops) targets.push({title:o.name||o.client,detail:o.client+' · 运维',symbol:'shield',href:routeUrl('ops','',{q:o.name||o.client})});
  }
  const found = targets.filter(r => (r.title+' '+r.detail).toLowerCase().includes(query)).slice(0,30);
  document.getElementById('results').innerHTML = found.length ? found.map(r =>
    '<a href="'+escapeHtml(r.href)+'">'+icon(r.symbol)+'<span><b>'+escapeHtml(r.title)+'</b><small>'+escapeHtml(r.detail)+'</small></span></a>'
  ).join('') : '<p class="finder-empty">没有找到匹配的记录</p>';
}
function openSearch() {
  if (!currentData || searchDialog.open) return;
  searchInput.value = ''; searchResults(); searchDialog.showModal(); searchInput.focus();
}
document.querySelectorAll('[data-icon]').forEach(el=>{el.innerHTML=icon(el.dataset.icon);});
document.querySelector('.skip').addEventListener('click',event=>{
  event.preventDefault();
  root.focus();
});
document.getElementById('find').addEventListener('click',openSearch);
document.getElementById('close-find').addEventListener('click',()=>searchDialog.close());
searchInput.addEventListener('input',searchResults);
searchDialog.addEventListener('click',e=>{if(e.target===searchDialog||e.target.closest('a'))searchDialog.close();});
searchDialog.addEventListener('keydown',e=>{
  const links=[...document.querySelectorAll('#results a')];
  if(e.key==='Enter' && document.activeElement===searchInput && links.length){e.preventDefault();links[0].click();}
  if(['ArrowDown','ArrowUp'].includes(e.key)&&links.length){
    e.preventDefault();const pos=links.indexOf(document.activeElement);
    links[(pos+(e.key==='ArrowDown'?1:-1)+links.length)%links.length].focus();
  }
});
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){e.preventDefault();openSearch();}
  if(e.key==='Escape'&&frame.classList.contains('nav-open')){navState();document.querySelector('#mobile-nav button')?.focus();}
});
document.getElementById('scrim').addEventListener('click',()=>navState());
media.addEventListener('change',()=>navState());
window.navigation?.addEventListener('navigate',event=>{
  if (!event.hashChange || !event.cancelable) return;
  if (!confirmWorkspaceLeave()) event.preventDefault();
  else approvedHashUrl=event.destination.url;
});
function projectContext(hash) {
  const [path, search = ''] = hash.split('?');
  const query = new URLSearchParams(search);
  query.delete('tab');
  query.sort();
  return path + '?' + query.toString();
}
window.addEventListener('hashchange',()=>{
  const tabs=root.querySelector('.project-section-tabs');
  const listFilter=root.querySelector('.project-index-list')?.dataset.filters;
  // A project URL without a tab shows the default panel, including on history traversal.
  const nextTab=tabs && renderedHref && projectContext(new URL(renderedHref).hash)===projectContext(location.hash);
  const tabTop=nextTab && tabs.getBoundingClientRect().top;
  const focusTab=nextTab && tabs.contains(document.activeElement);
  const paymentLink=readRoute().page==='payments' ? [...root.querySelectorAll('.rec-paging a')].find(a=>a.href===location.href) : null;
  const pager=paymentLink?.closest('[data-page-key]');
  const pagerTop=pager?.getBoundingClientRect().top;
  const focusedPageLink=pager && pager.contains(document.activeElement)?document.activeElement.textContent:null;
  if(render()===false)return;
  navState();
  if(pager) {
    const current=root.querySelector('[data-page-key="'+pager.dataset.pageKey+'"]');
    if(current) {
      if(focusedPageLink) {
        const links=[...current.querySelectorAll('a')];
        (links.find(a=>a.textContent===focusedPageLink) || links[0])?.focus({preventScroll:true});
      }
      window.scrollBy({top:current.getBoundingClientRect().top-pagerTop,behavior:'instant'});
      return;
    }
  }
  if(!nextTab){
    if (listFilter===undefined || root.querySelector('.project-index-list')?.dataset.filters!==listFilter) window.scrollTo(0,0);
    refreshProjects();
    return;
  }

  const currentTabs=root.querySelector('.project-section-tabs');
  const panel=root.querySelector('.project-section-body');
  // Reserve the visible part of the panel while shorter or asynchronous content loads.
  const panelOffset=panel.getBoundingClientRect().top-currentTabs.getBoundingClientRect().top;
  panel.style.minHeight=Math.max(0,window.innerHeight-tabTop-panelOffset)+'px';
  if(focusTab) currentTabs.querySelector('[aria-current]').focus({preventScroll:true});
  window.scrollBy({top:currentTabs.getBoundingClientRect().top-tabTop,behavior:'instant'});
  refreshProjects();
});
document.getElementById('navigation').addEventListener('click',e=>{if(e.target.closest('a'))navState();});
document.getElementById('refresh').addEventListener('click',async()=>{
  try{if (await reload()!==false) toast('数据已刷新');}catch(error){toast(error.message);}
});

function showDeveloperView() {
  const {activeId,targets} = session.developer;
  const control = document.getElementById('developer-view');
  const picker = document.getElementById('view-target');
  for (const target of targets) {
    if (isProjectOnlyPerson(target.name) && target.id!==activeId) continue;
    const role = target.role === 'owner' ? '管理员' : '项目经理';
    picker.add(new Option((isProjectOnlyPerson(target.name)?'项目成员':target.name) + ' · ' + role,target.id));
  }
  picker.value = activeId;
  control.hidden = false;
  watchDeveloperView();
  picker.addEventListener('change',async () => {
    const next = picker.value;
    if (next === activeId) return;
    picker.value = activeId;
    if (!confirmWorkspaceLeave()) return;
    picker.disabled = true;
    frame.inert=true;
    try { await switchView(session,next); }
    catch (err) { frame.inert=false;toast(err.message);picker.disabled=false; }
  });
}

async function start() {
  navState();
  const authRoot = document.getElementById('auth-root');
  try {
    session = await ensureSession(authRoot);
    authRoot.hidden = true;
    frame.hidden = false;
    if (session.developer) {
      showDeveloperView();
      if (session.mode === 'local') {
        const info = document.querySelector('.rail-bottom>div:last-child');
        info.querySelector('b').textContent = isProjectOnlyPerson(session.user.name)?'项目成员':session.user.name;
        info.querySelector('small').textContent = isManager() ? '项目经理' : '管理员';
      }
    }
    if (session.mode==='dingtalk' && session.user) {
      const info=document.querySelector('.rail-bottom>div:last-child');
      info.querySelector('b').textContent=isProjectOnlyPerson(session.user.name)?'项目成员':session.user.name;
      info.querySelector('small').textContent=isManager()?'项目经理':'管理员';
      const signout=document.getElementById('signout');
      signout.hidden=false;
      signout.onclick=async()=>{if(!confirmWorkspaceLeave()) return;
        try{await logout();releasePlanningGuard();location.reload();}catch(err){toast(err.message);}};
    }
    startPresence(session,()=>readRoute().page);
    await reload();
    if (!globalThis.__deliveryOfflineURL) {
      document.addEventListener('visibilitychange',refreshProjects);
      window.addEventListener('focus',refreshProjects);
      window.setInterval(refreshProjects,15000);
    }
  } catch(error) {
    const target=frame.hidden?authRoot:root;
    target.hidden=false;
    target.innerHTML='<div class="shell-message" role="alert"><p>'+escapeHtml(error.message||'工作台暂时不可用')+'</p><button type="button" class="retry">重新读取</button></div>';
    target.querySelector('.retry').onclick=()=>location.reload();
  }
}
start();
