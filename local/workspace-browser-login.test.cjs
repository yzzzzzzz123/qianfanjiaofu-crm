'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {once}=require('node:events');
const {randomUUID,createHash}=require('node:crypto');
const {createWorkspaceAuth}=require('./workspace-auth.cjs');

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-browser-login-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'.private','enterprise'),{recursive:true});
  const file=path.join(root,'.private','enterprise','dingtalk-auth.json');
  const config={mode:'dingtalk',publicOrigin:'https://delivery.example.test',basePath:'/qfjiaofu-crm',
    corpId:'corp',appKey:'fixture-key',appSecret:'fixture-secret',members:[
      {name:'主管甲',role:'owner',userId:'owner',unionId:'u-owner'},
      {name:'经理乙',role:'pm',userId:'pm',unionId:'u-pm',memberId:'person-pm'},
      {name:'开发者',role:'developer',userId:'dev',unionId:'u-dev'}]};
  const save=()=>fs.writeFileSync(file,JSON.stringify(config));save();
  let clock=Date.now();
  const state={profile:{uid:'owner',uni:'u-owner',corpId:'corp',active:true,seconds:7200},calls:[],
    fail:false,detailMismatch:false};
  const fetchImpl=async (url,options)=>{
    state.calls.push(url.split('?')[0]);
    if(state.fail)throw new Error('isolated upstream outage');
    const body=options.body?JSON.parse(options.body):null,p=state.profile;
    if(url==='https://api.dingtalk.com/v1.0/oauth2/userAccessToken') {
      assert.equal(body.clientId,'fixture-key');assert.equal(body.clientSecret,'fixture-secret');
      assert.equal(body.grantType,'authorization_code');
      return Response.json({accessToken:'fixture-user-token',corpId:p.corpId,expireIn:p.seconds});
    }
    if(url==='https://api.dingtalk.com/v1.0/contact/users/me') {
      assert.equal(options.method,'GET');assert.equal(options.headers['x-acs-dingtalk-access-token'],'fixture-user-token');
      return Response.json({unionId:p.uni,nick:'同名人员'});
    }
    if(url==='https://api.dingtalk.com/v1.0/oauth2/accessToken')return Response.json({accessToken:'fixture-app-token',expireIn:7200});
    assert.ok(url.endsWith('?access_token=fixture-app-token'));
    if(url.startsWith('https://oapi.dingtalk.com/topapi/user/getbyunionid?')) {
      assert.deepEqual(body,{unionid:p.uni});return Response.json({errcode:0,result:{userid:p.uid}});
    }
    assert.ok(url.startsWith('https://oapi.dingtalk.com/topapi/v2/user/get?'));
    assert.deepEqual(body,{userid:p.uid});
    return Response.json({errcode:0,result:{userid:p.uid,unionid:state.detailMismatch?'unrelated-union':p.uni,name:'同名人员',active:p.active}});
  };
  const failures=[];
  const auth=createWorkspaceAuth(root,{env:{NODE_ENV:'production'},fetchImpl,now:()=>clock,onLoginFailure:event=>failures.push(event)});
  const mount=config.basePath;
  const server=http.createServer(async(req,res)=>{
    if(req.url===mount || req.url.startsWith(mount+'/'))req.url=req.url.slice(mount.length)||'/';
    else {res.writeHead(404).end();return;}
    const actor=await auth.guard(req,res,mount);
    if(actor){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({name:actor.name,role:actor.role,memberId:actor.memberId}));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  function client() {
    const jar=new Map();
    return async function request(route,options={}) {
      const target=mount+route;
      return new Promise((resolve,reject)=>{
        const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:target,
          method:options.method||'GET',headers:{host:'delivery.example.test',cookie:[...jar.values()].join('; '),
            ...(options.body?{origin:config.publicOrigin,'content-type':'application/json'}:{}),...options.headers}},res=>{
          for(const value of res.headers['set-cookie']||[]) {
            const pair=value.split(';')[0],name=pair.split('=')[0];
            assert.match(value,/Path=\/qfjiaofu-crm; HttpOnly; Secure; SameSite=Lax/);assert.doesNotMatch(value,/Domain=/i);
            if(!pair.slice(name.length+1))jar.delete(name);else jar.set(name,pair);
          }
          const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{
            const text=Buffer.concat(chunks).toString();resolve({status:res.statusCode,headers:res.headers,text,data:text?JSON.parse(text):null});
          });
        });req.on('error',reject);req.end(options.body?JSON.stringify(options.body):undefined);
      });
    };
  }
  const start=async(c,next='#/minutes')=>{
    const r=await c('/api/auth/dingtalk/start?next='+encodeURIComponent(next));assert.equal(r.status,303);
    const u=new URL(r.headers.location);return {response:r,url:u,state:u.searchParams.get('state')};
  };
  const callback=(c,s,code=randomUUID(),extra='')=>c('/api/auth/dingtalk/callback?state='+encodeURIComponent(s)+'&authCode='+encodeURIComponent(code)+extra);
  return {config,save,state,failures,client,start,callback,advance:ms=>{clock+=ms;}};
}

