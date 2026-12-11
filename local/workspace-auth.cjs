'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { createNotableAdapter } = require('../app/lib/backend-adapter');
const {overlayRoster}=require('./workspace-admin.cjs');
const {safeLoginNext,browserAuthorizeUrl,browserProfile}=require('./workspace-browser-login.cjs');
const {createPresence}=require('./workspace-presence.cjs');

const sessionSeconds = 7200;
const flowSeconds = 300;
const hash = text => createHash('sha256').update(text).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const fail = (status, message) => Object.assign(new Error(message), { status });
const configError = () => fail(503,'钉钉免登配置未就绪，请联系管理员');
const textId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

function configuredMount(value) {
  if (value === undefined || value === '' || value === '/') return '';
  if (typeof value !== 'string' || value.length > 256 || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(value)) throw configError();
  return value;
}

function cookieScope(mount) {
  // __Host- requires Path=/; mounted apps use independent host-only, secure cookies.
  const prefix = mount ? '__Secure-qfjf_' + hash(mount).slice(0,24) + '_' : '__Host-qfjf_';
  return {session:prefix + 'session',flow:prefix + 'login',path:mount || '/'};
}

function validateRoster(raw) {
  if (!textId(raw?.corpId) || !Array.isArray(raw.members)) throw configError();
  const unions = new Set(), users = new Set(), bindings = new Set();
  for (const m of raw.members) {
    if (!m || !['owner','pm','developer'].includes(m.role) || (!textId(m.unionId) && !textId(m.userId)) ||
        ['unionId','userId'].some(k => m[k] !== undefined && !textId(m[k])) ||
        m.name !== undefined && !textId(m.name) ||
        m.memberId !== undefined && (!textId(m.memberId) || bindings.has(m.memberId)) ||
        m.enabled !== undefined && typeof m.enabled !== 'boolean' ||
        m.projectIds !== undefined && (!Array.isArray(m.projectIds) || m.projectIds.some(id =>
          typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)))) throw configError();
    if (m.unionId && unions.has(m.unionId) || m.userId && users.has(m.userId)) throw configError();
    if (m.unionId) unions.add(m.unionId);
    if (m.userId) users.add(m.userId);
    if (m.memberId) bindings.add(m.memberId);
  }
  // Switching requires a directory-confirmed, named target, independently of whoever is signing in.
  if (raw.members.some(m => m.enabled !== false && m.role === 'developer') &&
      raw.members.some(m => m.enabled !== false && !textId(m.name))) throw configError();
}
function settings(raw, env) {
  validateRoster(raw);
  if (raw.mode !== 'dingtalk' || !textId(raw.appKey) ||
      !textId(raw.appSecret || env.DELIVERY_DINGTALK_APP_SECRET)) throw configError();
  let origin;
  try { origin = new URL(raw.publicOrigin); } catch { throw configError(); }
  if (origin.protocol !== 'https:' || origin.origin !== raw.publicOrigin ||
      ['localhost','127.0.0.1','[::1]'].includes(origin.hostname)) throw configError();
  const basePath = configuredMount(raw.basePath);
  return { ...raw, appSecret:raw.appSecret || env.DELIVERY_DINGTALK_APP_SECRET, host:origin.host,
    basePath, cookies:cookieScope(basePath) };
}

