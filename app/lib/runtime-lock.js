'use strict';
const fs=require('node:fs');
const path=require('node:path');
function acquireRuntimeLock(directory){
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const filename=path.join(directory,'server.lock');
  let fd;
  for(let attempt=0;attempt<2;attempt++){
    try{fd=fs.openSync(filename,'wx',0o600);break;}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      let lock;try{lock=JSON.parse(fs.readFileSync(filename,'utf8'));}catch(_){throw Error('运行锁无法读取，请核对服务是否仍在运行：'+filename);}
      if(!Number.isInteger(lock.pid)||lock.pid<1)throw Error('运行锁格式不完整，请核对：'+filename);
      try{process.kill(lock.pid,0);throw Error('此数据目录已有服务运行，请先停止原服务（PID '+lock.pid+'）');}
      catch(e){if(e.code!=='ESRCH')throw e;}
      // 不自动抢占孤立锁，避免两个重启进程在检查与移动之间发生竞态。
      throw Error('发现已退出进程的运行锁；确认没有原服务后由维护人员移除：'+filename);
    }
  }
  if(fd===undefined)throw Error('无法取得服务运行锁');
  fs.writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));fs.closeSync(fd);
  return ()=>{try{const lock=JSON.parse(fs.readFileSync(filename,'utf8'));if(lock.pid===process.pid)fs.unlinkSync(filename);}catch(_) {}};
}
module.exports={acquireRuntimeLock};
