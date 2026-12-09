'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolveStageDates}=require('../workspace/stage-dates.js');
const input=(name,sourceText,fields={})=>({name,sourceText,...fields});

test('源表同项目内继承唯一年份，单日为节点，多区间各自留存；不改变输入',()=>{
  const rows=[input('立项','立项：2026年10月21日'),input('开发','开发：10月28日-10月31日（国内部分）\n国外部分11月2日-11月3日'),
    input('试运行-上线','试运行-上线：11月2-11月6日'),input('验收','验收：11月11日')];
  const before=JSON.stringify(rows);
  const result=resolveStageDates(rows);
  assert.equal(JSON.stringify(rows),before);
  assert.equal(result.start,'2026-10-21');assert.equal(result.end,'2026-11-11');assert.equal(result.pendingCount,0);
  assert.equal(result.items[0].segments[0].kind,'milestone');
  assert.deepEqual(result.items[1].segments.map(s=>[s.label,s.start,s.end,s.yearSource]),[
    ['开发 · 国内部分','2026-10-28','2026-10-31','project'],['开发 · 国外部分','2026-11-02','2026-11-03','project']]);
  assert.equal(result.items[3].segments[0].start,result.items[3].segments[0].end);
});
test('区分计划、实际完成与同一阶段多个业务节点',()=>{
  const {items}=resolveStageDates([
    input('试运行','试运行：2026年6月16日-7月31日（实际9月10日才完成）'),
    input('试运行','试运行：8月21日-9月30日 全员上线：9月30日')]);
  assert.deepEqual(items[0].segments.map(s=>[s.kind,s.end,s.yearSource]),[['range','2026-07-31','row'],['actual','2026-09-10','row']]);
  assert.deepEqual(items[1].segments.map(s=>[s.label,s.kind,s.end]),[['试运行','range','2026-09-30'],['全员上线','milestone','2026-09-30']]);
  assert.equal(items[0].status,'');
});
test('有明确依据才定年，允许跨年和闰日，拒绝非法日期、倒序和邻项目日期',()=>{
  const {items}=resolveStageDates([
    input('开发','开发：2025年12月19日-2026年6月11日',{projectId:'a'}),
    input('上线','上线：5月1日',{projectId:'a'}),
    input('接续','2025-12-30 至 1月3日',{projectId:'a'}),
    input('接续','12月29日至2026年1月2日',{projectId:'a'}),
    input('培训','11月9日-11月31日；全员上线：12月1日',{projectId:'b'}),
    input('调研','2024年 调研：2月25日至29日',{projectId:'c'}),
    input('验收','验收：2026年3月8日-3月2日；补充：2月29日',{projectId:'d'})]);
  assert.equal(items[0].segments[0].end,'2026-06-11');
  assert.deepEqual(items[1].segments,[]);
  assert.equal(items[2].segments[0].end,'2026-01-03');assert.equal(items[3].segments[0].start,'2025-12-29');
  assert(!items[4].segments.length);assert(items[4].issues.some(s=>s.includes('年份')));assert(items[4].issues.some(s=>s.includes('日期无效')));
  assert.equal(items[5].segments[0].end,'2024-02-29');assert(!items[6].segments.length);
});
test('收款、合同期限、运维期限、模糊月份和备注不能补阶段；确切节点可单独保留',()=>{
  const {items,pendingCount}=resolveStageDates([input('款项','预计11月27日回款'),
    input('服务','运维服务期限：2026-01-01 至 2026-12-31'),
    input('合同','合同有效期：2026年1月1日至2026年12月31日'),
    input('验收','备注：2024年4月1日签约'),input('辅导','实战辅导（5月中下旬-6月中旬）'),
    input('培训','培训：2026年11月9日-11月31日；全员上线：12月1日')]);
  assert(items.slice(0,5).every(s=>!s.segments.length));assert.equal(pendingCount,6);
  assert.deepEqual(items[5].segments.map(s=>s.end),['2026-12-01']);
});
test('结构化登记优先，并区分实际完成、单侧起点和无资料状态',()=>{
  const {items}=resolveStageDates([input('交付','交付：2026年3月1日-3月6日（实际3月9日才完成）',
    {planStart:'2026-03-02',dueOn:'2026-03-07',actualDate:'2026-03-10',status:'已完成'}),
    input('开发','',{planStart:'2026-03-01'}),input('协调','')]);
  assert.deepEqual(items[0].segments.map(s=>[s.kind,s.start,s.end,s.source]),[
    ['range','2026-03-02','2026-03-07','registered'],['actual','2026-03-10','2026-03-10','registered']]);
  assert.deepEqual(items[1].segments.map(s=>[s.start,s.end]),[['2026-03-01','2026-03-01']]);
  assert(items[1].issues.length && items[2].issues.length);assert.deepEqual(items[2].segments,[]);
});
test('独立上线阶段只画一个日期点，试运行区间保留原有起止',()=>{
  const {items}=resolveStageDates([
    input('上线','',{planStart:'2025-02-01',planDate:'2025-02-05',actualDate:'2025-02-06'}),
    input('上线','上线：2025年3月1日'),
    input('上线','试运行：2025年3月1日-3月4日'),
    input('试运行-上线','',{planStart:'2025-03-01',planDate:'2025-03-04'})]);
  assert.deepEqual(items[0].segments.map(s=>[s.kind,s.start,s.end]),[['launch','2025-02-06','2025-02-06']]);
  assert.deepEqual(items[1].segments.map(s=>[s.kind,s.end,s.source]),[['launch','2025-03-01','raw']]);
  assert.deepEqual(items[2].segments,[]);
  assert.deepEqual(items[3].segments.map(s=>[s.kind,s.start,s.end]),[['range','2025-03-01','2025-03-04']]);
});
