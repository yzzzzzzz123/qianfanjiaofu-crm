'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {Readable}=require('node:stream');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {handleWorkspace}=require('./workspace-db.cjs');
const {attachPaymentTotals}=require('./workspace-payments.cjs');

test('contract history and known-overdue installments remain different measures',()=>{
  function totals(historic,rows) {
    const project={id:'p',contract:36000,collected:historic};
    const payments=rows.map(r=>({projectId:'p',due:10000,dueDate:'2020-01-01',...r}));
    attachPaymentTotals([project],payments,'2026-11-25');
    return {project,payments};
  }
  const clean=totals(0,[{imported:1,originalReceived:0,received:3000}]);
  assert.equal(clean.project.contractBalance,33000);
  assert.equal(clean.project.overdue,7000);
  assert.equal(clean.payments[0].balance,7000);
  const incomplete=totals(8000,[{imported:1,received:null,originalReceived:null}]);
  assert.equal(incomplete.project.collected,8000);
  assert.equal(incomplete.payments[0].overdue,null);
  const conflict=totals(8000,[{imported:1,originalReceived:null,received:3000}]);
  assert.equal(conflict.project.collected,null);
  assert.equal(conflict.project.reportedCollected,8000);
  assert.equal(conflict.project.contractBalance,null);
  assert.equal(conflict.project.overdue,7000);
  const historicalWithoutInstallments=totals(8000,[{received:3000}]);
  assert.equal(historicalWithoutInstallments.project.collected,null);
  const unknownOriginal=totals(0,[{imported:1,received:0,originalReceived:null},{received:3000}]);
  assert.equal(unknownOriginal.project.collected,null);
  const unknownInstallment=totals(0,[{received:null},{received:3000}]);
  assert.equal(unknownInstallment.project.contractBalance,null);
  const dates=totals(null,[{received:0,dueDate:'2026-11-25'},{received:0,dueDate:'2026-11-26'},
    {received:0,dueDate:null},{received:0,due:0}]);
  assert.deepEqual(dates.payments.map(r=>r.overdue),[0,0,null,0]);
});

test('分期逐笔实收收齐整个合同可确定余额，历史原始分期缺项不再阻断',()=>{
  const rows=[{due:18900,received:18900,originalReceived:18900},
    {due:11340,received:11340,originalReceived:null},{due:7560,received:7560,originalReceived:null}];
  function totals(last={},historic=18900,deleted=[]) {
    const project={id:'p',contract:37800,collected:historic};
    const payments=rows.map((row,index)=>({projectId:'p',imported:1,...row,...(index===2 && last)}));
    attachPaymentTotals([project],payments,'2026-12-08',deleted);
    return project;
  }
  const settled=totals();
  assert.equal(settled.reportedCollected,18900);
  assert.equal(settled.collected,37800);
  assert.equal(settled.contractBalance,0);
  assert.equal(settled.collectionBasis,'分期实收');
  assert.equal(settled.paymentNeedsReview,false);
  for(const project of [totals({received:7500}),totals({due:null}),totals({received:null}),
    totals({sourceChanged:1}),totals({},40000),totals({},18900,[{projectId:'p',imported:1,originalReceived:null}])]) {
    assert.equal(project.collectionBasis,'待核实');
    assert.equal(project.contractBalance,null);
  }
});

test('导入计划和单独录入的尾款可逐笔核对，未知与有歧义的分期继续待核实',()=>{
  const plans=[
    {id:'first',stage:'首付款',due:107555,received:107555,originalReceived:107555,imported:1},
    {id:'plan',stage:'尾款',due:10440,received:null,originalReceived:null,imported:1,dueDate:'2026-12-01'},
  ];
  const receipt={id:'receipt',stage:'尾款',due:10440,received:10440,receivedDate:'2026-12-08'};
  function rollup(rows,historic=107555,contract=117995,deleted=[]) {
    const p={id:'p',contract,collected:historic};
    const payments=rows.map(r=>({projectId:'p',...r}));
    attachPaymentTotals([p],payments,'2026-12-11',deleted);
    return {p,payments};
  }
  const {p,payments}=rollup([...plans,receipt]);
  assert.equal(p.collected,117995);
  assert.equal(p.contractBalance,0);
  assert.equal(p.paymentNeedsReview,false);
  assert.equal(payments[1].separateReceiptId,'receipt');
  assert.equal(payments[1].received,null);
  assert.equal(payments[2].received,10440);
  const partial=rollup([...plans,{...receipt,received:5000.25}]);
  assert.equal(partial.p.collected,112555.25);
  assert.equal(partial.p.contractBalance,5439.75);
  assert.equal(partial.p.overdue,5439.75);
  assert.equal(partial.payments[2].dueDate,undefined);
  for(const input of [
    [[...plans,{...receipt,stage:'二期'}]], [[...plans,{...receipt,due:11000}]],
    [[...plans,{...receipt,dueDate:'2026-12-02'}]], [[...plans,receipt,receipt]],
    [[...plans,receipt],100000], [[...plans,receipt],107555,120000],
    [[plans[0],{...plans[1],sourceChanged:1},receipt]],
    [[plans[0],{...plans[1],revision:1},receipt]],
    [[...plans,receipt],107555,117995,[{projectId:'p',imported:1}]],
    [[{...plans[0],stage:'尾款',due:10440,received:10440,originalReceived:10440},plans[1],receipt],10440,20880],
  ]) {
    const unresolved=rollup(...input);
    assert.equal(unresolved.p.contractBalance,null);
    assert.ok(unresolved.payments.every(r=>!r.separateReceiptId));
  }
});

