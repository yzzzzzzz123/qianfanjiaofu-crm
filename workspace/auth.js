import { appUrl } from './app-url.js';

const projectOnlyPeople=new Set(['陈星星']);
export const isProjectOnlyPerson=name=>projectOnlyPeople.has(String(name ?? '').trim());
export const isProjectPeoplePage=page=>['projects','activities','milestones'].includes(page);
export const publicMemberName=name=>isProjectOnlyPerson(name)?'历史成员':name;
export function publicOwnerNames(value) {
  const names=String(value ?? '').split(/[、，,；;\n]+/).map(name=>name.trim()).filter(Boolean);
  return names.some(isProjectOnlyPerson)?names.filter(name=>!isProjectOnlyPerson(name)).join('、'):value;
}

// Local copy of DingTalk JSAPI 3.0.12 (MIT). The package and distribution URL
// are recorded in dingtalk-sdk-NOTICE.txt. Runtime requests stay on this origin.
const sdkPath = appUrl('workspace/dingtalk-sdk-3.0.12.js');
const sdkIntegrity = 'sha256-2bZro9Bxa9qe4haThtTzSFKyH8DyhsCT6vSjob1DSM4=';
const signedOutKey = 'qianfanjiaofu.signed-out';
const pendingGates = new WeakMap();
let sdkPromise;
let signedOutHere = false;

function markSignedOut(value) {
  signedOutHere = value;
  try {
    if (value) sessionStorage.setItem(signedOutKey, '1');
    else sessionStorage.removeItem(signedOutKey);
  } catch {
    // Embedded browsers can disable storage. History state survives a reload
    // of the same entry and contains only this boolean.
    try { history.replaceState({...history.state, [signedOutKey]:value}, ''); } catch {}
  }
}
function explicitlySignedOut() {
  try { return signedOutHere || sessionStorage.getItem(signedOutKey) === '1'; }
  catch { return signedOutHere || history.state?.[signedOutKey] === true; }
}

const viewEventKey = 'delivery.view.changed:' + appUrl();
let restartingView = false;

function restartWorkspace() {
  if (restartingView) return;
  restartingView = true;
  document.getElementById('frame').hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const section=location.hash.match(/^#\/(minutes|workhours|weekly|payments|ops|projects|activities|team|milestones|comms|risks|customerIssues)(?:[/?]|$)/)?.[1];
  const week=section==='weekly'?new URLSearchParams(location.hash.split('?')[1]).get('week'):null;
  const query=week?'?'+new URLSearchParams({week}):'';
  history.replaceState(history.state, '', appUrl() + location.search + '#/' + (section || 'overview')+query);
  location.reload();
}

export const weeklyChangeKey='delivery-weekly-change:'+(globalThis.location?.pathname || '');
export let weeklyChanges=null;
try {if(typeof window!=='undefined')weeklyChanges=new BroadcastChannel(weeklyChangeKey);} catch { /* Storage events cover browsers without broadcast channels. */ }
export async function workspaceFetch(session, path, options = {}) {
  const headers = new Headers(options.headers);
  if (session?.developer) headers.set('X-Delivery-View',session.developer.activeId);
  const response = await fetch(appUrl(path),{...options,headers});
  if (response.status === 409 && (await response.clone().json().catch(()=>null))?.code === 'VIEW_CHANGED') {
    restartWorkspace();
    throw new LoginError('业务身份已切换，正在重新读取工作台。');
  }
  if(response.ok && ['POST','PUT','PATCH','DELETE'].includes(options.method) && path.startsWith('api/workspace/')) {
    if(weeklyChanges)weeklyChanges.postMessage('updated');
    else try {localStorage.setItem(weeklyChangeKey,crypto.randomUUID());} catch { /* Re-read on next visit if storage is unavailable. */ }
  }
  return response;
}

export function watchDeveloperView() {
  window.addEventListener('storage', event => {
    if (event.key === viewEventKey) restartWorkspace();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) restartWorkspace();
  });
}

export async function switchView(session, targetId) {
  await authRequest('api/auth/switch',{targetId},session);
  try { localStorage.setItem(viewEventKey,crypto.randomUUID()); } catch { /* Stale requests are checked by the server. */ }
  restartWorkspace();
}

