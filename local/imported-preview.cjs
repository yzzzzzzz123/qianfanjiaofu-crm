'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { currentImport, attachmentAllowed, apiResult } = require('./delivery-database.cjs');
const { handleWorkspace, withDb } = require('./workspace-db.cjs');
const { createWorkspaceAuth } = require('./workspace-auth.cjs');
const { createWorkspaceMinutes } = require('./workspace-minutes.cjs');
const { createMinutesProvider } = require('./minutes-provider.cjs');

const assets = new Map([
  ['shell.css', 'text/css'], ['overview.css', 'text/css'], ['records.css', 'text/css'],
  ['shell.js', 'text/javascript'], ['overview.js', 'text/javascript'], ['records.js', 'text/javascript'], ['minutes.js', 'text/javascript'],
  ['icons.js', 'text/javascript'], ['app-url.js', 'text/javascript'], ['brand.png', 'image/png'], ['auth.js','text/javascript'],
  ['presence.js','text/javascript'],
  ['board-vendor.js','text/javascript'], ['board-workspace.js','text/javascript'], ['board-workspace.css','text/css'],
  ['weekly.js','text/javascript'], ['weekly.css','text/css'],
  ['auth.css','text/css'], ['dingtalk-sdk-3.0.12.js','text/javascript'],
  ['glass-theme.css','text/css'], ['glasswork.js','text/javascript'], ['lens.js','text/javascript']
]);

const versionPattern = /^[0-9a-f]{64}$/;
assets.set('project-insights.js','text/javascript');
assets.set('project-insights.css','text/css');
const sharedAssets = new Map([
  ['xlsx.mini.min.js','vendor/xlsx.mini.min.js'],['plan-excel.js','plan-excel.js'],['workload-excel.js','workload-excel.js'],
  ['daily-workload.js','daily-workload.js'],['workload-charts.js','workload-charts.js'],['workload-charts.css','workload-charts.css']
]);
for (const name of ['management.js','admin-settings.js','people-picker.js','workhours.js','workhours-analysis.js','planning.js','stage-dates.js','gantt-controls.js','dashboard.js','customer.js','workhours.css','planning.css','dashboard.css']) {
  assets.set(name,name.endsWith('.css')?'text/css':'text/javascript');
}
const pagePolicy = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
  "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'none'"
].join('; ');

function httpError(status) {
  return Object.assign(new Error('Preview resource unavailable'), { status });
}

function decodeSegment(raw) {
  let segment;
  try { segment = decodeURIComponent(raw); } catch { throw httpError(404); }
  if (!segment || /[\\/:\x00-\x1f\x7f]/.test(segment) || /[. ]$/.test(segment) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)) {
    throw httpError(404);
  }
  return segment;
}

