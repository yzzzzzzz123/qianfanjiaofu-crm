'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {setImmediate:tick}=require('node:timers/promises');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {createMinutesProvider,readRecords,readIncremental,detailOf}=require('./minutes-provider.cjs');
const {createDws,directoryVerifier,parsePrompt,environment,verifyAccount}=require('./minutes-dws.cjs');

const member={subject:'integration_a',name:'甲',corpId:'dingACME',userId:'employee01',role:'pm'};
const session={corpId:member.corpId,dwsId:'account99',organization:'测试组织',name:'甲'};
const status={authenticated:true,token_valid:true,corp_id:session.corpId,user_id:session.dwsId};
const self={orgEmployeeModel:{corpId:member.corpId,userId:session.dwsId,orgUserId:member.userId}};
const data={ok:true,outcome:'success',summary:{result:{fullSummary:'确认验收'}},
  keywords:{result:{keywords:['验收','回款']}},todos:{result:{state:'ready',items:[{content:'补附件'}]}}};
test('授权提示仅接受可信钉钉地址，子进程不继承调用者的令牌',()=>{
  const envName='DWS_ACCESS_TOKEN',previous=process.env[envName];
  try {
    process.env[envName]='dummy';
    const env=environment(path.resolve('fixture'));
    assert.equal(env[envName],undefined);assert.equal(env.DWS_KEYCHAIN_DIR,path.join(env.DWS_CONFIG_DIR,'keychain'));
  } finally {if (previous===undefined) delete process.env[envName];else process.env[envName]=previous;}
  const raw='https://login.dingtalk.com/oauth2/device?user_code=ABCD-EFGH\n授权码：ABCD-EFGH\n授权码将在 600 秒后过期';
  assert.equal(parsePrompt(raw).code,'ABCD-EFGH');
  for (const bad of ['login.dingtalk.com.test','user@login.dingtalk.com','login.dingtalk.com:123']) {
    assert.equal(parsePrompt(raw.replace('login.dingtalk.com',bad)),null);
  }
});
test('当前 DWS 身份和企业通讯录编号必须双向对应',async()=>{
  const verify=(s,r,extra)=>verifyAccount(async args=>args[0]==='auth'?s:{result:[args[2]==='get-self'?r:extra]},session,member);
  assert.equal((await verify(status,self)).userId,member.userId);
  const noId={orgEmployeeModel:{...self.orgEmployeeModel,orgUserId:undefined}};
  assert.equal((await verify(status,noId,self)).userId,member.userId);
  await assert.rejects(verify(status,noId,{orgEmployeeModel:{...self.orgEmployeeModel,userId:'different'}}),{status:403});
  await assert.rejects(verify({...status,authenticated:false},self),{status:401});
  await assert.rejects(verify({...status,user_id:'somebody'},self),{status:403});
});
test('其他组织使用各自的授权账号，须通过交付企业通讯录核验本人',async()=>{
  const expected={...member,unionId:'member-union'};
  const external={...session,corpId:'dingEXTERNAL',dwsId:'external-account',organization:'其他组织'};
  const own={corpId:external.corpId,userId:external.dwsId,orgUserMobile:'15100000022',stateCode:'86'};
  const call=async args=>args[0]==='auth'?{...status,corp_id:external.corpId,user_id:external.dwsId}:
    {result:[{orgEmployeeModel:own}]};
  const actual=await verifyAccount(call,external,expected,async (anchor,evidence)=>{
    assert.equal(anchor,expected);
    assert.equal(evidence,own);
    return {userId:expected.userId,unionId:expected.unionId};
  });
  assert.deepEqual(actual,{corpId:external.corpId,userId:external.dwsId,unionId:expected.unionId,
    name:session.name,organization:external.organization});
  await assert.rejects(verifyAccount(call,external,expected),{status:403});
  await assert.rejects(verifyAccount(call,external,expected,async()=>({userId:'other',unionId:'other'})),{status:403});
});
test('钉钉同一会话按本人 DWS 编号补全企业员工编号，拒绝冲突和同名他人',async()=>{
  const missing={orgEmployeeModel:{...self.orgEmployeeModel,orgUserId:undefined,orgUserMobile:'15100000022',stateCode:'86'}};
  const expected={...member,unionId:'union_a'};
  const directory=()=>{throw new Error('本人编号可验证时无需手机号反查');};
  const projection=patch=>verifyAccount(async args=>{
    if(args[0]==='auth') return status;
    if(args[2]==='get-self') return {result:[missing]};
    assert.deepEqual(args,['contact','user','get','--ids',session.dwsId]);
    return {result:[{orgEmployeeModel:{orgUserId:member.userId,orgUserName:member.name,...patch}}]};
  },session,expected,directory);
  assert.equal((await projection({})).userId,member.userId);
  await assert.rejects(projection({orgUserId:'another-employee'}),{status:403});
  await assert.rejects(projection({userId:'another-account'}),{status:403});
  await assert.rejects(projection({corpId:'dingOTHER'}),{status:403});
  await assert.rejects(projection({unionId:'another-union'}),{status:403});
});
test('真实 CLI reset 成功只输出文字，隔离回收使用其退出码',async()=>{
  const dws=createDws({binary:'fixture',exec:async (bin,args,opts)=>{
    assert.equal(opts.env.DWS_CONFIG_DIR,'fixture-private');assert.deepEqual(args,['auth','reset','--yes','--format','json']);
    return {stdout:'[OK] 认证信息已重置'};
  }});
  assert.deepEqual(await dws.command('fixture-private',['auth','reset','--yes']),{cleared:true});
});
test('仅在已知企业本人身份下核对官方目录，缺企业员工编号时拒绝同名和错误手机号',async t=>{
  const runtime=process.platform==='win32'?'D:/CodexRuntime/qianfanjiaofu-crm/provider-tests':os.tmpdir();
  await fs.mkdir(runtime,{recursive:true});const root=await fs.mkdtemp(path.join(runtime,'directory-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'.private','enterprise'),{recursive:true});
  const expected={...member,unionId:'union_a'},body={corpId:member.corpId,appKey:'fixture',appSecret:'fixture',members:[expected]};
  await fs.writeFile(path.join(root,'.private','enterprise','dingtalk-auth.json'),JSON.stringify(body));
  const responses=[];
  const lookup=directoryVerifier(root,async(url,options)=>{
    responses.push(new URL(url).pathname);
    return {ok:true,json:async()=>url.includes('accessToken')?{accessToken:'fixture-token',expireIn:3600}:url.includes('getbymobile')?
      {result:{userid:JSON.parse(options.body).mobile==='15100000022'?expected.userId:'other'}}:
      {result:{userid:expected.userId,unionid:expected.unionId}}};
  });
  assert.deepEqual(await lookup(expected,{orgUserMobile:'15100000022',stateCode:'86'}),{userId:expected.userId,unionId:expected.unionId});
  assert.ok(responses.includes('/topapi/v2/user/getbymobile'));
  await assert.rejects(lookup(expected,{orgUserMobile:'15100000023',stateCode:'86'}),{status:403});
  await assert.rejects(lookup({...expected,corpId:'dingOTHER'},{orgUserMobile:'15100000022',stateCode:'86'}),{status:403});
});
test('翻完本人列表，跨页去重，按上海时间归档，读取真实摘要/关键词/待办',async()=>{
  const calls=[],a={uuid:'a',title:'一',startTime:Date.UTC(2026,0,1,18)};
  const batch=await readRecords(async args=>{
    calls.push(args);
    if (args[1]==='+detail') {
      assert.deepEqual(args.slice(2,4),['--ids','a,b']);
      return {complete:true,results:['a','b'].map(taskUuid=>({taskUuid,complete:true,...data,
        todos:{result:{state:'ready',items:[{title:'补附件'}]}}}))};
    }
    assert.deepEqual(args.slice(0,3),['minutes','list','mine']);
    return {result:args.includes('--cursor')?{itemList:[a,{uuid:'b'}],hasMore:false}:{itemList:[a],hasMore:true,nextToken:'next'}};
  });
  assert.equal(batch.records.length,2);assert.equal(calls.filter(x=>x[1]==='+detail').length,1);
  assert.deepEqual(batch.records[0],{id:'a',title:'一',date:'2026-01-02',url:'https://shanji.dingtalk.com/app/transcribes/a',
    summary:'确认验收',keywords:'验收、回款',todos:'补附件'});
  assert.deepEqual(await readRecords(async()=>({result:{itemList:[],hasMore:false}})),{complete:true,records:[]});
});
test('本人听记清单的中途临时失败按原请求重试',async()=>{
  const pages=[];
  const batch=await readRecords(async args=>{
    const cursor=args[6] || '';
    pages.push(cursor);
    if(pages.length===2) throw Object.assign(new Error('临时中断'),{code:'MINUTES_UPSTREAM'});
    return {result:{itemList:[],hasMore:!cursor,nextToken:cursor?'':'resume'}};
  });
  assert.deepEqual(pages,['','resume','resume']);
  assert.deepEqual(batch,{complete:true,records:[]});
});
test('增量读取使用原范围和游标，复用已收录内容且保留待补正文',async()=>{
  const cursor='next',from='2026-11-16T00:00:00Z',to='2026-11-25T00:00:00Z';
  const batch=await readIncremental(async args=>{
    if (args[1]==='list') {
      assert.deepEqual(args,['minutes','list','mine','--limit','20','--start',from,'--end',to,'--cursor',cursor]);
      return {result:{itemList:[{uuid:'known',title:'新标题'},{uuid:'new'},{uuid:'deleted'}],hasMore:true,nextToken:'third'}};
    }
    assert.equal(args[2],'--id');
    if (args[3]==='old') return {keywords:data.keywords};
    assert.equal(args[3],'new');
    return {complete:false};
  },{cursor,from,to,loadRecords:ids=>{
    assert.deepEqual(ids,['known','new','deleted']);
    return {existing:new Map([['known',{summary:'已有纪要',keywords:'',todos:'',pendingArtifacts:[]}]]),
      pending:[{id:'old',title:'历史听记',summary:'保留摘要',keywords:'',todos:'',pendingArtifacts:['keywords']}],
      excluded:new Set(['deleted'])};
  }});
  assert.equal(batch.next,'third');
  assert.equal(batch.records.length,3);
  assert.equal(batch.records[0].title,'新标题');
  assert.equal(batch.records[0].summary,'已有纪要');
  assert.equal(batch.records[1].summary,null);
  assert.equal(batch.records[2].summary,'保留摘要');
  assert.equal(batch.records[2].keywords,'验收、回款');
});
test('钉钉返回明确的部分失败时重读缺项，仍未就绪的产物可单独标记',async()=>{
  const partial={taskUuid:'record-1',complete:false,failures:[{artifact:'summary',error:'fixture'}],
    summary:{error:'fixture'},keywords:data.keywords,todos:data.todos};
  const dws=createDws({binary:'fixture',exec:async()=>{throw Object.assign(new Error('exit'),{code:1,stdout:JSON.stringify(partial)});}});
  assert.deepEqual(await dws.command('fixture',['minutes','+detail']),partial);
  const detailCalls=[];
  const result=await readRecords(async args=>{
    if(args[1]==='list') return {result:{itemList:[{uuid:'record-1'}],hasMore:false}};
    detailCalls.push(args[5]);
    return partial;
  });
  assert.deepEqual(detailCalls,['summary,keywords,todos','summary']);
  assert.equal(result.records[0].summary,null);
  assert.equal(result.records[0].keywords,'验收、回款');
  assert.equal(result.records[0].todos,'补附件');
});
test('重复游标、非法终止标记、详情缺项不能覆盖为成功空结果',async()=>{
  for (const result of [{itemList:[],hasMore:true,nextToken:'loop'},{itemList:[],hasMore:true,nextToken:''},{itemList:[]}]) {
    await assert.rejects(readRecords(async()=>({result})),{code:'MINUTES_RESPONSE'});
  }
  assert.throws(()=>detailOf({data:{complete:true,items:[{taskUuid:'b',artifacts:data}]}},'a'));
  assert.throws(()=>detailOf({...data,todos:{result:{state:'pending'}}},'a'));
  assert.equal(detailOf({...data,todos:{result:{state:'known_empty'}}},'a').todos,'');
});
test('已保护的凭据目录在重启和重复授权后仍可用，只允许本人和 SYSTEM 访问',async t=>{
  const runtime=process.platform==='win32'?'D:/CodexRuntime/qianfanjiaofu-crm/provider-tests':os.tmpdir();
  await fs.mkdir(runtime,{recursive:true});
  const privateDir=await fs.mkdtemp(path.join(runtime,'acl-restart-'));
  t.after(()=>fs.rm(privateDir,{recursive:true,force:true}));
  const preserved=path.join(privateDir,'existing-credential');
  await fs.writeFile(preserved,'isolated-credential-fixture');
  async function windowsAcl() {
    const script=[
      "$ErrorActionPreference='Stop'",
      '$a=Get-Acl -LiteralPath $env:DELIVERY_MINUTES_PRIVATE_DIRECTORY',
      '$f=Get-Acl -LiteralPath (Join-Path $env:DELIVERY_MINUTES_PRIVATE_DIRECTORY existing-credential)',
      '$s=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      '[PSCustomObject]@{owner=$a.Owner;group=$a.Group;protected=$a.AreAccessRulesProtected;user=$s;'+
        'rules=@($a.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | '+
          'ForEach-Object { [PSCustomObject]@{sid=$_.IdentityReference.Value;type=$_.AccessControlType.ToString();'+
          'rights=$_.FileSystemRights.ToString();inheritance=$_.InheritanceFlags.ToString()} });'+
        'fileSids=@($f.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | '+
          'ForEach-Object { $_.IdentityReference.Value })} | ConvertTo-Json -Depth 4 -Compress'
    ].join(';');
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
      {env:{...process.env,DELIVERY_MINUTES_PRIVATE_DIRECTORY:privateDir},windowsHide:true,timeout:12000});
    return JSON.parse(stdout);
  }
  const before=process.platform==='win32'?await windowsAcl():null;
  const dws={
    async command(_dir,args){
      assert.ok(args[0]==='version' || args[1]==='reset');
      return args[0]==='version'?{version:'v1.0.69'}:{cleared:true};
    },
    login(_dir,prompt,signal){
      prompt({url:'https://login.dingtalk.com/oauth2/device',code:'TEST',expiresAt:new Date(Date.now()+60000).toISOString()});
      return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));
    }
  };
  for (let i=0;i<3;i++) {
    const provider=createMinutesProvider({privateDir,dws}),flowId=randomUUID();
    assert.equal((await provider.begin({member,flowId})).code,'TEST');
    await provider.cancel({member,flowId});
    assert.equal(await fs.readFile(preserved,'utf8'),'isolated-credential-fixture');
  }
  if (before) {
    const after=await windowsAcl(),allowed=[after.user,'S-1-5-18'].sort();
    assert.equal(after.owner,before.owner);assert.equal(after.group,before.group);assert.equal(after.protected,true);
    assert.deepEqual(after.rules.map(r=>r.sid).sort(),allowed);
    assert.ok(after.rules.every(r=>r.type==='Allow' && r.rights==='FullControl' && r.inheritance==='ContainerInherit, ObjectInherit'));
    assert.deepEqual(after.fileSids.sort(),allowed);
  } else assert.equal((await fs.stat(privateDir)).mode & 0o777,0o700);
});
test('不同所有者和不同授权流分别保存，重启后可用，取消其他流不会撤销已连接来源',async t=>{
  const runtime=process.platform==='win32'?'D:/CodexRuntime/qianfanjiaofu-crm/provider-tests':os.tmpdir();
  await fs.mkdir(runtime,{recursive:true});
  const privateDir=await fs.mkdtemp(path.join(runtime,'run-'));
  t.after(()=>fs.rm(privateDir,{recursive:true,force:true}));
  const ready=new Map(),deleted=new Set();
  const dws={
    async command(dir,args){
      if (args[0]==='version') return {version:'v1.0.69'};
      if (args[1]==='reset') {deleted.add(dir);return {success:true};}
      assert.deepEqual(args.slice(-2),['--profile','dingACME:account99']);
      if (args[0]==='auth') return status;
      if (args[0]==='contact') return {success:true,result:[self]};
      return {success:true,result:{itemList:[],hasMore:false}};
    },
    login(dir,prompt,signal){
      assert.ok(!ready.has(dir));
      prompt({url:'https://login.dingtalk.com/oauth2/device',code:'ABCD',expiresAt:new Date(Date.now()+60000).toISOString()});
      return new Promise((resolve,reject)=>{ready.set(dir,resolve);signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});});
    }
  };
  const p=createMinutesProvider({privateDir,dws}),first=randomUUID(),second=randomUUID();
  await p.begin({member,flowId:first});
  await p.begin({member,flowId:second});
  assert.equal(await p.poll({member,flowId:first}),null);
  const [dir]=ready.keys();
  ready.get(dir)(session);
  let found;
  for (let i=0;i<100 && !found;i++) {await tick();found=await p.poll({member,flowId:first});}
  assert.equal(found.identity.userId,member.userId);
  await p.cancel({member,flowId:second});
  assert.equal(deleted.has(dir),false);
  const restarted=createMinutesProvider({privateDir,dws});
  const args={member,credentialRef:first,identity:found.identity};
  assert.deepEqual(await restarted.read(args),{complete:true,records:[]});
  await assert.rejects(restarted.read({...args,member:{...member,subject:'other'}}),{status:401});
  await assert.rejects(restarted.read({...args,member:{...member,role:'developer'}}),{status:403});
  await restarted.release({member,credentialRef:first});
  assert.ok(deleted.has(dir));
  await assert.rejects(restarted.read(args),{status:401});
});
