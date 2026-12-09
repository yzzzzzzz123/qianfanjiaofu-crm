'use strict';

const {readFileSync} = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const assert = require('node:assert/strict');
const test = require('node:test');
const {createWorkspaceMinutes} = require('./workspace-minutes.cjs');
const {runOnServer,syncDueSources} = require('./minutes-auto-sync.cjs');
const {minutesWindow} = require('./minutes-schedule.cjs');

const roster=[{subject:'member-a',name:'陈经理',role:'owner'},{subject:'member-b',name:'李经理',role:'pm'},
  {subject:'member-c',name:'张经理',role:'pm'}];
const actors=roster.map(m=>({...m,minutesMembers:roster,minutesMember:{
  corpId:'org',userId:'user-'+m.subject,unionId:'union-'+m.subject}}));

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const f of require('node:fs').readdirSync(path.join(__dirname,'migrations')).sort()) {
    db.exec(readFileSync(path.join(__dirname,'migrations',f),'utf8'));
  }
  function withDb(database,write,fn) {
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    try {const result=fn(db);db.exec('COMMIT');return result;}
    catch (err) {db.exec('ROLLBACK');throw err;}
  }
  const authorized=new Map(), cancelled=[], released=[];
  const provider={
    async begin({flowId}) {
      return {url:'https://login.dingtalk.com/mock/'+flowId,code:'X123',expiresAt:new Date(Date.now()+120000).toISOString()};
    },
    async poll({flowId}) {return authorized.get(flowId) || null;},
    async cancel({flowId}) {cancelled.push(flowId);},
    async read({member}) {return {complete:true,records:[{id:'same-external-id',title:'会议 '+member.subject,date:'2026-11-25',
      summary:'纪要 '+member.subject,url:'https://shanji.dingtalk.com/app/transcribes/one'}]};},
    async release({credentialRef}) {released.push(credentialRef);}
  };
  const service=now=>createWorkspaceMinutes({database:'memory',withDb,provider,now});
  const api=service();
  function approve(flowId,actual) {
    authorized.set(flowId,{identity:{...actual.minutesMember,name:actual.name,organization:'示例组织'},credentialRef:flowId});
  }
  async function connect(actor) {
    const {pending}=await api.begin(actor);
    approve(pending.flowId,actor);
    const result=await api.poll(actor,{flowId:pending.flowId});
    return {...result,flowId:pending.flowId};
  }
  return {db,provider,api,service,approve,connect,cancelled,released};
}
const status=s=>err=>err.status===s;

test('服务器定时同步匹配在职本人，分页断点跨进程，失败退避至恢复，完成后重叠回读',async t=>{
  const {db,provider,service,connect}=fixture(t),[,actor,other]=actors;
  let now=Date.parse('2026-11-23T03:00:00Z');
  const tick=()=>syncDueSources(service(()=>now),()=>[actor]);
  const {sourceId}=await connect(actor);
  await connect(other);
  const calls=[];
  provider.readIncremental=async ({member,cursor,from,to,loadRecords})=>{
    calls.push({subject:member.subject,cursor,from,to});
    if (calls.length===2) throw new Error('temporary upstream failure');
    const {pending}=loadRecords(['one']);
    assert.deepEqual(pending,[]);
    return {complete:true,records:[{id:'one',title:'会议',summary:cursor?'保留并补齐':null}],next:cursor || calls.length>3?'':'page-two'};
  };
  assert.equal((await tick()).continuing,1);
  const progress=()=>db.prepare('SELECT * FROM minutes_sync_progress WHERE source_id=?').get(sourceId);
  assert.equal(progress().cursor,'page-two');
  assert.equal(progress().synced_until,null);
  assert.deepEqual(service().read(actor).records[0].pendingArtifacts,['summary']);
  now+=60000;
  assert.equal((await tick()).failed,1);
  assert.equal(progress().cursor,'page-two');
  now+=4*60000;
  assert.equal((await tick()).complete,0);
  assert.equal(calls.length,2);
  now+=60000;
  assert.equal((await tick()).complete,1);
  assert.equal(progress().synced_until,calls[0].to);
  assert.equal(calls[2].to,calls[0].to);
  assert.equal(service().read(actor).records[0].summary,'保留并补齐');
  assert.equal(service().read(other).records.length,0);
  now+=5*60000;
  assert.equal((await tick()).complete,1);
  assert.equal(calls[3].from,'2026-11-15T16:00:00.000Z');
  assert.equal(minutesWindow('2026-11-01T00:00:00.000Z',now).from,'2026-10-31T00:00:00.000Z');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM minutes_actions WHERE operator_subject='delivery-crm-minutes-scheduler' AND operation='sync'").get().n,2);
  assert.equal(runOnServer(path.resolve(__dirname,'..')),false);
});