// All callers construct names beneath the real project root. Reject linked or
// junction-backed paths before opening any snapshot, manifest or attachment.
async function openRegular(file) {
  const real = await fs.promises.realpath(file);
  if (path.relative(file, real) !== '') throw httpError(404);
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw httpError(404);
    return { handle, size: stat.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readJson(file) {
  const { handle } = await openRegular(file);
  try { return JSON.parse(await handle.readFile('utf8')); }
  finally { await handle.close(); }
}

async function currentVersion(database, root) {
  const active = currentImport(database);
  if (active !== undefined) {
    if (typeof active !== 'string' || !versionPattern.test(active)) throw httpError(503);
    return active;
  }
  // A pre-database installation with an active private export needs migration.
  // Returning the sample page here would make its real records appear lost.
  try { await fs.promises.lstat(path.join(root, 'current.json')); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  throw httpError(503);
}

function attachmentHeaders(name) {
  const ext = path.extname(name).toLowerCase();
  const fallback = 'download' + (/^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return {
    'Content-Type': ext === '.xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
  };
}

async function resource(project, root, database, requestUrl, mount) {
  const qmark = requestUrl.indexOf('?');
  const url = qmark < 0 ? requestUrl : requestUrl.slice(0, qmark);
  if (url === '/' || url === '/index.html') {
    const page = await openRegular(path.join(project, 'workspace', 'index.html'));
    return { ...page, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': pagePolicy } };
  }
  if (url.startsWith('/workspace/')) {
    const name = url.slice(11);
    if (sharedAssets.has(name)) {
      const asset=await openRegular(path.join(project,'app','public',sharedAssets.get(name)));
      return {...asset,headers:{'Content-Type':name.endsWith('.css')?'text/css':'text/javascript'}};
    }
    if (!assets.has(name)) throw httpError(404);
    const asset = await openRegular(path.join(project, 'workspace', name));
    return { ...asset, headers: { 'Content-Type': assets.get(name) } };
  }
  const api = /^\/api\/imported\/([0-9a-f]{64})(\/.*)$/.exec(url);
  if (api) {
    const params = new URLSearchParams(qmark < 0 ? '' : requestUrl.slice(qmark + 1));
    const value = apiResult(database, api[1], api[2], params);
    if (value === undefined) throw httpError(503);
    if (value === null) throw httpError(404);
    const body = Buffer.from(JSON.stringify(value));
    return { body, size: body.length, headers: { 'Content-Type': 'application/json; charset=utf-8' } };
  }
  if (url === '/reports/' || url === '/source/') {
    const version = await currentVersion(database, root);
    if (!version) throw httpError(404);
    const file = path.join(root, 'versions', version, url === '/source/' ? 'source.html' : 'index.html');
    let opened;
    try { opened = await openRegular(file); }
    catch (error) {
      if (version) throw httpError(503);
      throw error;
    }
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': pagePolicy };
    if (!mount) return { ...opened, headers };
    // Earlier immutable workbook snapshots contain root-relative links generated by the importer.
    try {
      const original = await opened.handle.readFile('utf8');
      const html = original
        .replace(/(<a\b[^<>]*?\bhref=")\/(?="|source\/|imported\/[0-9a-f]{64}\/files\/)/g, '$1' + mount + '/')
        .replace("return '/api/imported/" + version + "/'", "return '" + mount + "/api/imported/" + version + "/'");
      const body = Buffer.from(html);
      return { body, size: body.length, headers };
    } finally {
      await opened.handle.close();
    }
  }

  const [empty, prefix, version, kind, ...raw] = url.split('/');
  if (empty !== '' || prefix !== 'imported' || !versionPattern.test(version || '') || kind !== 'files' || !raw.length) {
    throw httpError(404);
  }
  const parts = raw.map(decodeSegment);
  const versionDir = path.join(root, 'versions', version);
  const relative = parts.join('/');
  const allowed = attachmentAllowed(database, version, relative);
  if (allowed === false) throw httpError(404);
  if (allowed === undefined) {
    // Preserve download links issued by the old file-based importer. A new
    // staged export is visible only after its SQLite transaction commits.
    const metadata = await readJson(path.join(versionDir, 'metadata.json'));
    if (!metadata || Object.hasOwn(metadata, 'storage')) throw httpError(404);
    const listed = await readJson(path.join(versionDir, 'files.json'));
    if (!Array.isArray(listed)) throw httpError(503);
    if (!listed.includes(relative)) throw httpError(404);
  }
  const headers = attachmentHeaders(parts.at(-1));
  const opened = await openRegular(path.join(versionDir, 'files', ...parts));
  return { ...opened, headers };
}

function createPreviewHandler(projectRoot, instance) {
  const project = fs.realpathSync(projectRoot);
  const root = path.join(project, '.private', 'imported');
  const database = path.join(project, '.private', 'data', 'delivery.sqlite3');
  const auth = createWorkspaceAuth(project,{readMemberState:()=>withDb(database,false,require('./workspace-admin.cjs').getRows)});
  const legacy=require('./workspace-legacy.cjs').createWorkspaceLegacy({projectRoot:project,
    readWorkspaceSnapshot:()=>withDb(database,false,require('./workspace-db.cjs').readWorkspace)});
  const minutes = createWorkspaceMinutes({database,withDb,provider:createMinutesProvider({projectRoot:project})});
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    let prefix;
    try { prefix = auth.basePath() || '/qianfanjiaofu-crm'; }
    catch {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: '钉钉免登配置未就绪，请联系管理员' }));
      return;
    }
    const query = req.url.indexOf('?');
    const pathname = query < 0 ? req.url : req.url.slice(0, query);
    const search = query < 0 ? '' : req.url.slice(query);
    const mount = pathname === prefix || pathname.startsWith(prefix + '/') ? prefix : '';
    if (mount) req.url = (pathname.slice(mount.length) || '/') + search;
    const actor = await auth.guard(req, res, mount);
    if (!actor) return;
    if (mount && pathname === mount && ['HEAD', 'GET'].includes(req.method)) {
      res.writeHead(308, { Location: mount + '/' + search }).end();
      return;
    }
    if (/^\/api\/workspace(?:[/?]|$)/.test(req.url)) {
      try { await handleWorkspace(req, res, database, actor, minutes,legacy); }
      catch {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '交付工作台请求失败，请刷新重试' }));
      }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let handle;
    try {
      const result = await resource(project, root, database, req.url, mount);
      handle = result.handle;
      if (res.destroyed) return;
      res.writeHead(200, { ...result.headers, 'Content-Length': result.size,
        ...(instance && {'X-Preview-Instance': instance, 'X-Preview-Pid': String(process.pid)}) });
      if (req.method === 'HEAD') res.end();
      else if (result.body) res.end(result.body);
      else await pipeline(handle.createReadStream(), res);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        const missing = error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP';
        const status = error.status || (missing ? 404 : 503);
        if (req.url.startsWith('/api/')) {
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
          const message = { 400: '分页参数无效', 404: '记录或接口不存在' }[status] || '本机数据库暂时不可用';
          res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: message }));
        } else if (status === 503) {
          res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(req.method === 'HEAD' ? undefined : '本地台账暂时不可用，请核对业务数据库和导入版本。');
        } else {
          res.writeHead(status).end();
        }
      } else if (!res.destroyed) res.destroy();
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
  };
}

module.exports = { createPreviewHandler };
