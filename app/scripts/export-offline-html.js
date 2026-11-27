#!/usr/bin/env node
'use strict';

// Uses freshly generated fictional fixtures only. Never reads .env or live data.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const {buildDataset} = require('./seed-full-demo');
const {createApp} = require('../server');
const {TABLES} = require('../lib/backend-adapter');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const safeScript = text => text.replace(/<\/script/gi, '<\\/script');
const json = value => JSON.stringify(value).replace(/</g, '\\u003c');
function replaceOnce(source, from, to) {
  if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) throw new Error('导出适配点发生变化：'+from.slice(0,80));
  return source.replace(from, () => to);
}
async function build(date) {
  const {state,files,summary} = await buildDataset({date});
  // Any baseline initialization is confined to this in-memory fixture copy.
  const store = {get:()=>structuredClone(state),mutate:fn=>fn(state)};
  const app = createApp({env:{MODE:'demo',READ_ONLY:'true'},store});
  const actor = await app.service.resolveUser({uni:'demo-owner',uid:'',name:'演示负责人'});
  const responses = {}, attachments = {};
  for (const table of Object.values(TABLES)) responses['/api/tables/'+table+'/records'] = {records:await app.service.read(actor,table),hasMore:false};
  responses['/api/settings'] = app.service.settings();
  responses['/api/legacy-sync/status'] = {enabled:true,message:'离线演示不连接钉钉，也不执行旧表同步。'};
  for (const project of state.records[TABLES.projects]) {
    const id = project.id, endpoint = '/api/projects/'+id+'/workload';
    const workload = await app.workload.read(actor,id);
    responses[endpoint] = workload;
    responses['/api/project-history/'+id] = await app.service.history(actor,id);
    responses['/api/audit?projectId='+id] = await app.service.audit(actor,id);
    for (const file of workload.attachments) {
      const bytes = files.get(file.id);
      if (!bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== file.id) throw new Error('虚构附件校验失败');
      attachments[endpoint+'/attachments/'+file.id] = {mime:file.mime,base64:bytes.toString('base64')};
    }
  }
  const payload = {date,fixture:summary.fixture,counts:summary.counts,responses,attachments};
  let html = read('public/index.html');
  html = html.replace('<title>交付项目管理 · 工作台</title>', '<title>交付项目管理 · 离线演示</title>');
  html = html.replace(/<link rel="preload"[^>]+>\n/, '');
  html = html.replace('<meta name="theme-color"', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; font-src data:; img-src data: blob:; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">\n<link rel="icon" href="data:,">\n<meta name="theme-color"');
  const font = fs.readFileSync(path.join(root,'public/fonts/InterVariable.woff2')).toString('base64');
  const sources = ['public/index.html','scripts/offline-demo-runtime.js'];
  html = html.replace(/<link rel="stylesheet" href="\/([^\"]+)"([^>]*)>/g, (_,name,attributes) => {
    sources.push('public/'+name);
    const css = read('public/'+name).replace("url('/fonts/InterVariable.woff2')", "url('data:font/woff2;base64,"+font+"')");
    return '<style'+attributes+' data-source="'+name+'">\n'+css.replace(/<\/style/gi,'<\\/style')+'\n</style>';
  });
  html = html.replace('<body>', '<body class="offline-demo">\n<noscript>请用浏览器打开此 HTML 并启用 JavaScript，即可查看离线演示。</noscript>');
  html = html.replace('</head>', '<style>.offline-demo #logoutButton{display:none!important}</style>\n</head>');
  const runtime = read('scripts/offline-demo-runtime.js');
  html = html.replace(/<script src="\/([^\"]+)" defer><\/script>/g, (_,name) => {
    sources.push('public/'+name);
    let js = read('public/'+name);
    if (name === 'workload-charts.js') js = replaceOnce(js,
      "const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });",
      "const today = '"+date+"';");
    if (name === 'app.js') {
      js = replaceOnce(js, "const TODAY = new Date(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})+'T00:00:00');", "const TODAY = new Date('"+date+"T00:00:00');");
      const start = js.indexOf('async function ensureLogin(){'), end = js.indexOf('\nfunction showLoginLanding()',start);
      if (start < 0 || end < start) throw new Error('找不到登录适配点');
      js = js.slice(0,start)+`async function ensureLogin(){
        appConfig={demo:true,readOnly:true,offline:true};READ_ONLY_UI=true;
        authToken='offline-demo';currentUser=${json(app.service.actorView(actor))};
        const flag=document.getElementById('modeFlag');flag.hidden=false;
        flag.textContent='离线只读 · 虚构数据 · ${date}';
        flag.title='50 个虚构项目；所有日期判断固定于 ${date}；无需联网或登录。';
      }`+js.slice(end);
      js = replaceOnce(js, "if(READ_ONLY_UI)setNotice('info','当前为只读模式，数据修改已关闭。');", '');
      js = replaceOnce(js, "const owner=currentUser?.role==='owner';let h=pageHead('设置'", "const owner=currentUser?.role==='owner'&&!READ_ONLY_UI;let h=pageHead('设置'");
      js = replaceOnce(js, "data-action=\"legacy-preview\" ${legacyBusy?'disabled':''}", "data-action=\"legacy-preview\" ${legacyBusy||READ_ONLY_UI?'disabled':''}");
      js = replaceOnce(js, '业务数据从服务器读取，保存后回读核对。当前浏览器不持久缓存业务资料。', '此文件包含 50 个虚构项目的完整演示数据。可以筛选、查看详情及导出，不能保存修改或同步钉钉。');
      js = replaceOnce(js, 'data-action="reload-data">刷新数据', 'data-action="reload-data">重新载入演示数据');
      js = replaceOnce(js, "setNotice('info','已重新读取服务器数据，请人工合并需要保留的改动。');", "setNotice('success','已重新载入离线演示数据。');");
      js = replaceOnce(js, '新系统是业务录入入口。首次预览确认并成功写回后，后续变更会自动同步；存在冲突或待核对结果时先处理。新表保存成功不代表旧表已同步。', '正式系统支持新系统维护、写回旧表。离线演示只展示此入口，不执行同步。');
    }
    new vm.Script(js, {filename:name});
    return '<script data-source="'+name+'">\n'+safeScript(js)+'\n</script>';
  });
  html = html.replace('<script data-source="vendor/', '<script type="application/json" id="offline-demo-data">'+json(payload)+'</script>\n<script data-source="offline-demo-runtime.js">'+safeScript(runtime)+'</script>\n<script data-source="vendor/');
  const licenses = ['public/fonts/Inter-LICENSE.txt','public/vendor/LICENSE.sheetjs.txt','public/vendor/SHEETJS-SOURCE.txt'];
  html = html.replace(/<\/body>\s*<\/html>\s*$/, () => '<script type="text/plain" id="third-party-licenses">'+safeScript(licenses.map(name=>name+'\n'+read(name)).join('\n\n'))+'</script>\n</body>\n</html>\n');
  if (/<(?:script|link)\b[^>]+(?:src|href)="\//i.test(html) || /url\(['"]?\//i.test(html)) throw new Error('仍有未内嵌的资源');
  // Validate after HTML insertion too: vendor strings can contain closing body tags.
  const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  if(scripts.length!==12)throw new Error('离线脚本数量不完整');
  for(const [,attributes,source] of scripts)if(!/type="(?:application\/json|text\/plain)"/.test(attributes))new vm.Script(source);
  return {html,manifest:{date,counts:summary.counts,bytes:Buffer.byteLength(html),sha256:crypto.createHash('sha256').update(html).digest('hex'),source:'fresh fictional fixture; no live data or credentials',sources:Object.fromEntries(sources.map(name=>[name,crypto.createHash('sha256').update(read(name)).digest('hex')]))}};
}
async function main() {
  const date=process.argv[2]||new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error('日期格式应为 YYYY-MM-DD');
  const output=path.join(root,'artifacts','交付项目管理_离线演示_'+date+'.html');
  if(fs.existsSync(output))throw new Error('文件已存在，请保留原版本或指定新的日期');
  const {html,manifest}=await build(date);
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,html,{flag:'wx'});
  fs.writeFileSync(output.replace(/\.html$/,'.manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({output,bytes:manifest.bytes,counts:manifest.counts},null,2));
}
module.exports={build};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