test('增量读取过程中停用成员时，旧请求无法保存听记',async t=>{
  const {provider,connect,service}=fixture(t),actor=actors[1];
  const {sourceId}=await connect(actor);
  let active=true,unlock;
  provider.readIncremental=async()=>{
    await new Promise(resolve=>{unlock=resolve;});
    return {complete:true,next:'',records:[{id:'blocked',title:'不保存'}]};
  };
  const task=service().syncIncremental({...actor,verifyView:()=>active},sourceId);
  active=false;
  unlock();
  await assert.rejects(task,status(409));
  assert.equal(service().read(actor).records.length,0);
});

test('同一项目经理的两个本人授权组织独立续读，重复授权保留原来源',async t=>{
  const {db,api,provider,approve,connect,service}=fixture(t),[admin,actor,other]=actors;
  const original=await connect(actor);
  const organization={...actor,minutesMember:{...actor.minutesMember,corpId:'dingOTHER',userId:'other-profile'}};
  const {pending}=await api.begin(actor);
  approve(pending.flowId,organization);
  const extra=await api.poll(actor,{flowId:pending.flowId});
  assert.notEqual(extra.sourceId,original.sourceId);
  const calls=[];
  provider.readIncremental=async ({member,identity})=>{
    assert.deepEqual([member.corpId,member.userId],[actor.minutesMember.corpId,actor.minutesMember.userId]);
    calls.push(identity.corpId);
    return {complete:true,records:[{id:'same-upstream-id',title:'组织听记 '+identity.corpId}],next:''};
  };
  const running=service(()=>Date.parse('2026-11-27T04:00:00Z'));
  assert.deepEqual(await syncDueSources(running,()=>[actor]),{complete:2,continuing:0,skipped:0,failed:0});
  assert.deepEqual(calls.sort(),['dingOTHER','org']);
  assert.equal(api.read(actor).records.length,2);
  assert.equal(api.read(admin,{owner:actor.subject}).records.length,2);
  assert.equal(api.read(other).records.length,0);
  const before=db.prepare('SELECT * FROM minutes_sources WHERE id=?').get(original.sourceId);
  const duplicate=await api.begin(actor);
  approve(duplicate.pending.flowId,actor);
  await assert.rejects(api.poll(actor,{flowId:duplicate.pending.flowId}),{code:'MINUTES_ORG_CONNECTED'});
  assert.deepEqual(db.prepare('SELECT * FROM minutes_sources WHERE id=?').get(original.sourceId),before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM minutes_sync_progress').get().n,2);
});

test('一次性收录保留已有摘要，单独标记上游尚未读到的内容',async t=>{
  const {api,provider,connect}=fixture(t),actor=actors[1];
  const {sourceId}=await connect(actor);
  await api.sync(actor,{sourceId});
  const recorded=api.read(actor).records[0];
  provider.read=async()=>({complete:true,records:[
    {id:recorded.id,title:recorded.title,summary:null,keywords:'新关键词'},
    {id:'missing-artifact',title:'待补摘要',summary:null}
  ]});
  assert.deepEqual(await api.sync(actor,{sourceId}),{count:2,pendingCount:2,sourceId});
  const rows=api.read(actor).records;
  assert.equal(rows.find(row=>row.id===recorded.id).summary,recorded.summary);
  assert.equal(rows.find(row=>row.id===recorded.id).keywords,'新关键词');
  assert.deepEqual(rows.find(row=>row.id==='missing-artifact').pendingArtifacts,['summary']);
});

test('删除本人未关联听记后，进行中的分页与重新收录都跳过删除记录',async t=>{
  const {db,api,connect,provider,service}=fixture(t),[,actor,other]=actors;
  const mine=await connect(actor),theirs=await connect(other);
  for(const [member,source] of [[actor,mine],[other,theirs]]) await api.sync(member,{sourceId:source.sourceId});
  const [row]=api.read(actor).records;
  const input={sourceId:mine.sourceId,recordId:row.id,recordVersion:row.deleteVersion,confirmed:true};
  assert.throws(()=>api.remove(other,input),status(404));
  assert.throws(()=>api.remove(actor,{...input,confirmed:false}),status(400));
  assert.throws(()=>api.remove(actor,{...input,recordVersion:'0'.repeat(64)}),status(409));

  let finishRead;
  provider.readIncremental=()=>new Promise(resolve=>{finishRead=resolve;});
  const incremental=service().syncIncremental(actor,mine.sourceId);
  const acting={...actor,developerSubject:'operator',developerName:'开发者'};
  const deleted={sourceId:input.sourceId,recordId:input.recordId,deleted:true};
  assert.deepEqual(api.remove(acting,input),deleted);
  assert.deepEqual(api.remove(acting,input),deleted);
  finishRead({complete:true,next:'',records:[{id:row.id,title:row.title}]});
  assert.deepEqual(await incremental,{status:'complete',count:0});
  assert.deepEqual(await api.sync(actor,{sourceId:mine.sourceId}),{count:0,sourceId:mine.sourceId});
  assert.equal(api.read(actor).records.length,0);
  assert.deepEqual(api.read(other).records.map(record=>record.id),[row.id]);
  const audit=db.prepare("SELECT * FROM workspace_record_deletions WHERE kind='minutes'").all();
  assert.equal(audit.length,1);
  assert.equal(audit[0].operator_subject,'operator');
  assert.equal(audit[0].acting_subject,actor.subject);
  assert.equal(JSON.parse(audit[0].snapshot).summary,row.summary);
});

test('personal records follow the effective business account, independently of project and developer identity',async t=>{
  const {db,api,provider,approve,connect,released}=fixture(t),[admin,b,c]=actors;
  const acting={...b,developerSubject:'developer-d',developerName:'开发者丁'};
  assert.deepEqual(api.read(admin).members.map(m=>m.id),roster.map(m=>m.subject));
  assert.deepEqual(api.read(acting).members.map(m=>m.id),[b.subject]);
  assert.throws(()=>api.read({...admin,role:'developer'}),status(403));
  assert.throws(()=>api.read({name:'本机用户',role:'owner'}),status(403));
  const s=await connect(acting);
  assert.deepEqual(await api.poll(acting,{flowId:s.flowId}),{status:'connected',pending:null,sourceId:s.sourceId});
  await assert.rejects(api.sync(admin,{sourceId:s.sourceId}),status(403));
  const start=await api.begin(c);
  approve(start.pending.flowId,b);
  await assert.rejects(api.poll(c,{flowId:start.pending.flowId}),status(403));
  assert.equal(api.read(c).pending,null);
  assert.deepEqual(api.read(c).sources,[]);
  const a=await connect(c);
  assert.throws(()=>api.sync(acting,{sourceId:a.sourceId,owner:c.subject}),status(400));
  await assert.rejects(api.sync(acting,{sourceId:a.sourceId}),status(404));
  await assert.rejects(api.sync(c,{sourceId:s.sourceId}),status(404));
  for (const [actor,source] of [[c,a],[acting,s],[acting,s]]) {
    assert.deepEqual(await api.sync(actor,{sourceId:source.sourceId}),{count:1,sourceId:source.sourceId});
  }
  assert.equal(api.read(admin).records.length,2);
  assert.deepEqual(api.read(admin,{owner:b.subject}).records.map(r=>r.title),['会议 '+b.subject]);
  assert.equal(api.read(admin,{owner:b.subject}).sources.length,2);
  assert.throws(()=>api.read(acting,{owner:admin.subject}),status(403));
  assert.deepEqual(api.read(acting).records.map(r=>[r.id,r.ownerId,r.ownerName]),[['same-external-id',b.subject,b.name]]);
  assert.deepEqual(api.read(c).records.map(r=>r.ownerId),[c.subject]);
  assert.ok(!JSON.stringify(api.read(admin)).includes('user-member-'));
  const logs=db.prepare('SELECT operator_subject,owner_subject FROM minutes_actions WHERE operation=? AND target_id=?')
    .all('sync',s.sourceId);
  assert.ok(logs.every(r=>r.operator_subject==='developer-d' && r.owner_subject===b.subject));
  const old=await api.begin(acting);
  assert.deepEqual((await api.begin(acting)).pending,old.pending);
  assert.equal((await api.poll(acting,{flowId:old.pending.flowId})).status,'pending');
  await assert.rejects(api.cancel(admin,{flowId:old.pending.flowId}),status(403));
  await api.cancel(acting,{flowId:old.pending.flowId});
  await assert.rejects(api.poll(acting,{flowId:old.pending.flowId}),status(404));
  await api.disconnect(acting,{sourceId:s.sourceId});
  assert.ok(released.includes(s.flowId));
  assert.equal(api.read(acting).sources[0].status,'disconnected');
  assert.equal(api.read(acting).records.length,1);
  await assert.rejects(api.sync(acting,{sourceId:s.sourceId}),status(409));
  const again=await connect(acting);
  assert.equal(again.sourceId,s.sourceId);
  provider.read=async()=>({complete:true,records:[{id:'same-external-id',title:'更新内容'}]});
  await api.sync(acting,{sourceId:s.sourceId});
  assert.deepEqual(api.read(acting).records.map(r=>r.title),['更新内容']);
});

test('管理员无需个人听记连接即可查看所有成员，个人连接操作全部在后端拒绝',async t=>{
  const {db,api,provider,connect}=fixture(t),[admin,b,c]=actors;
  for (const member of [b,c]) {
    const source=await connect(member);
    await api.sync(member,{sourceId:source.sourceId});
  }
  for (const method of ['begin','poll','cancel','read','release']) {
    provider[method]=async()=>assert.fail('管理员的个人连接操作不应调用钉钉');
  }
  const before=db.prepare('SELECT * FROM minutes_actions ORDER BY id').all();
  assert.deepEqual(api.read(admin).records.map(r=>r.ownerId).sort(),[b.subject,c.subject].sort());
  assert.equal(api.read(admin).sources.some(s=>s.ownerId===admin.subject),false);
  assert.equal(api.read(admin).pending,null);
  for (const actor of [admin,{...admin,name:'另一管理员',developerSubject:'operator'}]) {
    for (const [operation,body] of [['begin',{}],['poll',{flowId:'fixture-flow'}],['cancel',{flowId:'fixture-flow'}],
      ['sync',{sourceId:'fixture-source'}],['disconnect',{sourceId:'fixture-source'}]]) {
      await assert.rejects(api[operation](actor,body),status(403));
    }
  }
  assert.deepEqual(db.prepare('SELECT * FROM minutes_actions ORDER BY id').all(),before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM minutes_authorizations').get().n,0);
  for (const [member,other] of [[b,c],[c,b]]) {
    const own=api.read(member);
    assert.deepEqual(own.members.map(m=>m.id),[member.subject]);
    assert.deepEqual(own.sources.map(s=>s.ownerId),[member.subject]);
    assert.deepEqual(own.records.map(r=>r.ownerId),[member.subject]);
    assert.throws(()=>api.read(member,{owner:other.subject}),status(403));
  }
});

test('stale sessions and incomplete, cancelled or superseded reads cannot alter saved minutes',async t=>{
  const {db,api,service,provider,connect}=fixture(t);
  let current=true;
  const actor={...actors[1],verifyView:()=>current};
  const authorized=await connect(actor), input={sourceId:authorized.sourceId};
  await api.sync(actor,input);
  const before=api.read(actor).records;
  for (const result of [{complete:false,records:[{id:'bad'}]},
    {complete:true,records:[{id:'new'},{}]},
    {complete:true,records:[{id:'mine',title:'one'},{id:'mine',title:'two'}]}]) {
    provider.read=async()=>result;
    await assert.rejects(api.sync(actor,input),status(502));
    assert.deepEqual(api.read(actor).records,before);
  }
  provider.read=async()=>{current=false;return {complete:true,records:[{id:'stale'}]};};
  await assert.rejects(api.sync(actor,input),err=>err.code==='VIEW_CHANGED');
  current=true;
  assert.deepEqual(api.read(actor).records,before);
  let finish;
  provider.read=()=>new Promise(resolve=>{finish=resolve;});
  const reading=api.sync(actor,input);
  await assert.rejects(api.sync(actor,input),status(409));
  // Simulate another request handler/process with independent in-flight state and the same SQLite database.
  await service().disconnect(actor,input);
  finish({complete:true,records:[{id:'late'}]});
  await assert.rejects(reading,status(409));
  assert.deepEqual(api.read(actor).records,before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM minutes_actions WHERE operation='sync'").get().n,1);
});

test('cancelled credentials remain eligible for cleanup after a filesystem outage',async t=>{
  const {db,api,provider,released}=fixture(t),actor=actors[1];
  const {pending}=await api.begin(actor);
  provider.cancel=async()=>{throw new Error('fixture cleanup failed');};
  await assert.rejects(api.cancel(actor,{flowId:pending.flowId}),/fixture cleanup/);
  assert.equal(api.read(actor).pending,null);
  assert.equal(db.prepare('SELECT owner_subject FROM minutes_retired_credentials WHERE credential_ref=?').get(pending.flowId).owner_subject,actor.subject);
  const replacement=await api.begin(actor);
  assert.notEqual(replacement.pending.flowId,pending.flowId);
  assert.deepEqual(released,[pending.flowId]);
});
test('expired upstream accounts disconnect without losing previously imported records',async t=>{
  const {api,provider,connect,released}=fixture(t),actor=actors[1],source=await connect(actor);
  const input={sourceId:source.sourceId};
  await api.sync(actor,input);
  provider.read=async()=>{throw Object.assign(new Error('network'),{status:502,code:'MINUTES_UPSTREAM'});};
  await assert.rejects(api.sync(actor,input),status(502));
  assert.equal(api.read(actor).sources[0].status,'connected');
  provider.read=async()=>{throw Object.assign(new Error('expired'),{status:401,code:'MINUTES_AUTH_EXPIRED'});};
  await assert.rejects(api.sync(actor,input),status(401));
  assert.equal(api.read(actor).sources[0].status,'disconnected');
  assert.equal(api.read(actor).records.length,1);
  assert.deepEqual(released,[source.flowId]);
});
