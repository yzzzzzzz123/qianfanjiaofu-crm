'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const {Readable} = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {createWorkspaceAuth} = require('./workspace-auth.cjs');
const {handleWorkspace} = require('./workspace-db.cjs');

test('loopback preview opens the developer picker and keeps the selected view per browser',async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'delivery-preview-auth-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const dir = path.join(temp,'.private','enterprise');
  fs.mkdirSync(dir,{recursive:true});
  const file = path.join(dir,'dingtalk-auth.json');
  const roster = {corpId:'test-org',members:[
    {name:'测试开发者',userId:'dev',role:'developer'},
    {name:'管理员甲',userId:'a',role:'owner'},
    {name:'经理乙',memberId:'person-b',userId:'b',role:'pm'},
    {name:'停用经理',userId:'c',role:'pm',enabled:false}
  ]};
  fs.writeFileSync(file,JSON.stringify(roster));
  let memberState=[];
  const auth = createWorkspaceAuth(temp,{env:{},readMemberState:()=>memberState,fetchImpl:() => assert.fail('preview contacted DingTalk')});
  const host = '127.0.0.1:8806';
  async function request(url,{cookie='',view,body,headers={}}={}) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req,{url,method:body?'POST':'GET',socket:{remoteAddress:'127.0.0.1',localPort:8806},
      headers:{host,origin:'http://'+host,'content-type':'application/json',cookie,...(view&&{'x-delivery-view':view}),...headers}});
    const res = {setHeader(k,v){this[k]=v;},writeHead(status){this.status=status;},end(b){this.data=JSON.parse(b);}};
    const actor = await auth.guard(req,res);
    return {actor,status:res.status,data:res.data,cookie:res['Set-Cookie']?.split(';')[0]};
  }
  assert.equal((await request('/api/auth/session',{headers:{forwarded:'for=127.0.0.1'}})).status,403);
  assert.equal((await request('/api/auth/session',{headers:{host:'public.example'}})).status,403);
  const first = await request('/api/auth/session');
  const second = await request('/api/auth/session');
  assert.notEqual(first.cookie,second.cookie);
  const [admin,pm] = first.data.developer.targets;
  assert.deepEqual(first.data.developer.targets.map(x=>x.name),['管理员甲','经理乙']);
  assert.deepEqual(first.data.user,{name:'管理员甲',role:'owner'});
  assert.equal(first.data.mode,'local');
  assert.equal(first.data.clientId,null);
  const pending = await request('/api/workspace',{cookie:first.cookie,view:admin.id});
  assert.ok(pending.actor.verifyView());
  const change = {cookie:first.cookie,view:admin.id,body:{targetId:pm.id}};
  assert.equal((await request('/api/auth/switch',{...change,headers:{origin:'https://other.example'}})).status,403);
  const switched = await request('/api/auth/switch',change);
  assert.equal(switched.status,200);
  assert.equal(pending.actor.verifyView(),false);
  assert.equal((await request('/api/workspace',{cookie:first.cookie,view:admin.id})).status,401);
  assert.equal((await request('/api/workspace',{cookie:switched.cookie,view:admin.id})).data.code,'VIEW_CHANGED');
  const restored = await request('/api/auth/session',{cookie:switched.cookie});
  assert.deepEqual(restored.data.user,{name:'经理乙',role:'pm'});
  const scoped = await request('/api/workspace',{cookie:switched.cookie,view:pm.id});
  assert.equal(scoped.actor.memberId,'person-b');
  assert.equal(scoped.actor.developerName,'本机操作员');
  assert.equal((await request('/source/',{cookie:switched.cookie})).status,403);
  assert.deepEqual((await request('/api/auth/session',{cookie:second.cookie})).data.user,first.data.user);
  memberState=[{kind:'person',id:'person-b',active:0,revision:1}];
  assert.equal(scoped.actor.verifyView(),false);
  assert.equal((await request('/api/workspace',{cookie:switched.cookie,view:pm.id})).status,401);
  assert.deepEqual((await request('/api/auth/session',{cookie:second.cookie})).data.developer.targets.map(t=>t.id),[admin.id]);
  assert.equal((await request('/api/auth/switch',{cookie:second.cookie,view:admin.id,body:{targetId:pm.id}})).status,403);
  memberState=[{kind:'person',id:'person-b',active:1,revision:2}];
  assert.equal((await request('/api/workspace',{cookie:switched.cookie,view:pm.id})).status,401);
  assert.ok((await request('/api/workspace',{cookie:second.cookie,view:admin.id})).actor);
  roster.members[2].enabled=false;
  fs.writeFileSync(file,JSON.stringify(roster));
  assert.equal((await request('/api/workspace',{cookie:switched.cookie,view:pm.id})).status,401);
  assert.throws(() => createWorkspaceAuth(temp,{env:{NODE_ENV:'production'}}).basePath(),{status:503});
});

