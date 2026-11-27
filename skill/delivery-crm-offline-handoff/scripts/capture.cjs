'use strict';
// Capture the application's own API projections from its disposable acceptance database.
const path = require('node:path');
const root = path.resolve(process.argv[2]);
const sampleTime=Date.parse(process.argv[3]);
if (!Number.isFinite(sampleTime)) throw Error('需要样例基准时间');
// Only this test-fixture subprocess uses reproducible sample IDs and dates.
const NativeDate=Date;
global.Date=class extends NativeDate {
  constructor(...args){super(...(args.length?args:[sampleTime]));}
  static now(){return sampleTime;}
};
let sequence=0;
require('node:crypto').randomUUID=()=> '00000000-0000-4000-8000-'+String(++sequence).padStart(12,'0');
const {fixture} = require(path.join(root, 'local/workspace-test-fixture.cjs'));

async function main() {
  const cleanup = [];
  try {
    const f = fixture({after: fn => cleanup.push(fn)});
    const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
    const monthStart = new Date(Date.parse(date)-30*86400000).toISOString().slice(0,10);
    const names = ['星桥 · 上线交付', '远山 · 流程改造'];
    for (const [index, id] of ['a', 'b'].entries()) {
      const fields = {项目名称:names[index], 客户名称:['星桥示例公司','远山示例公司'][index],
        负责PM:[{name:'经理'+id}],项目阶段:'执行交付',合同总额:[96000,48000][index],优先级:'高'};
      f.db.prepare('UPDATE projects SET record_json=? WHERE record_id=?').run(JSON.stringify({fields}),id);
    }
    const seeds = [
      [f.pm,'comms',{projectId:'a',title:'联调范围确认',date,summary:'双方已核对验收范围，下一步安排业务联调。',source:'手工'}],
      [f.pm,'workhours',{projectId:'a',memberId:'ma',hours:4,date,workType:'项目管理',content:'核对交付计划'}],
      [f.owner,'payments',{projectId:'a',stage:'验收款',due:20000,received:0}],
      [f.owner,'ops',{name:'星桥年度服务',client:'星桥示例公司',projectId:'a'}],
      [f.pm,'risks',{projectId:'a',description:'客户联调资源尚待确认',category:'进度',probability:'中',impact:'高',owner:'经理a',status:'开放'}],
      [f.other,'comms',{projectId:'b',title:'需求澄清',date,summary:'确认流程调整的模拟范围。',source:'手工'}]
    ];
    for (const [actor,kind,body] of seeds) {
      const result=await f.add(actor,kind,body);
      if (result.status!==201) throw Error('示例 '+kind+' '+JSON.stringify(result.data));
    }
    f.db.prepare('UPDATE workspace_workhours SET created_at=?').run(new Date().toISOString());
    const roles={};
    for (const [id,actor] of Object.entries({owner:f.owner,pm:f.pm})) {
      actor.minutesMember={corpId:'offline-demo',userId:id};
      const responses={};
      const get=async suffix=>{
        const result=await f.call(actor,'GET',suffix);
        if(result.status!==200) throw Error(suffix+' '+JSON.stringify(result.data));
        responses['/api/workspace'+suffix]=result.data;
        return result.data;
      };
      const data=await get('');
      for (const suffix of ['/minutes','/workhours','/workhours/analysis','/settings']) await get(suffix);
      await get('/workhours/analysis?weekFrom='+monthStart+'&weekTo='+date);
      if(id==='owner') for(const suffix of ['/settings/members','/settings/legacy']) await get(suffix);
      for(const project of data.projects) {
        for(const section of ['plan','workload']) await get('/projects/'+encodeURIComponent(project.id)+'/'+section);
        await get('/workhours?project='+encodeURIComponent(project.id));
      }
      roles[id]={user:{id,name:actor.name,role:actor.role,memberId:actor.memberId||''},responses};
    }
    process.stdout.write(JSON.stringify({kind:'synthetic-fixture',date,roles}));
  } finally { for(const fn of cleanup.reverse()) fn(); }
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
