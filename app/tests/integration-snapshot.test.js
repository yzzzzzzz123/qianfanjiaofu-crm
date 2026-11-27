'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {collectSnapshot, parseQueryResult, normalizeRecord, scrubSensitive} = require('../lib/integration-snapshot');

const table = {id:'table-projects', name:'项目', fields:{
  项目名称:{fieldId:'f-name',type:'text'},
  评估人天:{fieldId:'f-days',type:'number'},
  已回金额:{fieldId:'f-money',type:'currency'},
  负责PM:{fieldId:'f-person',type:'user'},
  项目:{fieldId:'f-link',type:'bidirectionalLink'},
  总额:{fieldId:'f-total',type:'formula'},
  附件:{fieldId:'f-files',type:'attachment'},
  原文链接:{fieldId:'f-url',type:'text'}
}};
const schema = {baseId:'base-test',tables:{projects:table}};
const response = records => ({data:{complete:true, hasMore:false, fetchedCount:records.length, records}});
const record = (id='record-1', cells={'f-name':'虚构测试项目'}) => ({recordId:id,cells});
const wrap = data => ({stdout:JSON.stringify(data),stderr:'',exitCode:0});

test('只映射字段名称，保留未知、零、人员和关联等真实值结构', () => {
  const source=record('record-1',{'f-name':'测试','f-days':'','f-money':null,'f-person':[{corpId:'corp',userId:'user-1'}],
    'f-link':{linkedRecordIds:['project-1']},'f-total':{value:[0]}});
  assert.deepEqual(normalizeRecord(source,table),{id:'record-1',fields:{项目名称:'测试',评估人天:'',已回金额:null,
    负责PM:[{corpId:'corp',userId:'user-1'}],项目:{linkedRecordIds:['project-1']},总额:{value:[0]}}});
  assert.equal(source.cells['f-days'],'');
  assert.deepEqual(normalizeRecord({id:'record-2',fields:{评估人天:0}},table),{id:'record-2',fields:{评估人天:0}});
});

test('已结束的空列表有效；缺少记录列表、完整标记或数量不符拒绝', () => {
  assert.deepEqual(parseQueryResult(response([]),table),[]);
  assert.throws(()=>parseQueryResult({complete:false,...response([])},table),e=>e.code==='INCOMPLETE_QUERY');
  assert.throws(()=>parseQueryResult({hasMore:true,...response([])},table),e=>e.code==='INCOMPLETE_QUERY');
  for(const data of [
    {complete:true,hasMore:false},
    {complete:true,hasMore:false,records:null},
    {hasMore:false,records:[]},
    {complete:false,hasMore:false,records:[]},
    {complete:true,hasMore:true,records:[]},
    {complete:true,records:[]},
    {complete:true,hasMore:false,records:[],fetchedCount:1},
    {complete:true,hasMore:false,records:[],fetchedCount:'0'}
  ]) assert.throws(()=>parseQueryResult({data},table));
});

test('DWS 明确确认零条且已完整结束时允许 records:null，其他空缺形态仍拒绝', () => {
  assert.deepEqual(parseQueryResult({data:{complete:true,fetchedCount:0,hasMore:false,pages:1,records:null}},table),[]);
  for(const data of [
    {complete:true,fetchedCount:0,hasMore:false},
    {complete:true,fetchedCount:0,hasMore:false,records:{}},
    {complete:true,fetchedCount:1,hasMore:false,records:null},
    {complete:true,fetchedCount:'0',hasMore:false,records:null},
    {complete:true,hasMore:false,records:null},
    {complete:false,fetchedCount:0,hasMore:false,records:null},
    {complete:true,fetchedCount:0,hasMore:true,records:null},
    {fetchedCount:0,hasMore:false,records:null},
    {complete:true,fetchedCount:0,records:null}
  ]) assert.throws(()=>parseQueryResult({data},table));
});

test('业务失败、部分成功、退出失败和非法 JSON 均不发布空数据', () => {
  for(const envelope of [
    {ok:false,...response([])}, {success:false,...response([])},
    {status:'partial_success',...response([])}, {outcome:'partial_failure',...response([])},
    {outcome:{status:'failed'},...response([])}, {error:{message:'redacted'},...response([])},
    {code:'Forbidden',...response([])}, {errors:[{message:'redacted'}],...response([])}
  ]) assert.throws(()=>parseQueryResult(envelope,table),e=>e.code==='QUERY_FAILED');
  assert.throws(()=>parseQueryResult({stdout:JSON.stringify(response([])),exitCode:7},table),e=>e.code==='QUERY_FAILED');
  assert.throws(()=>parseQueryResult({stdout:'not JSON',stderr:'sensitive output',exitCode:0},table),e=>e.code==='INVALID_RESPONSE'&&!e.message.includes('sensitive'));
  assert.deepEqual(parseQueryResult({stdout:'',stderr:JSON.stringify(response([])),exitCode:0},table),[]);
  assert.deepEqual(parseQueryResult({success:true,status:'success',result:response([])},table),[]);
});

