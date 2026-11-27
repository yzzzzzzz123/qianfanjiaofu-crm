'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Readable} = require('node:stream');
const {DatabaseSync} = require('node:sqlite');
const {handleWorkspace} = require('./workspace-db.cjs');

test('CRM member bindings follow imported assignments, standalone maintenance and transfers', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'delivery-member-access-'));
  const file = path.join(dir,'workspace.db');
  const db = new DatabaseSync(file);
  t.after(() => {db.close(); fs.rmSync(dir,{force:true,recursive:true});});
  db.exec('PRAGMA application_id = 0x514a4643; PRAGMA foreign_keys=ON');
  const migrations = path.join(__dirname,'migrations');
  for (const sql of fs.readdirSync(migrations).sort()) db.exec(fs.readFileSync(path.join(migrations,sql),'utf8'));
  const version = 'a'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-25',version);
  db.prepare('INSERT INTO current_import VALUES(1,?)').run(version);
  const counts = new Map();
  function record(table,id,fields) {
    const index = counts.get(table) || 0;
    db.prepare(`INSERT INTO ${table}(version,record_id,position,record_json) VALUES(?,?,?,?)`)
      .run(version,id,index,JSON.stringify({fields}));
    counts.set(table,index+1);
  }
  for (const [id,name] of [['pm-1','陈一'],['pm-2','陈一鸣'],['pm-3','王三']]) {
    record('members',id,{'姓名':name,'角色':'项目经理','状态':'原表关联人员'});
  }
  const projectList = [['both',['pm-1','pm-2']],['second',['pm-2']],['third',['pm-3']]];
  const names = {'pm-1':'陈一','pm-2':'陈一鸣','pm-3':'王三'};
  for (const [id,managers] of projectList) {
    record('projects',id,{'项目名称':id,'负责PM':managers.map(member => ({name:names[member]}))});
    for (const [index,member] of managers.entries()) {
      db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,id,member,'项目经理',index);
    }
    record('payments',id+'-payment',{'项目':{linkedRecordIds:[id]}});
    record('milestones',id+'-stage',{'所属项目':{linkedRecordIds:[id]}});
  }
  db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,'third','pm-1','销售',0);
  for (const [id,project,manager] of [['linked','second','pm-1'],['free1',null,'pm-1'],['free2',null,'pm-2']]) {
    record('ops',id,{'项目':{linkedRecordIds:project?[project]:[]}});
    db.prepare('INSERT INTO ops_members VALUES(?,?,?,?,?)').run(version,id,manager,'项目经理',0);
  }
  db.prepare('INSERT INTO ops_members VALUES(?,?,?,?,?)').run(version,'free2','pm-1','开发',0);
  const owner = {mode:'dingtalk',role:'owner',origin:'https://local.invalid',subject:'owner'};
  const pm = memberId => ({...owner,role:'pm',subject:memberId,memberId,name:'同名钉钉账号',projectIds:[]});
  const first = pm('pm-1'), second = pm('pm-2'), third = pm('pm-3');
  async function call(actor,method='GET',suffix='',payload,chunks) {
    const req = Readable.from(chunks ?? (payload ? [Buffer.from(JSON.stringify(payload))] : []));
    Object.assign(req,{method,url:'/api/workspace'+suffix,headers:{origin:actor.origin,'content-type':'application/json'}});
    let status, data;
    await handleWorkspace(req,{
      writeHead(code){status=code;},
      end(body){data=JSON.parse(body);}
    },file,actor);
    return {status,data};
  }
  const ids = (data,key) => data[key].map(row => row.id).sort();
  const before = (await call(first)).data;
  assert.deepEqual(ids(before,'projects'),['both']);
  assert.deepEqual(ids(before,'ops'),['free1']);
  assert.deepEqual(ids(before,'payments'),['both-payment']);
  assert.deepEqual(ids(before,'milestones'),['both-stage']);
  assert.deepEqual(ids((await call(second)).data,'ops'),['free2','linked']);
  assert.equal((await call(pm('unknown'))).status,403);
  const editOps = (actor,id) => call(actor,'PATCH','/ops/'+id,{version,revision:0,note:'续约'});
  assert.equal((await editOps(first,'free1')).status,200);
  assert.equal((await editOps(first,'free2')).status,403);
  assert.equal((await editOps(first,'linked')).status,403);
  assert.equal((await editOps(second,'linked')).status,200);
  const transfer = (id,revision,name) => call(owner,'PATCH','/projects/'+id,{version,revision,owner:name});
  assert.equal((await transfer('both',0,'陈一鸣、王三')).status,200);
  assert.deepEqual(ids((await call(first)).data,'projects'),[]);
  assert.deepEqual(ids((await call(third)).data,'projects'),['both','third']);
  assert.deepEqual(ids((await call(second)).data,'projects'),['both','second']);
  assert.equal((await call(first,'POST','/activities',{version,projectId:'both',kind:'跟进',body:'旧伙伴',requestId:randomUUID()})).status,403);
  const project = {version,requestId:randomUUID(),name:'自建',client:'客户',owner:'冒名',startDate:'2026-11-01',planEnd:'2026-12-01'};
  const created = await call(first,'POST','/projects',project);
  assert.equal(created.status,201);
  const own = created.data.project;
  assert.equal(own.owner,'陈一');
  assert.equal((await call(second,'PATCH','/projects/'+own.id,{version,revision:1,note:'越权'})).status,403);
  assert.equal((await transfer(own.id,1,'王三')).status,200);
  assert.equal((await call(first,'POST','/projects',project)).status,403);
  assert.ok(!ids((await call(first)).data,'projects').includes(own.id));
  assert.ok(ids((await call(third)).data,'projects').includes(own.id));
  const legacy = {...first,memberId:undefined,subject:'legacy',name:'陈一',projectIds:['second']};
  assert.deepEqual(ids((await call(legacy)).data,'projects'),['second']);
  const legacyProject = await call(legacy,'POST','/projects',{...project,requestId:randomUUID()});
  assert.equal(legacyProject.status,201);
  assert.ok(!ids((await call(first)).data,'projects').includes(legacyProject.data.project.id));

  const developer = {...third,developerSubject:'actual-developer',developerName:'调试开发者',name:'选中经理',verifyView:()=>true};
  const delegated = {...project,requestId:randomUUID()};
  const delegatedId = (await call(developer,'POST','/projects',delegated)).data.project.id;
  assert.equal((await call(developer,'POST','/projects',delegated)).status,200);
  const follow = {version,projectId:delegatedId,kind:'跟进',body:'核对',requestId:randomUUID()};
  const followed = await call(developer,'POST','/activities',follow);
  assert.equal(followed.status,201);
  assert.equal((await call(developer,'POST','/activities',follow)).status,200);
  const edit = (revision,note) => call(developer,'PATCH','/projects/'+delegatedId,{version,revision,note});
  assert.equal((await edit(1,'已核对')).status,200);
  assert.equal((await edit(1,'过期')).status,409);
  assert.equal((await edit(2,'已核对')).status,200);
  assert.equal((await editOps(developer,'free2')).status,403);
  assert.equal((await call(developer,'PATCH','/milestones/third-stage',{version,revision:0,status:'进行中'})).status,200);
  const actingSecond = {...second,developerSubject:developer.developerSubject,developerName:developer.developerName};
  assert.equal((await editOps(actingSecond,'free2')).status,200);
  let sameView = true;
  const oldActor = {...developer,verifyView:()=>sameView};
  async function* switchingBody() {
    yield Buffer.from('{"revision":2,');
    sameView = false;
    yield Buffer.from('"note":"旧身份写入","version":' + JSON.stringify(version) + '}');
  }
  const stale = await call(oldActor,'PATCH','/projects/'+delegatedId,undefined,switchingBody());
  assert.equal(stale.status,409);
  assert.equal(stale.data.code,'VIEW_CHANGED');
  assert.equal((await call(third)).data.projects.find(p => p.id === delegatedId).revision,2);
  const audit = db.prepare('SELECT * FROM workspace_developer_actions ORDER BY id').all();
  assert.deepEqual(audit.map(row=>[row.entity_type,row.entity_id,row.operation,row.revision]),[
    ['project',delegatedId,'create',1],['activity',followed.data.activity.id,'create',null],
    ['project',delegatedId,'update',2],['milestone','third-stage','update',1],['ops','free2','update',1]
  ]);
  for (const [i,row] of audit.entries()) {
    const target = i===4 ? actingSecond : developer;
    assert.equal(row.developer_subject,developer.developerSubject);
    assert.equal(row.developer_name,developer.developerName);
    assert.equal(row.acting_subject,target.subject);
    assert.equal(row.acting_name,target.name);
    assert.equal(row.source_version,version);
    assert.ok(row.occurred_at);
  }
  // A failed audit insert rolls the whole business transaction back.
  db.exec(`CREATE TRIGGER stop_audit BEFORE INSERT ON workspace_developer_actions
    BEGIN SELECT RAISE(ABORT,'test rollback'); END;`);
  assert.equal((await edit(2,'不应保存')).status,503);
  const unchanged = (await call(third)).data.projects.find(p => p.id === delegatedId);
  assert.deepEqual([unchanged.note,unchanged.revision],['已核对',2]);
});