test('authorized payment create and edit survive reload without altering imported evidence',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-payment-'));
  const file=path.join(dir,'test.sqlite3');
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  db.exec('PRAGMA application_id=0x514a4643;PRAGMA foreign_keys=ON');
  const migrationDir=path.join(__dirname,'migrations');
  for(const f of fs.readdirSync(migrationDir).sort()) db.exec(fs.readFileSync(path.join(migrationDir,f),'utf8'));
  const version='a'.repeat(64);
  db.prepare('INSERT INTO import_versions(version,as_of,content_sha256) VALUES(?,?,?)').run(version,'2026-11-23',version);
  db.prepare('INSERT INTO current_import VALUES(1,?)').run(version);
  for(const [i,id] of ['p','other'].entries()) db.prepare('INSERT INTO projects(version,record_id,position,record_json,contract_cents,collected_cents) VALUES(?,?,?,?,?,?)')
    .run(version,id,i,JSON.stringify({fields:{项目名称:id}}),3600000,0);
  db.prepare('INSERT INTO payments(version,record_id,position,record_json,receivable_cents,received_cents) VALUES(?,?,?,?,?,?)')
    .run(version,'imported',0,JSON.stringify({fields:{项目:{linkedRecordIds:['p']},期次:'首期',应收日期:'2020-01-01'}}),1000000,0);
  const pm={role:'pm',origin:'https://local.invalid',name:'测试经理',subject:'test-pm',projectIds:['p'],
    developerSubject:'operator',developerName:'测试开发者'};
  async function call(suffix='',method='GET',payload,actor=pm) {
    const req=Readable.from(payload?[Buffer.from(JSON.stringify(payload))]:[]);
    Object.assign(req,{method,url:'/api/workspace'+suffix,headers:{origin:actor.origin,'content-type':'application/json'}});
    let status,data;
    await handleWorkspace(req,{writeHead(s){status=s;},end(b){data=JSON.parse(b);}},file,actor);
    return {status,data};
  }
  const edit=(rev,changes)=>call('/payments/imported','PATCH',{version,revision:rev,...changes});
  assert.equal((await edit(0,{received:'3000'})).status,200);
  assert.equal((await edit(0,{received:'4000'})).status,409);
  assert.equal((await edit(1,{received:'10000.01'})).status,400);
  for(const value of ['NaN',-1,'0.123','1e2']) assert.equal((await edit(1,{received:value})).status,400);
  assert.equal((await edit(1,{dueDate:'2026-02-30'})).status,400);
  const view=(await call()).data;
  assert.equal(view.projects.find(p=>p.id==='p').contractBalance,33000);
  assert.equal(view.payments[0].overdue,7000);
  assert.equal(db.prepare('SELECT received_cents FROM payments').get().received_cents,0);
  const add={version,requestId:randomUUID(),projectId:'p',stage:'尾款',due:'12.34',received:''};
  const created=await call('/payments','POST',add);
  assert.equal(created.status,201);
  assert.equal(created.data.payment.received,null);
  assert.equal((await call('/payments','POST',add)).status,200);
  const {id}=created.data.payment;
  assert.equal((await call('/payments/'+id,'PATCH',{version,revision:1,received:'0'})).status,200);
  assert.equal((await call()).data.payments.find(r=>r.id===id).received,0);
  const outsider={...pm,projectIds:['other'],subject:'another'};
  assert.equal((await call('/payments/'+id,'PATCH',{version,revision:2,due:'5'},outsider)).status,403);
  assert.equal((await call('/payments','POST',{...add,requestId:randomUUID(),projectId:'other'})).status,403);
  assert.deepEqual((await call('','GET',undefined,outsider)).data.payments,[]);
  assert.equal((await call('/payments/'+id,'PATCH',{version,revision:2,due:'5'},{...pm,verifyView:()=>false})).status,409);

  const first=await call('/payments','POST',{
    version,requestId:randomUUID(),projectId:'other',stage:'首付款',due:'10000',received:'3000.25'
  },outsider);
  assert.equal(first.status,201);
  const firstPaymentView=(await call('','GET',undefined,outsider)).data;
  const firstPaymentProject=firstPaymentView.projects.find(p=>p.id==='other');
  assert.equal(firstPaymentProject.reportedCollected,0);
  assert.equal(firstPaymentProject.collected,3000.25);
  assert.equal(firstPaymentProject.contractBalance,32999.75);
  assert.equal(firstPaymentProject.collectionBasis,'分期实收');
  assert.equal(firstPaymentView.payments.length,1);
  assert.equal(firstPaymentView.payments[0].id,first.data.payment.id);
  assert.deepEqual(db.prepare("SELECT operation FROM workspace_developer_actions WHERE entity_type='payment' ORDER BY id").all().map(r=>r.operation),['update','create','update','create']);
});
