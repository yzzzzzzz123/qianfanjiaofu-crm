'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {acquireRuntimeLock}=require('../lib/runtime-lock');
test('同一数据目录仅允许一个服务运行，正常退出可重新取得锁',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-lock-'));
  try{const release=acquireRuntimeLock(dir);assert.throws(()=>acquireRuntimeLock(dir),/已有服务运行/);release();const again=acquireRuntimeLock(dir);again();assert.equal(fs.existsSync(path.join(dir,'server.lock')),false);}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
});