async function authRequest(path, body, session) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await workspaceFetch(session,path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {Accept:'application/json'} : {'Content-Type':'application/json', Accept:'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials:'same-origin', cache:'no-store', redirect:'error',
      signal:controller.signal
    });
    if (!response.ok) {
      const messages = {
        400:'登录请求未完成，请重新获取钉钉授权。',
        401:'钉钉授权已失效，请重新登录。',
        403:'当前账号未获访问权限，或登录凭证已过期。请重试；如仍无法进入，请联系管理员核对授权。',
        429:'登录请求过于频繁，请稍后重试。',
        502:'钉钉暂时未能完成身份核验，请稍后重试。',
        503:'钉钉免登配置或服务尚未就绪，请联系管理员。'
      };
      throw new LoginError(messages[response.status] || '登录服务暂不可用，请稍后重试。');
    }
    if (response.status === 204) return null;
    return await response.json();
  } catch (e) {
    if (e instanceof LoginError) throw e;
    throw new LoginError(controller.signal.aborted ? '登录服务响应超时，请重试。' : '无法读取登录服务，请检查网络后重试。');
  } finally {
    clearTimeout(timer);
  }
}
class LoginError extends Error {}
function validSession(session) {
  if (!session || !['local','dingtalk'].includes(session.mode) || typeof session.authenticated !== 'boolean') {
    throw new LoginError('登录状态无法识别，请重新检查。');
  }
  if (session.authenticated && (!session.user || !['owner','pm'].includes(session.user.role) || !session.user.name)) {
    throw new LoginError('当前会话缺少可用的工作台身份，请联系管理员。');
  }
  return session;
}
async function readSession() {
  return validSession(await authRequest('api/auth/session'));
}
function hasAuthMethod(dd) {
  return typeof dd?.requestAuthCode === 'function' || typeof dd?.runtime?.permission?.requestAuthCode === 'function';
}
function loadSdk() {
  if (hasAuthMethod(window.dd)) return Promise.resolve(window.dd);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve,reject) => {
    const script = document.createElement('script');
    const fail = () => {
      script.remove();
      reject(new LoginError('钉钉登录组件未加载，请重新尝试。'));
    };
    const timer = setTimeout(fail, 10000);
    script.async = true;
    script.src = sdkPath;
    script.integrity = sdkIntegrity;
    script.referrerPolicy = 'no-referrer';
    script.onload = () => { clearTimeout(timer); if (hasAuthMethod(window.dd)) resolve(window.dd); else fail(); };
    script.onerror = () => { clearTimeout(timer); fail(); };
    document.head.append(script);
  }).catch(error => { sdkPromise = undefined; throw error; });
  return sdkPromise;
}

async function requestCode(session) {
  if (!session.corpId || !session.clientId) throw new LoginError('企业或应用标识尚未配置，请联系管理员。');
  const dd = await loadSdk();
  return new Promise((resolve,reject) => {
    let settled = false, requested = false;
    const finish = (error,code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(code);
    };
    const fail = () => finish(new LoginError('钉钉未完成授权，请确认当前企业后重试。'));
    const timer = setTimeout(() => finish(new LoginError('钉钉客户端响应超时，请重新授权。')), 18000);
    const success = result => {
      if (typeof result?.code !== 'string' || !result.code.trim() || result.code.length > 2048) {
        fail();return;
      }
      finish(null,result.code);
    };
    const invoke = () => {
      if (settled || requested) return;
      requested = true;
      try {
        const returned = typeof dd.requestAuthCode === 'function'
          ? dd.requestAuthCode({clientId:session.clientId,corpId:session.corpId,success,fail})
          : dd.runtime.permission.requestAuthCode({corpId:session.corpId,onSuccess:success,onFail:fail});
        // Some bridge versions provide both callbacks and a Promise.
        if (typeof returned?.then === 'function') returned.then(result=>{ if (result?.code) success(result); },fail);
      } catch { fail(); }
    };
    try {
      dd.error?.(fail);
      if (typeof dd.ready === 'function') dd.ready(invoke);
      else invoke();
    } catch { fail(); }
  });
}

