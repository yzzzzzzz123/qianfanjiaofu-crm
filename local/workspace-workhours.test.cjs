'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync,readdirSync}=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {readWorkhours,saveWorkhours,noteWorkhours,applyWorkhourTotals,readWorkhourAnalysis}=require('./workspace-workhours.cjs');

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  t.after(()=>db.close());
  const dir=path.join(__dirname,'migrations');
  for(const name of readdirSync(dir).filter(n=>n.endsWith('.sql')).sort()) db.exec(readFileSync(path.join(dir,name),'utf8'));
  const version='a'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-25',version);
  db.prepare('INSERT INTO current_import VALUES(1,?)').run(version);
  let i=0;
  function record(table,id,fields) {
    db.prepare('INSERT INTO '+table+'(version,record_id,position,record_json) VALUES(?,?,?,?)').run(version,id,++i,JSON.stringify({fields}));
  }
  for(const [id,name] of [['a','甲经理'],['b','乙经理'],['c','开发丙'],['d','销售丁'],['e','停用戊']]) record('members',id,{'姓名':name,'状态':id==='e'?'离职':'在职'});
  for(const [id,managers] of [['P',['a','b']],['Q',['b']],['R',['a']]]) {
    record('projects',id,{'项目名称':id,'新系统实际人天':id==='Q'?2:null});
    const bindings=[...managers.map(m=>[m,'项目经理']),['c','开发'],['d','销售'],['e','开发']];
    for(const [idx,[m,role]] of bindings.entries()) db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,id,m,role,idx);
  }
  const projects=[{id:'P',name:'交付P',owner:'甲经理、乙经理',estimatedDays:2},{id:'Q',name:'项目Q',owner:'乙经理'},{id:'R',name:'项目R',owner:'甲经理'}];
  const actor={subject:'account:a',name:'甲经理',role:'pm',developerSubject:'dev',developerName:'测试开发者'};
  function add(overrides={},scope=projects,user=actor) {
    const body={version,requestId:randomUUID(),projectId:'P',memberId:'a',date:'2026-11-24',hours:8,workType:'开发',content:'工作说明',...overrides};
    return saveWorkhours(db,user,scope,body);
  }
  function imported(id,project,person,role,hours,date='2026-11-24') {
    record('timesheets',id,{'项目':{linkedRecordIds:[project]},'日期':date,'工时数':hours,'填报人':[{name:person}],'工作内容':'原始记录','工作类型':'交付实施','投入角色':role});
  }
  return {db,version,record,projects,actor,add,imported};
}
const http=status=>error=>error.status===status;
test('经理代录开发 16 小时和经理 8 小时合计 3 人天，保留实际投入和录入身份，重试不重复',t=>{
  const {db,projects,actor,add}=fixture(t);
  const req=randomUUID(), first=add({requestId:req,memberId:'c',hours:16});
  assert.equal(first.status,201);
  assert.equal(add({requestId:req,memberId:'c',hours:16}).status,200);
  assert.throws(()=>add({requestId:req,memberId:'c',hours:15}),http(409));
  add();
  applyWorkhourTotals(db,projects);applyWorkhourTotals(db,projects);
  assert.deepEqual(projects.map(p=>p.actualDays),[3,2,null]);
  const res=readWorkhours(db,actor,[projects[0]]);
  assert.deepEqual(res.projects[0].people.map(m=>m.id),['a','b','c']);
  assert.equal(res.rows.length,2);
  const r=res.rows.find(r=>r.memberId==='c');
  assert.deepEqual([r.contributionRole,r.memberName,r.recorderName],['开发','开发丙','甲经理']);
  assert.equal(readWorkhours(db,actor,projects,new URLSearchParams({requestId:req})).rows[0].id,first.data.workhour.id);
  assert.equal(readWorkhours(db,{...actor,subject:'someone-else'},projects,new URLSearchParams({requestId:req})).rows.length,0);
  assert.deepEqual({...db.prepare('SELECT recorder_subject,operator_subject FROM workspace_workhours WHERE id=?').get(r.id)},{recorder_subject:'account:a',operator_subject:'dev'});
  assert.equal(readWorkhours(db,actor,projects,new URLSearchParams({from:'2026-11-24',to:'2026-11-24',project:'P',member:'c',kind:'开发'})).rows.length,1);
  assert.throws(()=>readWorkhours(db,actor,[projects[0]],new URLSearchParams({project:'Q'})),http(403));
  assert.throws(()=>add({projectId:'Q'},[projects[0]]),http(403));
});
test('跨项目上限含不可见项目及原表工时、按人按日汇总，小数恰满可保存',t=>{
  const {db,projects,actor,add,imported}=fixture(t);
  imported('legacy','Q','开发丙','开发',7.75);
  add({hours:10.25,memberId:'c'});
  add({projectId:'R',hours:6,memberId:'c'});
  assert.throws(()=>add({hours:.001,memberId:'c'},[projects[0]]),http(400));
  add({hours:24,memberId:'c',date:'2026-11-25'});
  add({hours:24,memberId:'a'});
  assert.equal(readWorkhours(db,actor,[projects[0]]).rows.some(r=>r.projectId==='Q'),false);
  applyWorkhourTotals(db,projects);
  assert.equal(projects[1].actualDays,2);
});
test('日期、人员、项目和工种校验，销售不计入，有效历史工时和备注跨转交保留',t=>{
  const {db,version,projects,actor,add,imported}=fixture(t);
  for(const fields of [{hours:0},{hours:25},{hours:-1},{hours:'8'},{memberId:'e'},{workType:'回款'},{date:'2026-02-29'},{date:'昨日'},{content:' '}]) {
    assert.throws(()=>add(fields),http(400));
  }
  assert.throws(()=>add({version:'older'}),http(409));
  assert.throws(()=>add({},[{...projects[0],closed:true}]),http(403));
  imported('from-before','P','开发丙','开发',8);
  imported('sales','P','销售丁','销售',16);
  const mine=add({memberId:'c',hours:8});
  db.prepare('DELETE FROM project_members WHERE project_id=? AND member_id=?').run('P','c');
  projects[0].owner='乙经理';
  assert.equal(add({memberId:'c',date:'2026-11-25'}).data.workhour.contributionRole,'开发');
  assert.equal(add({memberId:'d',date:'2026-11-25'}).data.workhour.contributionRole,'销售');
  applyWorkhourTotals(db,projects);
  assert.equal(projects[0].actualDays,3);
  const changed=noteWorkhours(db,actor,projects,'source:from-before',{version,revision:0,projectId:'P',content:'经确认的说明'});
  assert.equal(changed.data.workhour.revision,1);
  assert.throws(()=>noteWorkhours(db,actor,projects,'source:from-before',{version,revision:0,projectId:'P',content:'覆盖'}),http(409));
  const rows=readWorkhours(db,actor,projects).rows;
  assert.equal(rows.find(r=>r.id==='source:from-before').content,'经确认的说明');
  assert.equal(rows.find(r=>r.id===mine.data.workhour.id).contributionRole,'开发');
});
test('项目可为非关联成员批量填报，每人分别写入、按名单核对重试及整批校验',t=>{
  const {db,projects,actor,add}=fixture(t);
  const requestId=randomUUID();
  const input={projectId:'R',memberIds:['a','b','d'],hours:4,requestId};
  const save=body=>{const payload={...body};delete payload.memberId;return saveWorkhours(db,actor,projects,payload);};
  const version=db.prepare('SELECT version FROM current_import').get().version;
  const body={version,date:'2026-11-24',workType:'开发',content:'协同交付',...input};
  const first=save(body);
  assert.equal(first.status,201);
  assert.deepEqual(first.data.workhours.map(r=>[r.memberId,r.hours]),[['a',4],['b',4],['d',4]]);
  assert.equal(save({...body,memberIds:['d','b','a']}).status,200);
  assert.throws(()=>save({...body,memberIds:['a','b']}),http(409));
  const receipt=readWorkhours(db,actor,projects,new URLSearchParams({requestId}));
  assert.equal(receipt.rows.length,3);
  add({memberId:'c',hours:24});
  const failed=randomUUID();
  assert.throws(()=>save({...body,requestId:failed,memberIds:['a','c']}),http(400));
  assert.equal(readWorkhours(db,actor,projects,new URLSearchParams({requestId:failed})).rows.length,0);
});
test('每日投入按现任经理分组，多经理共管项目分别可查，热力图和自然周按发生日归集',t=>{
  const {db,projects,actor,add}=fixture(t);
  add();add({memberId:'c',hours:16});add({memberId:'b',hours:2,projectId:'Q'});
  const base={date:'2026-11-24',from:'2026-11-21',to:'2026-11-26',scope:'team',weekFrom:'2026-01-01',weekTo:'2026-11-25'};
  const result=readWorkhourAnalysis(db,actor,projects,new URLSearchParams(base));
  const a=result.daily.find(m=>m.id==='a'),b=result.daily.find(m=>m.id==='b');
  assert.equal(a.personal[0].hours,8);
  assert.equal(a.team.reduce((s,r)=>s+r.hours,0),24);
  assert.equal(b.team.reduce((s,r)=>s+r.hours,0),26);
  assert.deepEqual(result.heat.find(m=>m.id==='a').hours,[null,null,null,24,null,null]);
  assert.equal(result.weekly.weeks.length,26);
  assert.equal(result.weekly.rows.find(r=>r.id==='c').hours,16);
  assert.throws(()=>readWorkhourAnalysis(db,actor,projects,new URLSearchParams({...base,from:'2026-01-01'})),http(400));
  const archived=readWorkhourAnalysis(db,actor,[{...projects[0],closed:true},projects[1]],new URLSearchParams({...base,manager:'b'}));
  assert.equal(archived.daily[0].team.length,1);
  const filtered=new URLSearchParams({...base,weekFrom:'2026-11-25',weekTo:'2026-11-26'});
  filtered.append('scopeProject','P');filtered.append('scopeProject','R');
  const selected=readWorkhourAnalysis(db,actor,projects,filtered);
  assert.equal(selected.weekly.rows.reduce((s,r)=>s+r.hours,0),0);
  assert.equal(selected.daily.find(r=>r.id==='b').team.length,2);
  filtered.delete('scopeProject');filtered.append('scopeProject','');
  assert.equal(readWorkhourAnalysis(db,actor,projects,filtered).weekly.rows.length,0);
});