function getCookie(req, name) {
  const found = (req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith(name + '='));
  if (found.length !== 1) return null;
  const value = found[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
function cookie(scope, type, value, seconds) {
  return scope[type] + '=' + value + '; Path=' + scope.path + '; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds;
}
function reply(req,res,status,payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'Content-Length':Buffer.byteLength(data),'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
  res.end(req.method === 'HEAD' ? undefined : data);
}
function loopbackHost(req) {
  const addresses = ['127.0.0.1','::1','::ffff:127.0.0.1'];
  return addresses.includes(req.socket.remoteAddress) && ['127.0.0.1','localhost','[::1]'].some(
    h => req.headers.host === h || req.headers.host === h + ':' + req.socket.localPort);
}
function accountSubject(config, member, profile) {
  const id = member.unionId || (member.name && member.userId ? 'user:' + member.userId : profile.uni);
  return hash(JSON.stringify([config.corpId,id]));
}
function targetId(config, member) {
  return hash(JSON.stringify(['switch',config.corpId,member.userId || member.unionId]));
}
function minutesIdentity(config, member, profile) {
  const identity = {corpId:config.corpId,userId:member.userId || profile?.uid,unionId:member.unionId || profile?.uni};
  const members = member.role === 'owner' ? config.members.filter(m =>
    m.enabled !== false && m.role !== 'developer' && m.name && (m.userId || m.unionId)) : [];
  return {minutesMember:identity,minutesMembers:members.map(m => ({
    subject:accountSubject(config,m),name:m.name,role:m.role
  }))};
}
function overlayDirectory(roster,state) {
  const members=roster.members.map(m=>({...m,accountId:(m.unionId || (m.userId && m.name))?accountSubject(roster,m):''}));
  return overlayRoster({...roster,members},state);
}
function developerView(config, name, subject, activeId, mode, origin) {
  const targets = config.members.filter(m => m.enabled !== false && m.role !== 'developer');
  const effective = activeId ? targets.find(m => targetId(config,m) === activeId)
                             : targets.find(m => m.role === 'owner') || targets[0];
  if (!effective) return null;
  return { mode, origin, name:effective.name, role:effective.role, memberId:effective.memberId,accessVersion:effective.accessVersion,
    ...minutesIdentity(config,effective),
    subject:accountSubject(config,effective), projectIds:effective.projectIds || [],
    developerSubject:subject, developerName:name, developer:{name,activeId:targetId(config,effective),
      targets:targets.map(m => ({id:targetId(config,m),name:m.name,role:m.role}))} };
}
function enterpriseIdentity(config, profile, activeId) {
  const members = config.members.filter(m => m.enabled !== false &&
    (!m.unionId || m.unionId === profile.uni) && (!m.userId || m.userId === profile.uid));
  if (members.length !== 1) return null;
  const login = members[0];
  if (login.role === 'developer') {
    return developerView(config,login.name,accountSubject(config,login,profile),activeId,'dingtalk',config.publicOrigin);
  }
  return { mode:'dingtalk', name:login.name || profile.name || '钉钉成员', role:login.role,accessVersion:login.accessVersion,
    ...minutesIdentity(config,login,profile),
    subject:accountSubject(config,login,profile), projectIds:login.projectIds || [], memberId:login.memberId,
    origin:config.publicOrigin };
}
function sessionInfo(config, actor) {
  return {mode:config ? 'dingtalk' : 'local', authenticated:!!actor,
    user:actor ? {name:actor.name,role:actor.role} : null,
    ...(actor?.developer && {developer:actor.developer}),corpId:config?.corpId || null,clientId:config?.appKey || null};
}
function configFile(projectRoot, env=process.env) {
  const legacy = path.join(projectRoot,'.private','dingtalk-auth.json');
  if (fs.existsSync(legacy) || !(env.DELIVERY_AUTH_MODE === 'dingtalk' || env.NODE_ENV === 'production')) return legacy;
  return path.join(projectRoot,'.private','enterprise','dingtalk-auth.json');
}
async function authBody(req, origin) {
  if (req.headers.origin !== origin || req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    throw fail(403,'请从本应用的钉钉页面登录');
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415,'须使用 JSON 格式');
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({destroyOnReturn:false})) {
    size += part.length;
    if (size > 4096) { req.resume(); throw fail(413,'请求过长'); }
    parts.push(part);
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Report the same client error for malformed input. */ }
  throw fail(400,'请求格式有误');
}

function createWorkspaceAuth(projectRoot, { fetchImpl=global.fetch, now=Date.now, env=process.env, readMemberState=()=>[],
  onLoginFailure=event=>console.warn(JSON.stringify(event)) }={}) {
  function loginFailure(reason,error,profile,corpId) {
    const known=new Set(['corp_mismatch','corp_missing','token_invalid','profile_union_missing','member_lookup_empty',
      'member_identity_mismatch','member_inactive','member_corp_mismatch','member_not_authorized']);
    const event={event:'delivery.login.failure',channel:'browser',reason:known.has(reason)?reason:'upstream_failed'};
    const upstream=error?.details?.upstreamCode;
    if (typeof upstream==='string' && /^[A-Za-z0-9_.-]{1,96}$/.test(upstream)) event.upstreamCode=upstream;
    // Compare verified enterprise identities without logging their identifiers or names.
    if (reason==='member_not_authorized' && textId(corpId) && textId(profile?.uid) && textId(profile?.uni)) {
      event.identityFingerprint=hash(JSON.stringify([corpId,profile.uid,profile.uni]));
    }
    try { onLoginFailure(event); } catch { /* Diagnostics must not change the authentication result. */ }
  }
  const file = configFile(projectRoot,env);
  const sessions = new Map(), flows = new Map(), usedCodes = new Map(), browserFlows = new Map();
  const presence = createPresence(now);
  const previewFile = path.join(projectRoot,'.private','enterprise','dingtalk-auth.json');
  const previews = new Map();
  let lastRoster;
  function previewRoster() {
    let raw;
    try { raw = fs.readFileSync(previewFile,'utf8'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw configError();
      lastRoster = undefined;
      previews.clear();
      return null;
    }
    const fingerprint = hash(raw);
    if (lastRoster?.fingerprint !== fingerprint) {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/,''));
      validateRoster(parsed);
      // Keep only identity metadata. Local previews never initialize a DingTalk client.
      lastRoster = {fingerprint, roster:parsed.members.some(m => m.role === 'developer' && m.enabled !== false)
        ? {corpId:parsed.corpId,members:parsed.members} : null};
      previews.clear();
    }
    return lastRoster.roster;
  }
  let enterpriseRequired = env.DELIVERY_AUTH_MODE === 'dingtalk' || env.NODE_ENV === 'production';
  let cached;
  function config() {
    let contents;
    try { contents = fs.readFileSync(file,'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT' && !enterpriseRequired) return null;
      throw configError();
    }
    enterpriseRequired = true;
    const fingerprint = hash(contents + '\0' + (env.DELIVERY_DINGTALK_APP_SECRET || ''));
    if (cached?.fingerprint === fingerprint) return cached;
    let parsed;
    try { parsed = settings(JSON.parse(contents.replace(/^\uFEFF/,'')), env); } catch { throw configError(); }
    // A role or binding change invalidates existing sessions and outstanding exchanges immediately.
    sessions.clear(); flows.clear(); usedCodes.clear(); browserFlows.clear(); previews.clear(); presence.clear();
    cached = { ...parsed, fingerprint, adapter:createNotableAdapter(parsed,fetchImpl) };
    return cached;
  }
  function purge(map) {
    for (const [key, entry] of map) if (entry.expires <= now()) map.delete(key);
  }
  function remember(map, key, value) {
    purge(map);
    if (map.size >= 4096) throw fail(429,'当前登录请求较多，请稍后重试');
    map.set(key,value);
  }
  function lookup(map, value) {
    if (!value) return null;
    const key = hash(value), entry = map.get(key);
    if (entry && entry.expires > now()) return entry;
    map.delete(key);
    return null;
  }
  async function guard(req,res,matchedBasePath='') {
    try {
      const conf = config();
      const host = req.headers.host;
      const internal = loopbackHost(req);
      const proxy = Object.keys(req.headers).some(k => k === 'forwarded' || k.startsWith('x-forwarded-'));
      const allowedHost = conf ? host === conf.host || (!conf.basePath && internal) : internal && !proxy;
      if (!allowedHost) throw fail(403,'不允许的工作台访问地址');
      if (conf && matchedBasePath !== conf.basePath) throw fail(404,'未找到该工作台地址');
      const route = req.url.split('?')[0];
      const rawRoster = conf || previewRoster();
      const activeRoster=()=>rawRoster?overlayDirectory(rawRoster,readMemberState()):null;
      const allowed=activeRoster();
      const roster = conf ? null : allowed;
      const scope = conf?.cookies || (roster && {session:'qfjf_preview_' + req.socket.localPort +
        '_' + hash(matchedBasePath).slice(0,12),path:matchedBasePath || '/'});
      const session = scope && getCookie(req,scope.session);
      const localOrigin = 'http://' + host;
      let actor = {mode:'local',role:'owner',name:'本机用户',origin:localOrigin};
      const store = conf ? sessions : previews;
      let record = lookup(store,session);
      function setBrowserCookie(value,seconds) {
        res.setHeader('Set-Cookie', conf ? cookie(scope,'session',value,seconds) :
          scope.session + '=' + value + '; Path=' + scope.path + '; HttpOnly; SameSite=Strict; Max-Age=' + seconds);
      }
      function localView(id) {
        return developerView(roster,'本机操作员',hash('local-preview:' + roster.corpId),id,'local',localOrigin);
      }
      if (conf) actor = record ? enterpriseIdentity(allowed,record.profile,record.activeId) : null;
      if (roster) {
        if (record && (!localView(record.activeId) || (record.accessVersion && localView(record.activeId).accessVersion!==record.accessVersion))) {
          previews.delete(hash(session));record=null;
        }
        if (!record && route === '/api/auth/session' && req.method === 'GET') {
          const fresh = token();
          const initial=localView();
          if (!initial) throw fail(403,'没有可用的业务账号');
          record = {expires:now()+sessionSeconds*1000,activeId:initial.developer.activeId,accessVersion:initial.accessVersion};
          remember(previews,hash(fresh),record);
          setBrowserCookie(fresh,sessionSeconds);
        }
        actor = record ? localView(record.activeId) : null;
      }
      if (conf && record && (!actor || record.accessVersion && record.accessVersion!==actor.accessVersion)) {
        sessions.delete(hash(session));actor=null;
      }
      if (actor?.role==='owner' && allowed) actor.directoryAccounts=allowed.members.filter(m=>m.accountId && m.role!=='developer')
        .map(m=>({id:m.accountId,memberId:m.memberId,name:m.name || '',role:m.role,directoryEnabled:m.directoryEnabled,enabled:m.enabled,projectIds:m.projectIds || []}));
      if (actor?.role==='owner' && allowed) actor.legacyIdentities=allowed.members.filter(m=>m.memberId)
        .map(m=>({memberId:m.memberId,userId:m.userId,unionId:m.unionId}));
      function redirect(location) {
        res.writeHead(303,{'Location':location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
        res.end();
      }
      if (route === '/api/auth/dingtalk/start') {
        if (req.method !== 'GET') throw fail(405,'请求方式不正确');
        if (!conf || host !== conf.host) throw fail(403,'请从交付 CRM 正式入口发起钉钉登录');
        if (req.headers.origin && req.headers.origin !== conf.publicOrigin ||
            req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) throw fail(403,'请从交付 CRM 页面发起钉钉登录');
        const params = new URL(req.url,conf.publicOrigin).searchParams;
        if ([...params.keys()].some(k=>k!=='next') || params.getAll('next').length>1) throw fail(400,'登录目标无效');
        const nonce=token(),state=token(),expires=now()+flowSeconds*1000;
        remember(flows,hash(nonce),{expires});
        remember(browserFlows,hash(state),{expires,nonceHash:hash(nonce),next:safeLoginNext(params.get('next'))});
        res.setHeader('Set-Cookie',cookie(scope,'flow',nonce,flowSeconds));
        redirect(browserAuthorizeUrl(conf,state));return null;
      }
      if (route === '/api/auth/dingtalk/callback') {
        if (req.method !== 'GET') throw fail(405,'请求方式不正确');
        if (!conf || host !== conf.host) throw fail(403,'请从交付 CRM 正式入口完成钉钉登录');
        const params=new URL(req.url,conf.publicOrigin).searchParams;
        const state=params.get('state'),nonce=getCookie(req,scope.flow),entry=lookup(browserFlows,state);
        const home=(error,next)=>conf.basePath+'/?login_error='+error+safeLoginNext(next);
        if (params.getAll('state').length!==1 || !entry || !nonce || entry.nonceHash!==hash(nonce) || !lookup(flows,nonce)) {
          redirect(home('expired'));return null;
        }
        browserFlows.delete(hash(state));flows.delete(hash(nonce));
        res.setHeader('Set-Cookie',cookie(scope,'flow','',0));
        try {
          if (params.has('error')) {redirect(home('cancelled',entry.next));return null;}
          const authCodes=params.getAll('authCode'),codes=params.getAll('code');
          const values=[...authCodes,...codes],code=values[0];
          // DingTalk may return both aliases with the same code; duplicate keys or conflicting aliases remain invalid.
          if (authCodes.length>1 || codes.length>1 || !values.length || new Set(values).size!==1 ||
              typeof code!=='string' || !code || code.length>2048 || /\s/.test(code) || lookup(usedCodes,code)) {
            redirect(home('expired',entry.next));return null;
          }
          remember(usedCodes,hash(code),{expires:now()+flowSeconds*1000});
          const profile=await browserProfile(conf,code);
          if (config()!==conf) {redirect(home('expired',entry.next));return null;}
          actor=enterpriseIdentity(activeRoster(),profile);
          if (!actor) {loginFailure('member_not_authorized',null,profile,conf.corpId);redirect(home('denied',entry.next));return null;}
          const fresh=token(),seconds=Math.min(sessionSeconds,profile.seconds);
          remember(sessions,hash(fresh),{profile,expires:now()+seconds*1000,activeId:actor.developer?.activeId,accessVersion:actor.accessVersion});
          if (session) forgetSession(session);
          res.setHeader('Set-Cookie',[cookie(scope,'session',fresh,seconds),cookie(scope,'flow','',0)]);
          redirect(conf.basePath+'/'+entry.next);return null;
        } catch (error) {
          loginFailure(error.loginReason,error);
          redirect(home(error.status===403?'denied':'unavailable',entry.next));return null;
        }
      }
      if (route === '/api/auth/session') {
        if (!['GET','HEAD'].includes(req.method)) throw fail(405,'请求方式不正确');
        if (conf && !actor && req.method === 'GET' && !lookup(flows,getCookie(req,scope.flow))) {
          const nonce = token();
          remember(flows,hash(nonce),{expires:now() + flowSeconds*1000});
          res.setHeader('Set-Cookie',cookie(scope,'flow',nonce,flowSeconds));
        }
        reply(req,res,200,sessionInfo(conf,actor)); return null;
      }
      if (route === '/api/auth/switch' || (actor?.developer && /^\/api\/workspace(?:\/|$)/.test(route))) {
        if (route === '/api/auth/switch' && (!actor?.developer || (conf && host !== conf.host))) {
          throw fail(403,'仅开发者账号可切换成员');
        }
        if (req.headers['x-delivery-view'] !== actor.developer.activeId) {
          reply(req,res,409,{code:'VIEW_CHANGED',error:'当前身份已切换，请刷新工作台'}); return null;
        }
        const viewIsCurrent = () => {
          if (config()!==conf || (!conf && previewRoster()!==rawRoster) || lookup(store,session)!==record) return false;
          const current=activeRoster(),target=current.members.find(m=>m.accountId===actor.subject);
          return Boolean(target?.enabled && actor.accessVersion===target.accessVersion);
        };
        if (route === '/api/auth/switch') {
          if (req.method !== 'POST') throw fail(405,'请求方式不正确');
          const body = await authBody(req,actor.origin);
          if (!viewIsCurrent()) {
            reply(req,res,409,{code:'VIEW_CHANGED',error:'会话已更新，请刷新工作台'}); return null;
          }
          if (Object.keys(body).length !== 1 || !actor.developer.targets.some(t => t.id === body.targetId)) {
            throw fail(403,'该成员未开放切换');
          }
          const next = conf ? enterpriseIdentity(activeRoster(),record.profile,body.targetId) : localView(body.targetId);
          if (!next) throw fail(403,'该成员未开放切换');
          const fresh = token();
          remember(store,hash(fresh),{...record,activeId:body.targetId,accessVersion:next.accessVersion});
          store.delete(hash(session));
          setBrowserCookie(fresh,Math.ceil((record.expires-now())/1000));
          reply(req,res,200,sessionInfo(conf,next)); return null;
        }
        actor.verifyView = viewIsCurrent;
      }
      if (conf && actor && record && !actor.developer) {
        actor.verifyView = () => {
          const active=config()===conf && lookup(store,session)===record && enterpriseIdentity(activeRoster(),record.profile);
          return active && actor.accessVersion===active.accessVersion ? true : false;
        };
      }
      if (route === '/api/auth/presence') {
        if (req.method !== 'POST') throw fail(405,'请求方式不正确');
        if (!actor || !record || !conf) throw fail(401,'请先通过钉钉登录交付工作台');
        const body = await authBody(req,actor.origin);
        // Switching identity leaves the developer session out of member counts.
        if (!actor.developer) {
          if (!actor.verifyView()) throw fail(401,'请先通过钉钉登录交付工作台');
          presence.touch(hash(session),body);
        }
        reply(req,res,200,{ok:true}); return null;
      }
      if (route === '/api/developer/presence') {
        if (req.method !== 'GET') throw fail(405,'请求方式不正确');
        if (!actor || !record) throw fail(401,'请先登录交付工作台');
        if (!actor.developer) throw fail(403,'在线成员仅开发者可查看');
        const data = presence.read(sessionHash=>{
          const entry = sessions.get(sessionHash);
          if (!conf || !entry || entry.expires <= now()) return null;
          const member = enterpriseIdentity(allowed,entry.profile,entry.activeId);
          return member && !member.developer && member.accessVersion===entry.accessVersion ? member : null;
        });
        reply(req,res,200,data); return null;
      }
      if (route === '/api/auth/dingtalk' || route === '/api/auth/logout') {
        if (req.method !== 'POST') throw fail(405,'请求方式不正确');
        if (!conf || host !== conf.host) throw fail(403,'请从已配置的企业应用地址使用钉钉免登');
        const body = await authBody(req,conf.publicOrigin);
        const nonce = getCookie(req,scope.flow);
        if (route.endsWith('/logout')) {
          if (session) forgetSession(session);
          if (nonce) flows.delete(hash(nonce));
          res.setHeader('Set-Cookie',[cookie(scope,'session','',0),cookie(scope,'flow','',0)]);
          reply(req,res,200,sessionInfo(conf,null)); return null;
        }
        if (!lookup(flows,nonce)) throw fail(403,'登录请求已过期，请重新发起免登');
        flows.delete(hash(nonce));
        if (typeof body.code !== 'string' || !body.code || body.code.length > 2048 || /\s/.test(body.code) ||
            Object.keys(body).some(k => k !== 'code')) throw fail(400,'登录授权码无效');
        if (lookup(usedCodes,body.code)) throw fail(403,'本次授权码已经使用，请重新发起免登');
        remember(usedCodes,hash(body.code),{expires:now()+flowSeconds*1000});
        let profile;
        try { profile = await conf.adapter.login(body.code); }
        catch { throw fail(403,'钉钉身份核验未完成，请重新进入应用或联系管理员核对应用权限'); }
        if (config() !== conf) throw fail(409,'应用配置已更新，请重新发起免登');
        actor = enterpriseIdentity(activeRoster(),profile);
        if (!actor) throw fail(403,'当前钉钉成员未获交付工作台授权，请联系管理员');
        const fresh = token();
        remember(sessions,hash(fresh),{profile,expires:now()+sessionSeconds*1000,activeId:actor.developer?.activeId,accessVersion:actor.accessVersion});
        if (session) forgetSession(session);
        res.setHeader('Set-Cookie',[cookie(scope,'session',fresh,sessionSeconds),cookie(scope,'flow','',0)]);
        reply(req,res,200,sessionInfo(conf,actor)); return null;
      }
      const shell = ['GET','HEAD'].includes(req.method) &&
        (route === '/' || route === '/index.html' || /^\/workspace\/[a-z0-9][a-z0-9.-]*\.(js|css|png)$/.test(route));
      if (shell) return actor || { mode:'anonymous' };
      if (!actor) throw fail(401,'请先通过钉钉登录交付工作台');
      if (actor.role === 'pm' && !/^\/api\/workspace(?:\/|$)/.test(route)) throw fail(403,'该资源仅对部门负责人开放');
      return actor;
    } catch (err) {
      reply(req,res,err.status || 503,{error:err.status ? err.message : '钉钉免登暂时不可用'});
      return null;
    }
  }
  function forgetSession(session) {
    const key = hash(session);
    sessions.delete(key);
    presence.drop(key);
  }
  function scheduledMinutesMembers(state=readMemberState()) {
    const conf=config();
    if (!conf) return [];
    return overlayDirectory(conf,state).members.filter(m=>m.enabled && m.role==='pm' && m.name)
      .map(m=>({mode:'dingtalk',role:m.role,name:m.name,subject:m.accountId,accessVersion:m.accessVersion,
        ...minutesIdentity(conf,m)}));
  }
  return {guard,basePath:() => config()?.basePath || '',scheduledMinutesMembers};
}
module.exports = {createWorkspaceAuth,configFile};