function loginPanel(root, {heading,message,busy=false,error=false,primary,secondary,fallback}) {
  root.hidden = false;
  root.classList.add('auth-viewport');
  root.innerHTML = '<section class="auth-panel" aria-labelledby="auth-heading"><div class="auth-brand"><div class="auth-wordmark"><img alt="千帆创科"></div><span>交付 CRM</span></div><div class="auth-eyebrow">千帆创科 · 交付管理工作区</div><h1 id="auth-heading"></h1><p class="auth-message"></p><div class="auth-actions"></div><p class="auth-footnote">企业身份由服务端核验 · 按岗位分配业务权限</p></section>';
  root.querySelector('img').src = appUrl('workspace/brand.png');
  root.querySelector('h1').textContent = heading;
  const text = root.querySelector('.auth-message');
  text.textContent = message;
  text.setAttribute('role',error?'alert':'status');
  if (busy) root.querySelector('section').setAttribute('aria-busy','true');
  if (error) text.classList.add('auth-error');
  const actions = root.querySelector('.auth-actions');
  for (const [variant,action] of [['primary',primary],['secondary',fallback],['recheck',secondary]]) {
    if (!action) continue;
    const el = document.createElement(action.url ? 'a' : 'button');
    el.className = 'auth-' + variant;
    el.textContent = action.text;
    if (action.url) el.href = action.url;
    else {el.type = 'button'; el.addEventListener('click',action.run);}
    actions.append(el);
  }
}
function gate(root) {
  const native = /DingTalk/i.test(navigator.userAgent);
  const url = new URL(location.href);
  const errors = {expired:'本次钉钉登录已过期，请重新扫码登录。',cancelled:'本次钉钉授权已取消，可以重新登录。',
    denied:'当前钉钉成员未获访问权限，请确认企业账号或联系管理员。',unavailable:'钉钉暂时未完成身份核验，请稍后重新登录。'};
  let callbackError = errors[url.searchParams.get('login_error')] || '';
  if (url.searchParams.has('login_error')) {
    url.searchParams.delete('login_error');
    history.replaceState(history.state,'',url.pathname+url.search+url.hash);
  }
  function browserLogin() {
    location.assign(appUrl('api/auth/dingtalk/start') + '?next=' + encodeURIComponent(location.hash || '#/overview'));
  }
  return new Promise(resolve => {
    let busy = false;
    function done(session) {
      markSignedOut(false);
      root.replaceChildren();
      root.hidden = true;
      resolve(session);
    }
    function show(errorMessage='') {
      const signedOut = explicitlySignedOut();
      const heading = signedOut ? '已退出交付工作台' : '使用钉钉进入工作空间';
      const message = errorMessage || '使用企业钉钉身份登录，访问您获授权的项目与交付数据。';
      loginPanel(root,{heading,message,error:!!errorMessage,
        primary:native?{text:signedOut?'重新登录':'钉钉免登',run:()=>check('login')}:{text:'钉钉扫码登录',run:browserLogin},
        fallback:native?{text:'使用钉钉授权登录',run:browserLogin}:undefined,
        secondary:{text:'重新检查登录状态',run:()=>check('check')}});
    }
    async function check(action) {
      if (busy) return;
      busy=true;
      loginPanel(root,{heading:'千帆交付 CRM',message:'正在检查登录状态…',busy:true});
      try {
        // Always fetch a fresh server challenge before obtaining a one-use code.
        let session = await readSession();
        if (session.authenticated) { done(session);return; }
        if (session.mode !== 'dingtalk') throw new LoginError('工作台身份尚未就绪，请重新检查。');
        const automatic = action === 'initial' && !explicitlySignedOut() && !callbackError;
        if (native && (automatic || action === 'login')) {
          loginPanel(root,{heading:'正在登录千帆交付 CRM',message:'等待钉钉客户端确认企业身份…',busy:true});
          const code = await requestCode(session);
          await authRequest('api/auth/dingtalk',{code});
          session = await readSession();
          if (!session.authenticated) throw new LoginError('登录会话尚未建立，请允许本站使用 Cookie 后重试。');
          done(session);
        } else {show(callbackError);callbackError='';}
      } catch (error) {
        show(error instanceof LoginError ? error.message : '登录暂未完成，请重试。');
      } finally { busy=false; }
    }
    check('initial');
  });
}
export function ensureSession(root) {
  if (pendingGates.has(root)) return pendingGates.get(root);
  const pending = gate(root).finally(()=>pendingGates.delete(root));
  pendingGates.set(root,pending);
  return pending;
}
export async function logout() {
  await authRequest('api/auth/logout',{});
  markSignedOut(true);
}
