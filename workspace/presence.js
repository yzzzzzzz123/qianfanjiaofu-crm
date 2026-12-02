import { appUrl } from './app-url.js';
import { publicMemberName } from './auth.js';
import { icon } from './icons.js';

const states = {active:'使用中', idle:'空闲', background:'后台'};
const shanghaiTime = new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
});

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function memberRow(member) {
  const row = element('article','live-member');
  const status = Object.hasOwn(states,member.status) ? member.status : 'background';
  const name = publicMemberName(member.name);
  const avatar = element('span','live-avatar '+status,name.slice(-2));
  avatar.setAttribute('aria-hidden','true');
  avatar.append(element('i',''));
  const body = element('div','live-member-body');
  const title = element('div','live-member-name');
  title.append(element('b','',name),element('span','',member.role === 'owner' ? '管理员' : '项目经理'));
  const page = member.page + (member.tab_count>1 ? ' · '+member.tab_count+' 个页面' : '');
  body.append(title,element('p','',page));
  row.append(avatar,body,element('span','live-state '+status,states[status]));
  return row;
}

function onlineViewer() {
  const widget = document.getElementById('developer-live');
  const summary = widget.querySelector('summary');
  const count = widget.querySelector('[data-live-count]');
  const active = widget.querySelector('[data-live-active]');
  const time = widget.querySelector('time');
  const list = widget.querySelector('.developer-live-list');
  widget.querySelector('[data-live-chevron]').innerHTML = icon('chevron-down');
  widget.hidden = false;

  function render(data, failed = false) {
    widget.classList.toggle('disconnected',failed);
    count.textContent = failed ? '连接中断' : data ? data.online_count+' 人在线' : '连接中';
    active.textContent = data ? data.active_count+' 人使用中' : '';
    time.dateTime = data?.updated_at || '';
    time.textContent = data ? '更新于 '+shanghaiTime.format(new Date(data.updated_at))+' · ' : '';
    const empty = failed ? '暂时无法更新，正在自动重连' : data ? '当前没有在线成员' : '正在读取在线状态…';
    list.replaceChildren(...(data?.members.length ? data.members.map(memberRow) : [element('p','live-empty',empty)]));
  }
  render();
  return {widget,summary,render};
}

export function startPresence(session, currentPage) {
  if (globalThis.__deliveryOfflineURL || (!session.developer && session.mode !== 'dingtalk')) return;
  const viewer = session.developer ? onlineViewer() : null;
  const endpoint = appUrl(viewer ? 'api/developer/presence' : 'api/auth/presence');
  let tabId = viewer ? '' : crypto.randomUUID();
  let lastActivity = Date.now(), controller, suspended = false, forbidden = false;
  const payload = (leave = false) => ({
    tab_id:tabId, page:currentPage(), visible:!document.hidden,
    idle_ms:Math.min(86400000,Math.max(0,Date.now()-lastActivity)), ...(leave && {leave:true})
  });
  const post = body => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

  async function refresh() {
    if (suspended || forbidden || controller || (viewer && document.hidden)) return;
    const pending = new AbortController();
    controller = pending;
    const timeout = setTimeout(()=>pending.abort(),10000);
    try {
      const response = await fetch(endpoint,{
        ...(viewer ? {} : post(payload())), signal:pending.signal, cache:'no-store', credentials:'same-origin'
      });
      if (suspended || controller!==pending) return;
      if ([401,403].includes(response.status)) {
        forbidden = true;
        clearInterval(timer);
        if (viewer) viewer.widget.hidden = true;
        return;
      }
      if (!response.ok) throw new Error('在线状态暂不可用');
      if (viewer) {
        const data = await response.json();
        if (!suspended && controller===pending) viewer.render(data);
      }
    } catch {
      if (!suspended && controller===pending) viewer?.render(null,true);
    } finally {
      clearTimeout(timeout);
      if (controller===pending) controller = null;
    }
  }
  const timer = setInterval(refresh,15000);
  if (viewer) {
    const {widget,summary} = viewer;
    widget.addEventListener('toggle',()=>{if(widget.open) void refresh();});
    document.addEventListener('click',event=>{
      if (!widget.contains(event.target)) widget.open = false;
    });
    widget.addEventListener('keydown',event=>{
      if (event.key !== 'Escape' || !widget.open) return;
      event.preventDefault();
      widget.open = false;
      summary.focus();
    });
  } else {
    const activity = () => {
      const wasIdle = Date.now()-lastActivity>=120000;
      lastActivity = Date.now();
      if (wasIdle) void refresh();
    };
    for (const event of ['pointerdown','pointermove','keydown','scroll','touchstart']) {
      document.addEventListener(event,activity,{passive:true,capture:true});
    }
    window.addEventListener('hashchange',refresh);
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden) lastActivity = Date.now();
    void refresh();
  });
  window.addEventListener('pagehide',()=>{
    suspended = true;
    controller?.abort();
    controller = null;
    if (!viewer && !forbidden) void fetch(endpoint,{
      ...post(payload(true)), credentials:'same-origin', keepalive:true
    }).catch(()=>{});
  });
  window.addEventListener('pageshow',event=>{
    if (!event.persisted) return;
    suspended = false;
    if (!viewer) tabId = crypto.randomUUID();
    lastActivity = Date.now();
    void refresh();
  });
  void refresh();
}