test('native login, local isolation, session lifetime, project ACL and withdrawal', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'delivery-auth-test-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const privateDir = path.join(temp,'.private');
  fs.mkdirSync(privateDir);
  const file = path.join(privateDir,'dingtalk-auth.json');
  const database = path.join(temp,'fixture.db');
  const db = new DatabaseSync(database);
  db.exec('PRAGMA application_id = 0x514a4643');
  const migrations = path.join(__dirname,'migrations');
  for (const sql of fs.readdirSync(migrations).sort()) db.exec(fs.readFileSync(path.join(migrations,sql),'utf8'));
  db.close();
  let clock = Date.now(), active = true;
  const env = {};
  const fetchImpl = async (url,options) => {
    const fields = JSON.parse(options.body);
    if (url === 'https://api.dingtalk.com/v1.0/oauth2/accessToken') {
      assert.deepEqual(fields,{appKey:'test-key',appSecret:'test-secret'});
      return Response.json({accessToken:'test-token',expireIn:7200});
    }
    if (url.startsWith('https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?')) {
      const uid = fields.code.split('-')[0];
      return Response.json({errcode:0,result:{userid:uid}});
    }
    assert.ok(url.startsWith('https://oapi.dingtalk.com/topapi/v2/user/get?'));
    return Response.json({errcode:0,result:{userid:fields.userid,unionid:'u-'+fields.userid,name:'同名成员',active}});
  };
  const auth = createWorkspaceAuth(temp,{fetchImpl,env,now:()=>clock});
  const mount = '/qianfanjiaofu-crm', sibling = '/other-crm';
  const server = http.createServer(async (req,res) => {
    const originalPath = req.url.split('?')[0];
    const matched = [mount,sibling].find(p => p === originalPath || originalPath.startsWith(p + '/')) || '';
    req.url = req.url.slice(matched.length) || '/';
    const actor = await auth.guard(req,res,matched);
    if (!actor) return;
    if (req.url.startsWith('/api/workspace')) return handleWorkspace(req,res,database,actor);
    res.end('{"ok":true}');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const local = '127.0.0.1:'+port;
  const host = 'delivery.example.com';
  const origin = 'https://'+host;
  function client(hostname) {
    const jar = new Map();
    return (route,method='GET',payload,extra={}) => new Promise((resolve,reject) => {
      const requestPath = route.split('?')[0];
      const cookieHeader = [...jar.values()].filter(c => requestPath === c.path ||
        requestPath.startsWith(c.path.endsWith('/') ? c.path : c.path + '/')).map(c => c.pair).join('; ');
      const req = http.request({hostname:'127.0.0.1',port,path:route,method,headers:{
        host:hostname,origin:hostname===host?origin:'http://'+hostname,'content-type':'application/json',
        cookie:cookieHeader,...extra
      }},res => {
        const cookies = res.headers['set-cookie'] || [];
        for (const value of cookies) {
          assert.match(value,/HttpOnly; Secure; SameSite=Lax/);
          assert.doesNotMatch(value,/;\s*Domain=/i);
          const pair = value.split(';')[0], [key,content] = pair.split('=');
          const cookiePath = value.match(/; Path=([^;]+);/)[1];
          if (!content) jar.delete(key); else jar.set(key,{pair,path:cookiePath});
        }
        const chunks=[]; res.on('data',part=>chunks.push(part));
        res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString() || '{}'),
          cookies,cookieHeader}));
      });
      req.on('error',reject); req.end(payload === undefined ? undefined : JSON.stringify(payload));
    });
  }
  const localUser = client(local), owner = client(host), pm = client(host);
  assert.equal(auth.basePath(),'');
  assert.equal((await localUser('/api/auth/session')).data.mode,'local');
  assert.equal((await localUser('/api/workspace','GET',undefined,{'x-forwarded-host':host})).status,403);
  let version = '';
  const project = name => ({version,requestId:randomUUID(),name,client:'客户',owner:'同名成员',
    startDate:'2026-01-01',planEnd:'2026-01-02'});
  const permitted = (await localUser('/api/workspace/projects','POST',project('甲'))).data.project;
  const other = (await localUser('/api/workspace/projects','POST',project('乙'))).data.project;
  version = 'a'.repeat(64);
  const source = new DatabaseSync(database);
  source.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-25',version);
  source.prepare('INSERT INTO current_import VALUES(1,?)').run(version);
  for (const [i,id] of ['import-a','import-b'].entries()) {
    const record = fields => JSON.stringify({fields});
    source.prepare('INSERT INTO projects(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,id,i,record({'项目名称':id,'负责PM':[{name:'同名成员'}]}));
    source.prepare('INSERT INTO milestones(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,id+'-stage',i,record({'阶段名称':'实施','所属项目':{linkedRecordIds:[id]}}));
    source.prepare('INSERT INTO ops(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,id+'-ops',i,record({'项目':{linkedRecordIds:[id]}}));
    source.prepare('INSERT INTO payments(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,id+'-pay',i,record({'项目':{linkedRecordIds:[id]}}));
  }
  source.prepare('INSERT INTO ops(version,record_id,position,record_json) VALUES(?,?,?,?)').run(version,'orphan',2,'{"fields":{}}');
  source.close();
  const config = {mode:'dingtalk',corpId:'corp',appKey:'test-key',appSecret:'test-secret',publicOrigin:origin,
    members:[{unionId:'u-owner',role:'owner'},{userId:'pm',unionId:'u-pm',role:'pm',projectIds:[permitted.id,'import-a']}]};
  const save = () => fs.writeFileSync(file,JSON.stringify(config));
  save();
  assert.equal((await client(host)('/workspace/dingtalk-sdk-3.0.12.js')).status,200);
  async function login(c,code) {
    await c('/api/auth/session'); return c('/api/auth/dingtalk','POST',{code});
  }
  assert.equal((await localUser('/api/workspace')).status,401);
  assert.equal((await pm('/api/auth/session')).data.authenticated,false);
  assert.equal((await pm('/api/auth/dingtalk','POST',{code:'pm-a'},{origin:'https://other.example'})).status,403);
  assert.equal((await login(client(host),'outsider-1')).status,403);
  assert.equal((await login(client(host),'outsider-1')).status,403);
  active=false;assert.equal((await login(client(host),'pm-inactive')).status,403);active=true;
  assert.equal((await login(pm,'pm-a')).data.user.role,'pm');
  assert.equal((await login(owner,'owner-a')).data.user.role,'owner');
  assert.equal((await owner('/api/workspace')).data.projects.length,4);
  const permittedView = (await pm('/api/workspace')).data;
  assert.deepEqual(permittedView.projects.map(p=>p.id).sort(),[permitted.id,'import-a'].sort());
  for (const kind of ['milestones','ops','payments']) {
    assert.deepEqual(permittedView[kind].map(r=>r.projectId),['import-a']);
  }
  for (const [collection,suffix,patch] of [['milestones','stage',{status:'进行中'}],['ops','ops',{note:'续约'}]]) {
    for (const [id,expected] of [['import-a',200],['import-b',403]]) {
      assert.equal((await pm('/api/workspace/'+collection+'/'+id+'-'+suffix,'PATCH',{version,revision:0,...patch})).status,expected);
    }
  }
  assert.equal((await pm('/api/workspace/ops/orphan','PATCH',{version,revision:0,note:'测试'})).status,403);
  assert.equal(permittedView.members.length,1);
  for (const url of ['/source/','/reports/','/api/imported/abc/tables/x/records','/imported/v/files/book.xlsx']) {
    assert.equal((await pm(url)).status,403);
    assert.equal((await client(host)(url)).status,401);
    assert.equal((await owner(url)).status,200);
  }
  const edit = (p,fields) => pm('/api/workspace/projects/'+p.id,'PATCH',{version,revision:p.revision,...fields});
  assert.equal((await edit(other,{note:'越权修改'})).status,403);
  assert.equal((await edit(permitted,{owner:'他人'})).status,403);
  assert.equal((await edit(permitted,{note:'允许的跟进'})).status,200);
  assert.equal((await pm('/api/workspace/activities','POST',{version,projectId:other.id,requestId:randomUUID(),kind:'跟进',body:'越权'})).status,403);
  const newInput = project('经理自建');newInput.owner='冒名';
  const created = await pm('/api/workspace/projects','POST',newInput);
  assert.equal(created.status,201);assert.equal(created.data.project.owner,'同名成员');
  assert.equal((await pm('/api/workspace/projects','POST',newInput)).data.project.id,created.data.project.id);
  assert.equal((await pm('/api/workspace')).data.projects.length,3);
  assert.equal((await pm('/api/auth/logout','POST',{})).data.authenticated,false);
  assert.equal((await pm('/api/workspace')).status,401);
  assert.equal((await login(pm,'pm-b')).status,200);
  config.members[1].enabled=false;save();
  assert.equal((await pm('/api/workspace')).status,401);
  assert.equal((await login(pm,'pm-c')).status,403);
  assert.equal((await login(owner,'owner-b')).status,200);
  clock += 7201*1000;assert.equal((await owner('/api/workspace')).status,401);
  const rootHandshake = await client(host)('/api/auth/session');
  assert.match(rootHandshake.cookies[0],/^__Host-qfjf_login=[^;]+; Path=\/;/);
  config.basePath = mount; save();
  assert.equal(auth.basePath(),mount);
  const mountedUser = client(host);
  const handshake = await mountedUser(mount+'/api/auth/session');
  assert.deepEqual(handshake.data,{mode:'dingtalk',authenticated:false,user:null,corpId:'corp',clientId:'test-key'});
  assert.equal(handshake.cookies.length,1);
  assert.match(handshake.cookies[0],/^__Secure-qfjf_[a-f0-9]{24}_login=/);
  assert.ok(handshake.cookies[0].includes('; Path='+mount+';'));
  assert.equal((await localUser(mount+'/api/auth/session')).status,403);
  const signed = await mountedUser(mount+'/api/auth/dingtalk','POST',{code:'owner-mounted'});
  assert.equal(signed.data.user.role,'owner');
  assert.equal(signed.cookies.length,2);
  for (const cookie of signed.cookies) assert.ok(cookie.includes('; Path='+mount+';'));
  const session = signed.cookies[0].split(';')[0];
  assert.match(session,/^__Secure-qfjf_[a-f0-9]{24}_session=/);
  assert.equal((await mountedUser(mount+'/api/workspace')).status,200);
  for (const target of ['',sibling,mount+'-other']) {
    const response = await mountedUser(target+'/api/auth/session');
    assert.equal(response.status,404);
    assert.equal(response.cookieHeader,'');
    assert.equal(response.cookies.length,0);
    assert.equal((await mountedUser(target+'/api/workspace','GET',undefined,{cookie:session})).status,404);
  }
  const loggedOut = await mountedUser(mount+'/api/auth/logout','POST',{});
  assert.equal(loggedOut.status,200);
  for (const cookie of loggedOut.cookies) {
    assert.ok(cookie.includes('; Path='+mount+';')); assert.ok(cookie.endsWith('Max-Age=0'));
  }
  assert.equal((await mountedUser(mount+'/api/workspace','GET',undefined,{cookie:session})).status,401);
  config.basePath = sibling; save();
  const siblingHandshake = await mountedUser(sibling+'/api/auth/session');
  assert.notEqual(siblingHandshake.cookies[0].split('=')[0],handshake.cookies[0].split('=')[0]);
  for (const invalid of ['/',null,'foo','//foo','/foo/','/../foo','/foo%2fbar','/foo?query','/foo;Domain=other']) {
    config.basePath = invalid; save();
    const response = await client(host)('/api/auth/session');
    assert.equal(response.status,invalid === '/' ? 200 : 503);
  }
  config.basePath=mount; config.publicOrigin=origin + mount; save();
  assert.equal((await client(host)(mount+'/api/auth/session')).status,503);
  config.publicOrigin=origin;
  config.members=[
    {role:'developer',userId:'developer',name:'测试开发者'},
    {role:'owner',userId:'owner',name:'测试管理员'},
    {role:'pm',userId:'pm',name:'测试经理',projectIds:['import-a']},
    {role:'pm',userId:'disabled',name:'已停用',enabled:false}
  ];
  save();
  const developer = client(host), manager = client(host);
  async function mountedLogin(c,code) {
    await c(mount+'/api/auth/session');
    return c(mount+'/api/auth/dingtalk','POST',{code});
  }
  assert.equal((await mountedLogin(manager,'pm-direct')).data.user.role,'pm');
  assert.equal((await manager(mount+'/api/auth/switch','POST',{targetId:'forged'})).status,403);
  assert.equal((await mountedLogin(client(host),'disabled-test')).status,403);
  assert.equal((await mountedLogin(client(host),'unknown-test')).status,403);
  const signedDeveloper=await mountedLogin(developer,'developer-one');
  assert.equal(signedDeveloper.data.user.name,'测试管理员');
  const dev=signedDeveloper.data.developer;
  assert.deepEqual(dev.targets.map(t=>t.name),['测试管理员','测试经理']);
  const viewHeaders={'x-delivery-view':dev.activeId};
  const live = mount+'/api/developer/presence', presence = mount+'/api/auth/presence';
  const heartbeat = {tab_id:'fixture-presence-tab-1',page:'overview',visible:true,idle_ms:0};
  assert.equal((await client(host)(live)).status,401);
  assert.equal((await client(host)(presence,'POST',heartbeat)).status,401);
  assert.equal((await manager(live,'GET',undefined,viewHeaders)).status,403);
  assert.equal((await developer(presence,'POST',heartbeat,viewHeaders)).status,200);
  assert.equal((await developer(live)).data.online_count,0);
  assert.equal((await manager(presence,'POST',heartbeat,{origin:'https://other.example'})).status,403);
  assert.equal((await manager(presence,'POST',{...heartbeat,name:'冒名'})).status,400);
  assert.equal((await manager(presence,'POST',{...heartbeat,page:'unknown'})).status,400);
  assert.equal((await manager(presence,'POST',heartbeat)).status,200);
  const otherDevice=client(host);
  assert.equal((await mountedLogin(otherDevice,'pm-other-device')).status,200);
  assert.equal((await otherDevice(presence,'POST',{...heartbeat,visible:false,page:'minutes'})).status,200);
  const current=(await developer(live)).data;
  assert.equal(current.online_count,1);
  assert.equal(current.active_count,1);
  assert.deepEqual(current.members,[{name:'测试经理',role:'pm',page:'交付总览',status:'active',tab_count:2}]);
  assert.ok((await developer(mount+'/api/workspace','GET',undefined,viewHeaders)).data.projects.length>1);
  assert.equal((await developer(mount+'/api/auth/switch','POST',{targetId:'forged'},viewHeaders)).status,403);
  const pmId=dev.targets[1].id;
  const switched=await developer(mount+'/api/auth/switch','POST',{targetId:pmId},viewHeaders);
  assert.equal(switched.status,200);
  assert.equal(switched.data.developer.name,'测试开发者');
  assert.equal(switched.data.user.name,'测试经理');
  assert.equal((await developer(live)).data.online_count,1);
  assert.equal((await manager(presence,'POST',{...heartbeat,leave:true})).status,200);
  assert.deepEqual((await developer(live)).data.members,[{name:'测试经理',role:'pm',page:'钉钉听记',status:'background',tab_count:1}]);
  assert.equal((await otherDevice(mount+'/api/auth/logout','POST',{})).status,200);
  assert.equal((await developer(live)).data.online_count,0);
  assert.equal((await manager(presence,'POST',{...heartbeat,idle_ms:120000})).status,200);
  assert.equal((await developer(live)).data.members[0].status,'idle');
  clock += 90000;
  assert.equal((await developer(live)).data.online_count,0);
  assert.equal((await developer(mount+'/source/')).status,403);
  assert.equal((await developer(mount+'/api/workspace/projects','POST',project('过期视角'),viewHeaders)).data.code,'VIEW_CHANGED');
  assert.equal((await developer(mount+'/api/workspace','GET',undefined,{cookie:signedDeveloper.cookies[0].split(';')[0],...viewHeaders})).status,401);
  assert.equal((await developer(mount+'/api/workspace','GET',undefined,{'x-delivery-view':pmId})).data.projects.length,1);
  assert.equal((await developer(mount+'/api/auth/switch','POST',{targetId:dev.activeId},{'x-delivery-view':pmId})).data.user.role,'owner');
  assert.equal((await manager(mount+'/api/auth/session')).data.developer,undefined);
  fs.unlinkSync(file);
  assert.equal((await localUser('/api/auth/session')).status,503);
});
