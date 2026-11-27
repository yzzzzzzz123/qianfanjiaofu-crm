'use strict';
// Isolated loopback fixture used only by acceptance_browser.py.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {createHash,randomUUID}=require('node:crypto');
const {fixture}=require('./workspace-test-fixture.cjs');
const {handleWorkspace}=require('./workspace-db.cjs');
const {createWorkspaceAuth}=require('./workspace-auth.cjs');

async function main() {
  const cleanup=[];
  const {db,file,add,owner,minutes,pm,other}=fixture({after:fn=>cleanup.push(fn)});
  if (process.env.WORKSPACE_FIELD_FIXTURE==='1') {
    const {version}=db.prepare('SELECT version FROM current_import').get();
    db.prepare('INSERT INTO projects(version,record_id,position,record_json) VALUES(?,?,?,?)').run(version,'c',2,JSON.stringify({fields:{项目名称:'资料待补项目',客户名称:'隔离测试客户',负责PM:[{name:pm.name}]}}));
    db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,'c',pm.memberId,'项目经理',0);
    for(const [id,name,role,position] of [['dev-c','测试开发甲','开发',2],['sale-c','测试销售乙','销售',3]]) {
      db.prepare('INSERT INTO members(version,record_id,position,record_json) VALUES(?,?,?,?)').run(version,id,position,JSON.stringify({fields:{姓名:name}}));
      db.prepare('INSERT INTO project_members VALUES(?,?,?,?,?)').run(version,'c',id,role,position);
    }
  }
  const corpId='test-corp',rootDir=path.dirname(file);
  const privateDir=path.join(rootDir,'.private','enterprise');
  fs.mkdirSync(privateDir,{recursive:true});
  const members=[{name:'测试开发者',role:'developer',userId:'dev'},...[owner,pm,other].map(m=>({
    name:m.name,role:m.role,userId:m.subject,memberId:m.memberId
  }))];
  fs.writeFileSync(path.join(privateDir,'dingtalk-auth.json'),JSON.stringify({corpId,members}));
  const auth=createWorkspaceAuth(rootDir,{env:{},fetchImpl:()=>{throw new Error('测试不应访问钉钉');}});
  for(const account of [pm,other]) {
    const source='source-'+account.subject;
    const subject=createHash('sha256').update(JSON.stringify([corpId,'user:'+account.subject])).digest('hex');
    db.prepare(`INSERT INTO minutes_sources(id,owner_subject,corp_id,user_id,account_name,organization,flow_id)
      VALUES(?,?,?,?,?,?,?)`).run(source,subject,corpId,account.subject,account.name,'测试企业',source);
    db.prepare('INSERT INTO minutes_records(source_id,external_id,title,date,summary,keywords,todos,url) VALUES(?,?,?,?,?,?,?,?)').run(source,'check-'+account.subject,account.name+'个人会议',
      '2026-11-25','核准的摘要','会议关键词','核准的待办','https://shanji.dingtalk.com/app/transcribes/test');
  }
  if(process.env.WORKSPACE_COMMUNICATION_FIXTURE==='1') {
    db.prepare("UPDATE members SET record_json=json_set(record_json,'$.fields.角色','项目经理') WHERE record_id IN ('ma','mb')").run();
    for(const [index,account] of [pm,other].entries()) for(let i=0;i<40;i++) {
      const result=await add(account,'comms',{projectId:index?'b':'a',title:account.name+'沟通'+String(i+1).padStart(2,'0'),
        date:'2026-11-24',person:account.name,contact:'客户联系人'+String(i+1),source:'手工',
        summary:'完整纪要第一段\n完整纪要第二段\n<script>window.__unsafeCommunication=true</script>\n'+'原始正文。'.repeat(120),
        brief:i%2?'# 项目进展\n**已确认范围**\n- [下一步](https://example.invalid/details)':'',
        keywords:'测试,交付,范围确认,测试',mood:['积极','中性','消极'][i%3],
        todos:'项目经理跟进下一阶段交付物及客户确认。',riskHint:i===0?'可能延期':i===1?'无明确风险':'',
        opportunity:i===1?'无明确商机':'',link:'https://shanji.dingtalk.com/app/transcribes/isolated'});
      if(result.status!==201)throw new Error('沟通隔离样本创建失败');
    }
  }
  for(let i=1;i<=16;i++) {
    const r=await add(owner,'payments',{projectId:'a',stage:'验收款 '+String(i).padStart(2,'0'),due:10000,received:0});
    if(r.status!==201) throw new Error('分页验收资料创建失败');
  }
  for (const [day,hours] of [['05',2],['06',4],['07',6],['08',8],['09',10]]) {
    const result=await add(pm,'workhours',{projectId:'a',memberId:'ma',hours,date:'2025-05-'+day,workType:'项目管理',content:'验收工时 '+day});
    if(result.status!==201) throw new Error('工时色阶验收资料创建失败');
  }
  const key=randomUUID(),root=path.join(__dirname,'..','workspace');
  const shared=new Map(['daily-workload.js','workload-charts.js','workload-charts.css','plan-excel.js','workload-excel.js'].map(name=>[name,name]));
  shared.set('xlsx.mini.min.js','vendor/xlsx.mini.min.js');
  const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png'};
  const server=http.createServer(async (req,res)=>{
    if(req.headers['x-fixture-key']!==key) {res.writeHead(403);return res.end();}
    const url=req.url.split('?')[0];
    const actor=await auth.guard(req,res);
    if(!actor) return;
    if(url.startsWith('/api/workspace')) return handleWorkspace(req,res,file,actor,minutes);
    const asset=url==='/'?'index.html':url.match(/^\/workspace\/([\w.-]+)$/)?.[1];
    if(!asset || !Object.hasOwn(mime,path.extname(asset))) {res.writeHead(404);return res.end();}
    const assetPath=shared.has(asset)?path.join(__dirname,'../app/public',shared.get(asset)):path.join(root,asset);
    if(!fs.existsSync(assetPath)) {res.writeHead(404);return res.end();}
    res.setHeader('Content-Type',mime[path.extname(asset)]);
    fs.createReadStream(assetPath).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  process.stdout.write(JSON.stringify({url:'http://127.0.0.1:'+server.address().port,key})+'\n');
  process.stdin.resume();
  process.stdin.once('end',()=>{server.closeAllConnections();server.close(()=>cleanup.forEach(fn=>fn()));});
}
main().catch(err=>{process.stderr.write(err.message+'\n');process.exitCode=1;});
