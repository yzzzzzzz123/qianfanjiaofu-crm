'use strict';
const {DatabaseSync}=require('node:sqlite');
const {Readable}=require('node:stream');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {handleWorkspace,withDb}=require('./workspace-db.cjs');
const {createWorkspaceMinutes}=require('./workspace-minutes.cjs');

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-workspace-test-'));
  const file=path.join(dir,'test.sqlite3'),db=new DatabaseSync(file);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  db.exec('PRAGMA application_id=0x514a4643; PRAGMA foreign_keys=ON;');
  const scripts=path.join(__dirname,'migrations');
  for (const f of fs.readdirSync(scripts).sort()) db.exec(fs.readFileSync(path.join(scripts,f),'utf8'));
  const version='a'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-25',version);
  db.prepare('INSERT INTO current_import VALUES(1,?)').run(version);
  for(const [i,id] of ['a','b'].entries()) {
    db.prepare('INSERT INTO projects(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,id,i,JSON.stringify({fields:{项目名称:id,客户名称:'测试客户',负责PM:[{name:'经理'+id}]}}));
    db.prepare('INSERT INTO members(version,record_id,position,record_json) VALUES(?,?,?,?)')
      .run(version,'m'+id,i,JSON.stringify({fields:{姓名:'经理'+id}}));
    db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,id,'m'+id,'项目经理',0);
  }
  const owner={role:'owner',origin:'https://local.invalid',name:'管理员',subject:'owner'};
  const pm={...owner,role:'pm',name:'经理a',subject:'s-a',memberId:'ma',projectIds:[]};
  const other={...pm,name:'经理b',subject:'s-b',memberId:'mb'};
  const minutes=createWorkspaceMinutes({database:file,withDb,provider:{}});
  async function call(actor,method='GET',url='',body) {
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    Object.assign(req,{method,url:'/api/workspace'+url,headers:{origin:actor.origin,'content-type':'application/json'}});
    let status,data,headers;
    await handleWorkspace(req,{writeHead(s,h){status=s;headers=h;},end(b){data=typeof b==='string'?JSON.parse(b):b;}},file,actor,minutes);
    return {status,data,headers};
  }
  const add=(actor,kind,input)=>call(actor,'POST','/'+kind,{version,requestId:randomUUID(),...input});
  const patch=(actor,kind,id,revision,input)=>call(actor,'PATCH','/'+kind+'/'+id,{version,revision,...input});
  return {db,file,call,add,patch,owner,pm,other,version,minutes};
}

module.exports={fixture};
