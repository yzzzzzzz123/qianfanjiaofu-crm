'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {startServer}=require('../server.cjs');
const {initializeDatabase}=require('./initialize-db.cjs');

test('正式入口校验私有配置和已存在的业务库，并仅在配置的域名和子路径开放登录',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfjf-production-'));
  const original={NODE_ENV:process.env.NODE_ENV,DELIVERY_AUTH_MODE:process.env.DELIVERY_AUTH_MODE};
  t.after(()=>{for(const [k,v] of Object.entries(original)) if (v==null) delete process.env[k];else process.env[k]=v;fs.rmSync(root,{recursive:true,force:true});});
  await assert.rejects(startServer({root,port:0}),{status:503});
  const dir=path.join(root,'.private','enterprise');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'dingtalk-auth.json'),JSON.stringify({mode:'dingtalk',corpId:'fixture',appKey:'test-key',appSecret:'test',
    publicOrigin:'https://crm.example.invalid',basePath:'/qfjiaofu-crm',members:[{role:'owner',name:'测试主管',userId:'fixture-user'}]}));
  await assert.rejects(startServer({root,port:0}),{status:503});
  initializeDatabase(root);
  fs.mkdirSync(path.join(root,'workspace'));
  fs.copyFileSync(path.resolve(__dirname,'../workspace/index.html'),path.join(root,'workspace/index.html'));
  const server=await startServer({root,port:0});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal(server.address().address,'127.0.0.1');
  const request=(target,host='crm.example.invalid')=>new Promise((resolve,reject)=>{
    const req=http.get({hostname:'127.0.0.1',port:server.address().port,path:target,headers:{host},agent:false},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));
    });req.on('error',reject);
  });
  const mount='/qfjiaofu-crm';
  assert.equal((await request(mount)).code,308);
  const home=await request(mount+'/');
  assert.equal(home.code,200);assert.match(home.body,/千帆交付/);assert.equal(home.headers['x-preview-instance'],undefined);
  const login=await request(mount+'/api/auth/session');
  assert.equal(login.code,200);assert.equal(JSON.parse(login.body).authenticated,false);
  assert.match(login.headers['set-cookie'][0],/HttpOnly; Secure/);
  assert.equal((await request(mount+'/api/workspace')).code,401);
  assert.equal((await request(mount+'/api/workspace/minutes')).code,401);
  assert.equal((await request(mount+'/api/auth/switch')).code,403);
  assert.equal((await request('/')).code,404);
  assert.equal((await request(mount+'/','127.0.0.1:'+server.address().port)).code,403);
});
