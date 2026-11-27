'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createApp}=require('../server');

test('HTTP 页面引用的脚本和样式全部可加载，草稿保护先于主应用加载',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-static-assets-'));
 const app=createApp({env:{MODE:'demo',DATA_DIR:dir}}),server=app.listen(0,'127.0.0.1');
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port,response=await fetch(base+'/');
 assert.equal(response.status,200);const html=await response.text();
 const assets=[...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="(\/[^\"]+)"/g)].map(match=>match[1]);
 assert(assets.includes('/form-guard.js'));
 assert(html.indexOf('src="/form-guard.js"')<html.indexOf('src="/app.js"'));
 for(const asset of assets){
  const loaded=await fetch(base+asset);assert.equal(loaded.status,200,asset);
  assert.deepEqual(Buffer.from(await loaded.arrayBuffer()),fs.readFileSync(path.join(__dirname,'../public',asset)),asset);
  assert.match(loaded.headers.get('content-type')||'',asset.endsWith('.js')?/javascript/:asset.endsWith('.css')?/css/:/.+/);
 }
 // Adding an allowed module must not expose configuration or arbitrary source files.
 for(const route of ['/server.js','/.env','/package.json'])assert.equal((await fetch(base+route)).status,404,route);
});
