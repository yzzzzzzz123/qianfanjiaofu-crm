'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function harness(){
  const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
  const ctx={console,document:{addEventListener(){}},localStorage:{removeItem(){}},URL,URLSearchParams,setTimeout,clearTimeout,queueMicrotask(){}};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/workload.js'),'utf8'),ctx);
  // Load the actual app functions without registering navigation or starting login/network requests.
  vm.runInContext(source.slice(0,source.indexOf('/* ---------------- Global events')),ctx);
  vm.runInContext(`globalThis.H={payAggList,payMini,viewPayments,projectIssues,dimScores,healthAdvice,projectDeadline,viewProjectDetail,
    set(projects,payments,milestones=[],ops=[]){state=emptyState();state.projects=projects;state.payments=payments;state.milestones=milestones;state.ops=ops;state.members=[{id:'pm',name:'虚构经理',role:'项目经理'}];currentUser={role:'owner'};viewPM='all';searchQ='';payFilter='全部';}
  };`,ctx);
  return ctx.H;
}

function project(id='p',extra={}){
  return {id,name:'虚构项目'+id,client:'虚构客户'+id,pmId:'pm',developerIds:[],status:'执行交付',contractStatus:'未补签',prodAmt:0,devAmt:36000,amount:36000,planEnd:'2099-12-31',...extra};
}
function payment(id,extra={}){
  return {id,projectId:'p',stage:'首付款',receivable:10000,received:3000,receivableDate:'2000-01-01',receivedDate:'',...extra};
}

test('合同未补签不覆盖真实回款逾期，回款页面与概览无合同补签提醒，项目风险仍保留',()=>{
  const h=harness(),p=project();h.set([p],[payment('partial')]);
  const unsigned=h.payAggList()[0];
  assert.equal(unsigned.risk,'逾期');assert.equal(unsigned.overdue,7000);assert.equal(unsigned.due,33000);
  assert.ok(h.projectIssues(p).some(x=>x.tag==='未补签'),'只清理回款视图，不抹掉项目合同风险');
  const unsignedPage=h.viewPayments(),unsignedMini=h.payMini();
  assert.doesNotMatch(unsignedPage,/未补签|高危/);
  assert.doesNotMatch(unsignedMini,/未补签|高危/);
  assert.match(unsignedPage,/到期未收 ¥7,000/);assert.match(unsignedMini,/逾期未收齐/);
  p.contractStatus='已签';
  assert.equal(h.payAggList()[0].risk,'逾期');assert.equal(h.payAggList()[0].overdue,7000);
  assert.equal(h.viewPayments(),unsignedPage,'签约状态不得改变回款卡片、筛选、徽标、负责人列或图表颜色');
  assert.equal(h.payMini(),unsignedMini);
  assert.ok(!h.projectIssues(p).some(x=>x.tag==='未补签'));
});

test('已到期未回款卡片只汇总已核实到期分期差额，排除未来、未知、已收齐与关闭项目',()=>{
  const h=harness();h.set([project(),project('p2'),project('closed',{closed:{type:'其他'}})],[
    payment('partial'),
    payment('future',{receivable:5000,received:0,receivableDate:'2099-12-31'}),
    payment('unknown',{receivable:9000,received:null}),
    payment('paid',{receivable:1000,received:1200}),
    payment('no-date',{receivable:3000,received:0,receivableDate:''}),
    payment('second',{projectId:'p2',receivable:1000,received:750}),
    payment('archived',{projectId:'closed',receivable:90000,received:0})
  ]);
  const agg=h.payAggList();assert.equal(agg.length,2);
  assert.equal(agg.find(x=>x.p.id==='p').overdue,7000);
  assert.equal(agg.find(x=>x.p.id==='p').unverified,true,'已知逾期与其他待核实分期可以并存');
  assert.equal(agg.find(x=>x.p.id==='p2').overdue,250);
  const html=h.viewPayments();
  assert.match(html,/<div class="k-label">已到期未回款<\/div><div class="k-val"[^>]*>¥7,250<\/div><div class="k-sub">已录分期中已核实的逾期差额 · 2 个项目<\/div>/);
  assert.match(html,/2 个项目存在到期未收齐款项/);
  assert.match(html,/到期未收 ¥7,000/);assert.match(html,/到期未收 ¥250/);
  assert.doesNotMatch(html,/未补签|高危|虚构项目closed/);
});