test('浏览器扫码回调核验企业双向身份，使用原会话与开发者切换权限',async t=>{
  const f=await fixture(t),owner=f.client(),stranger=f.client();
  const flow=await f.start(owner);
  assert.equal(flow.url.origin,'https://login.dingtalk.com');assert.equal(flow.url.pathname,'/oauth2/auth');
  assert.equal(flow.url.searchParams.get('redirect_uri'),f.config.publicOrigin+f.config.basePath+'/api/auth/dingtalk/callback');
  assert.equal(flow.url.searchParams.get('scope'),'openid corpid');assert.equal(flow.url.searchParams.get('corpId'),'corp');
  assert.equal(flow.response.headers['cache-control'],'no-store');
  assert.equal((await f.callback(stranger,flow.state)).headers.location,'/qfjiaofu-crm/?login_error=expired#/overview');
  assert.equal(f.state.calls.length,0);
  // Match the real official redirect: code and authCode both contain the same value.
  const success=await owner('/api/auth/dingtalk/callback?code=owner-first&authCode=owner-first&state='+flow.state);assert.equal(success.status,303);
  assert.equal(success.headers.location,'/qfjiaofu-crm/#/minutes');assert.equal(success.headers['referrer-policy'],'no-referrer');
  assert.equal((await owner('/api/auth/session')).data.user.name,'主管甲');
  assert.deepEqual((await owner('/api/workspace')).data,{name:'主管甲',role:'owner'});
  const count=f.state.calls.length;
  assert.deepEqual(f.failures,[]);
  assert.match((await f.callback(owner,flow.state,'owner-first')).headers.location,/login_error=expired/);assert.equal(f.state.calls.length,count);
  const replayClient=f.client(),replay=await f.start(replayClient);
  assert.match((await f.callback(replayClient,replay.state,'owner-first')).headers.location,/login_error=expired/);assert.equal(f.state.calls.length,count);
  const developer=f.client();f.state.profile={uid:'dev',uni:'u-dev',corpId:'corp',active:true,seconds:7200};
  const devFlow=await f.start(developer);await f.callback(developer,devFlow.state,'developer-first');
  const session=(await developer('/api/auth/session')).data;
  assert.equal(session.developer.name,'开发者');const pm=session.developer.targets.find(x=>x.role==='pm');
  const switched=await developer('/api/auth/switch',{method:'POST',headers:{'x-delivery-view':session.developer.activeId},body:{targetId:pm.id}});
  assert.equal(switched.status,200);assert.deepEqual(switched.data.user,{name:'经理乙',role:'pm'});
  assert.equal((await developer('/api/workspace',{headers:{'x-delivery-view':pm.id}})).data.memberId,'person-pm');
  await developer('/api/auth/logout',{method:'POST',body:{}});assert.equal((await developer('/api/workspace')).status,401);
});