test('拒绝重复记录、缺少稳定 ID、冲突字段和未知字段，避免静默丢数据', () => {
  assert.throws(()=>parseQueryResult(response([record(),record()]),table),e=>e.code==='DUPLICATE_RECORD');
  for(const malformed of [
    {cells:{}},{recordId:'',cells:{}},{recordId:'r',id:'other',cells:{}},
    {recordId:'r'},{recordId:'r',cells:[]},record('r',{'unknown-id':1}),record('r',{'f-name':'A',项目名称:'B'})
  ]) assert.throws(()=>parseQueryResult(response([malformed]),table));
});

test('附件只保留元数据，移除临时 URL 和凭据，保留普通业务链接', () => {
  const attachment={filename:'测试文件.xlsx',resourceId:'file-1',size:123,type:'application/xlsx',
    url:'https://files.invalid/download?signature=private',resourceUrl:'https://files.invalid/resource',
    thumbnail:{url:'https://files.invalid/preview',width:80},accessToken:'private',headers:{Authorization:'private'}};
  const source=record('r',{'f-files':[attachment],'f-url':'https://alidocs.dingtalk.com/i/nodes/test?viewId=abc'});
  const result=normalizeRecord(source,table);
  assert.deepEqual(result.fields.附件,[{filename:'测试文件.xlsx',resourceId:'file-1',size:123,type:'application/xlsx',thumbnail:{width:80},headers:{}}]);
  assert.equal(result.fields.原文链接,source.cells['f-url']);
  assert.equal(attachment.accessToken,'private');
  assert.deepEqual(scrubSensitive({nested:{url:'https://files.invalid/a?X-Amz-Signature=private',refreshToken:'private'},link:'https://example.invalid/public'}),{nested:{},link:'https://example.invalid/public'});
  assert.equal(JSON.stringify(result).includes('private'),false);
});

test('仅执行显式 profile 的完整只读查询；全部完成后返回一个完整 bundle', async () => {
  const calls=[];
  const result=await collectSnapshot({schema,profile:'org:user',dws:'/test/dws',run:async(file,args,options)=>{
    calls.push({file,args,options});return wrap(response([record()]));
  }});
  assert.equal(result.format,1);assert.equal(result.baseId,'base-test');assert.equal(result.profile,'org:user');
  assert.ok(Number.isFinite(Date.parse(result.capturedAt)));
  assert.deepEqual(result.counts,{projects:1});
  assert.equal(result.tables.projects.records[0].fields.项目名称,'虚构测试项目');
  assert.equal(calls[0].file,'/test/dws');
  assert.deepEqual(calls[0].args,['aitable','record','query','--base-id','base-test','--table-id','table-projects',
    '--field-ids',Object.values(table.fields).map(f=>f.fieldId).join(','),'--all','--page-limit','0','--profile','org:user','--format','json']);
  assert.equal(calls[0].options.shell,undefined);
});

test('并发上限为三路，数据表顺序与配置一致', async () => {
  const tables=Object.fromEntries(Array.from({length:8},(_,i)=>['t'+i,{...table,id:'table-'+i}]));
  let active=0,peak=0;
  const result=await collectSnapshot({schema:{...schema,tables},profile:'test-profile',run:async()=>{
    active++;peak=Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,5));active--;
    return wrap(response([]));
  }});
  assert.equal(peak,3);assert.equal(active,0);
  assert.deepEqual(Object.keys(result.tables),Object.keys(tables));
  assert.deepEqual(Object.values(result.counts),Array(8).fill(0));
});

test('任一表失败就拒绝 bundle，等待已启动查询结束且不继续调度，不泄露错误内容', async () => {
  const tables=Object.fromEntries(Array.from({length:8},(_,i)=>['t'+i,{...table,id:'table-'+i}]));
  let calls=0,active=0;
  await assert.rejects(collectSnapshot({schema:{...schema,tables},profile:'test-profile',run:async()=>{
    const index=calls++;active++;
    try {if(index===0)throw new Error('credential=private');await new Promise(resolve=>setTimeout(resolve,10));return wrap(response([]));}
    finally {active--;}
  }}),error=>error.code==='QUERY_FAILED'&&error.tableKey==='t0'&&!error.message.includes('private'));
  assert.equal(calls,3);assert.equal(active,0);
});

test('无效或重复表/字段配置在任何 CLI 请求之前失败', async () => {
  let calls=0;
  for(const invalid of [{}, {...schema,tables:{}}, {...schema,tables:{a:table,b:table}},
    {...schema,tables:{a:{...table,fields:{A:{fieldId:'f',type:'text'},B:{fieldId:'f',type:'text'}}}}}]) {
    await assert.rejects(collectSnapshot({schema:invalid,profile:'test-profile',run:async()=>{calls++;return wrap(response([]));}}),e=>e.code==='INVALID_SCHEMA');
  }
  assert.equal(calls,0);
});