test('未补签不制造回款风险：按计划、资料待补、金额待核实各自判断',()=>{
  const h=harness(),cases=[
    {name:'无计划',payments:[],risk:'待补计划',label:'待补回款计划'},
    {name:'实收未知',payments:[payment('unknown',{received:null})],risk:'待核实',label:'回款待核实'},
    {name:'未来到期',payments:[payment('future',{received:0,receivableDate:'2099-12-31'})],risk:'',label:'计划内待回'},
    {name:'已收齐',payments:[payment('paid',{receivable:36000,received:36000})],risk:'',label:'已收齐'}
  ];
  for(const c of cases){
    const p=project();h.set([p],c.payments);
    assert.equal(h.payAggList()[0].risk,c.risk,c.name);assert.equal(h.payAggList()[0].overdue,0,c.name);
    const html=h.viewPayments(),mini=h.payMini();
    assert.match(html,/<div class="k-label">已到期未回款<\/div><div class="k-val"[^>]*>¥0<\/div>/,c.name);
    assert.ok(mini.includes(c.label),c.name);
    assert.doesNotMatch(html,/未补签|高危|存在到期未收齐款项/,c.name);
    p.contractStatus='已签';assert.equal(h.viewPayments(),html,c.name);assert.equal(h.payMini(),mini,c.name);
  }
});

test('交付已结束的项目不因过去计划完成日期误报整体超期',()=>{
  const h=harness();
  for(const extra of [
    {status:'运维中',actualEnd:'2000-02-01'},
    {status:'运维中'},
    {status:'已结项'},
    {actualEnd:'2000-02-01'},
    {closed:{type:'其他'}}
  ]){
    const p=project('p',{planEnd:'2000-01-01',contractStatus:'已签',...extra});h.set([p],[]);
    assert.ok(!h.projectIssues(p).some(x=>x.tag==='项目超期'),JSON.stringify(extra));
    assert.equal(h.dimScores(p).progress.score,100);
    assert.doesNotMatch(h.dimScores(p).progress.detail,/整体超期\(-/);
    assert.doesNotMatch(h.healthAdvice(p,{}),/已超计划周期/);
    assert.doesNotMatch(h.viewProjectDetail(p.id),/项目整体超期|已过仍未结项|已超计划周期/);
    assert.doesNotMatch(h.projectDeadline(p).note,/已延期/);
  }
});

test('交付结束不屏蔽未完成里程碑、应收逾期和运维到期',()=>{
  const h=harness();
  for(const status of ['运维中','已结项']){
    const p=project('p',{status,planEnd:'2000-01-01',actualEnd:'2000-02-01',contractStatus:'已签'});
    h.set([p],[payment('late')],[{id:'ms',projectId:'p',name:'未完成验收资料',status:'进行中',planDate:'2000-01-01'}],[{id:'op',projectId:'p',expiry:'2000-01-01'}]);
    const tags=h.projectIssues(p).map(x=>x.tag);
    for(const tag of ['里程碑延期','应收逾期','运维超期'])assert.ok(tags.includes(tag),status+' '+tag);
    assert.ok(!tags.includes('项目超期'));
    assert.equal(h.dimScores(p).progress.score,60);
    assert.match(h.dimScores(p).progress.detail,/里程碑延期1\/1/);
    assert.match(h.healthAdvice(p,{}),/延期里程碑/);
  }
});

test('未完成项目及未来实际完成日期仍保留整体超期提醒',()=>{
  const h=harness();
  for(const actualEnd of ['', '2099-12-31']){
    const p=project('p',{planEnd:'2000-01-01',actualEnd,contractStatus:'已签'});h.set([p],[]);
    assert.ok(h.projectIssues(p).some(x=>x.tag==='项目超期'));
    assert.ok(h.dimScores(p).progress.score<100);
    assert.match(h.dimScores(p).progress.detail,/整体超期/);
    assert.match(h.healthAdvice(p,{}),/已超计划周期/);
    assert.match(h.viewProjectDetail(p.id),/项目整体超期/);
  }
});