test('网页登录拒绝过期、跨站发起、重复参数与并发重放，取消后可以重试',async t=>{
  const f=await fixture(t),c=f.client();
  assert.equal((await c('/api/auth/dingtalk/start',{headers:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await c('/api/auth/dingtalk/start?next=a&next=b')).status,400);
  const unsafe=await f.start(c,'https://outside.example/');assert.equal((await f.callback(c,unsafe.state)).headers.location,'/qfjiaofu-crm/#/overview');
  const expired=await f.start(c);f.advance(300001);const before=f.state.calls.length;
  assert.match((await f.callback(c,expired.state)).headers.location,/login_error=expired/);assert.equal(f.state.calls.length,before);
  const duplicate=await f.start(c);assert.match((await f.callback(c,duplicate.state,'duplicate','&authCode=duplicate')).headers.location,/login_error=expired/);assert.equal(f.state.calls.length,before);
  const conflict=await f.start(c);assert.match((await f.callback(c,conflict.state,'one-code','&code=another-code')).headers.location,/login_error=expired/);assert.equal(f.state.calls.length,before);
  const cancelled=await f.start(c);assert.match((await c('/api/auth/dingtalk/callback?state='+cancelled.state+'&error=access_denied')).headers.location,/login_error=cancelled/);assert.equal(f.state.calls.length,before);
  const concurrent=await f.start(c),results=await Promise.all([f.callback(c,concurrent.state,'concurrent-code'),f.callback(c,concurrent.state,'concurrent-code')]);
  assert.equal(results.filter(r=>r.headers.location==='/qfjiaofu-crm/#/minutes').length,1);
  assert.equal(results.filter(r=>r.headers.location.includes('login_error=expired')).length,1);
  assert.equal(f.state.calls.filter(u=>u.endsWith('/userAccessToken')).length,2);
});

test('网页授权不接受其他企业、同名错人、离职停用或上游故障，不向页面泄露授权码',async t=>{
  const f=await fixture(t);
  for(const scenario of ['wrong-corp','missing-corp','unknown-person','union-mismatch','inactive','disabled','outage','config-changed']) {
    const c=f.client();f.state.fail=false;f.state.detailMismatch=false;f.config.members[0].enabled=true;
    f.state.profile={uid:'owner',uni:'u-owner',corpId:'corp',active:true,seconds:7200};
    if(scenario==='wrong-corp')f.state.profile.corpId='another-corp';
    if(scenario==='missing-corp')delete f.state.profile.corpId;
    if(scenario==='unknown-person'){f.state.profile.uid='unknown';f.state.profile.uni='u-unknown';}
    if(scenario==='union-mismatch')f.state.detailMismatch=true;
    if(scenario==='inactive')f.state.profile.active=false;
    if(scenario==='disabled')f.config.members[0].enabled=false;
    if(scenario==='outage')f.state.fail=true;
    f.save();const flow=await f.start(c);
    if(scenario==='config-changed'){f.config.members[0].name+='更新';f.save();}
    const r=await f.callback(c,flow.state,'private-'+scenario);
    assert.match(r.headers.location,/login_error=(denied|unavailable|expired)/,scenario);
    assert.ok(!r.headers.location.includes('private-')&&!r.text.includes('fixture-secret'));
    assert.equal((await c('/api/auth/session')).data.authenticated,false,scenario);
    const reasons={'wrong-corp':'corp_mismatch','missing-corp':'corp_missing','unknown-person':'member_not_authorized',
      'union-mismatch':'member_identity_mismatch',inactive:'member_inactive',disabled:'member_not_authorized',outage:'upstream_failed'};
    if(reasons[scenario]) {
      const expected={event:'delivery.login.failure',channel:'browser',reason:reasons[scenario]};
      if(expected.reason==='member_not_authorized')expected.identityFingerprint=createHash('sha256')
        .update(JSON.stringify([f.config.corpId,f.state.profile.uid,f.state.profile.uni])).digest('hex');
      assert.deepEqual(f.failures.at(-1),expected);
    }
  }
  assert.doesNotMatch(JSON.stringify(f.failures),/private-|fixture-secret|fixture-user-token|u-owner|u-unknown/);
});
