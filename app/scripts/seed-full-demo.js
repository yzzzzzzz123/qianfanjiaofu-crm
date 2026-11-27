#!/usr/bin/env node
'use strict';

// Local, deterministic fixture generator. It never reads .env, contacts DingTalk,
// starts a server, or overwrites an existing data directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TABLES } = require('../lib/backend-adapter');
const { normalizeItems } = require('../lib/workload-service');
const { validatePlan, validDate } = require('../lib/plan-validation');
const WorkloadExcel = require('../public/workload-excel');
const PlanExcel = require('../public/plan-excel');

const PREFIX = 'full-demo-';
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const clone = value => structuredClone(value);
const link = id => ({ linkedRecordIds: id ? [id] : [] });
const person = id => [{ unionId: id }];
const stamp = date => date + 'T02:00:00.000Z';
const round = value => Math.round(value * 10000) / 10000;
const assert = (condition, message) => { if (!condition) throw new Error(message); };
function dateAt(base, offset) {
  return new Date(Date.parse(base + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
}
const SCENARIOS = [
  { name: '立项', status: '立项', phases: [[-7,7],[8,17],[18,39],[40,49],[50,60]], done: 0, last: -1, actualDays: 2 },
  { name: '需求方案', status: '需求方案', phases: [[-35,-21],[-20,5],[6,25],[26,35],[36,45]], done: 1, last: -1, actualDays: 6 },
  { name: '正常交付', status: '执行交付', phases: [[-90,-70],[-69,-50],[-49,20],[21,32],[33,45]], done: 2, last: -1, ratio: 0.45 },
  { name: '计划延期', status: '执行交付', phases: [[-130,-111],[-110,-90],[-89,-35],[-34,-20],[-19,-7]], done: 2, last: -1, ratio: 0.8 },
  { name: '超评估人天', status: '执行交付', phases: [[-160,-130],[-129,-100],[-99,15],[16,25],[26,35]], done: 2, last: -1, ratio: 1.25 },
  { name: '验收', status: '验收', phases: [[-130,-110],[-109,-90],[-89,-30],[-29,-3],[-2,14]], done: 4, last: -1, ratio: 0.9 },
  { name: '已结项', status: '已结项', phases: [[-250,-231],[-230,-210],[-209,-150],[-149,-130],[-129,-110]], done: 5, last: -110, ratio: 0.95 },
  { name: '运维中', status: '运维中', phases: [[-500,-481],[-480,-460],[-459,-405],[-404,-385],[-384,-365]], done: 5, last: -365, ratio: 1 },
  { name: '暂停', status: '暂停', phases: [[-190,-161],[-160,-131],[-130,10],[11,25],[26,45]], done: 2, last: -31, ratio: 0.35 },
  { name: '已关闭', status: '执行交付', phases: [[-270,-251],[-250,-230],[-229,-190],[-189,-165],[-164,-140]], done: 2, last: -181, ratio: 0.3, closed: true }
];
const PHASES = ['需求', '方案', '开发', '联调', '验收'];
const DELIVERABLES = ['测试需求确认清单', '测试方案及范围确认书', '测试功能及接口版本', '测试联调记录和问题清单', '测试验收报告及交接清单'];
const CLIENTS = ['星舟', '青屿', '云杉', '锦川', '北辰'];
const SOLUTIONS = ['智能工单', '数据协同', '客户服务', '仓储看板', '合同流程', '经营分析', '知识助手', '供应链协作', '质量追溯', '接口集成'];

async function buildDataset({ date } = {}) {
  assert(validDate(date), '基准日期必须是 YYYY-MM-DD 的有效日期');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  assert(date <= today, '基准日期不能晚于今天，避免生成未来的实际事件');
  const at = offset => dateAt(date, offset);
  const state = { format: 1, audit: [], history: {}, settings: { weights: { progress:30, cost:20, risk:20, customer:15, business:15 } }, records: {}, workloads: {} };
  Object.values(TABLES).forEach(id => { state.records[id] = []; });
  const rows = Object.fromEntries(Object.entries(TABLES).map(([name,id]) => [name,state.records[id]]));
  const files = new Map(), managers = [], projectInfo = [];
  const add = (table,id,fields) => { const row = { id, fields }; rows[table].push(row); return row; };
  for (let i=0;i<5;i++) {
    const id = PREFIX + 'pm-' + (i+1), name = '测试经理' + ['甲','乙','丙','丁','戊'][i];
    const devs = [1,2].map(n => PREFIX + 'dev-' + (i*2+n));
    const actor = { userId:PREFIX+'user-pm-'+(i+1), unionId:id, name, role:'pm' };
    managers.push({ id, name, devs, actor });
    add('members',PREFIX+'member-pm-'+(i+1),{'姓名':name,'角色':'项目经理','钉钉UnionId':id,'钉钉UserId':actor.userId,'状态':'在职'});
    devs.forEach((dev,n) => add('members',PREFIX+'member-dev-'+(i*2+n+1),{'姓名':'测试开发'+String(i*2+n+1).padStart(2,'0'),'角色':'交付工程师','钉钉UnionId':dev,'钉钉UserId':PREFIX+'user-dev-'+(i*2+n+1),'状态':'在职'}));
  }
  for (let i=1;i<=3;i++) add('members',PREFIX+'member-sales-'+i,{'姓名':'测试销售'+['甲','乙','丙'][i-1],'角色':'销售','钉钉UnionId':PREFIX+'sales-'+i,'钉钉UserId':PREFIX+'user-sales-'+i,'状态':'在职'});

  function attachment(buffer,name,actor,created) {
    const bytes=Buffer.from(buffer), id=crypto.createHash('sha256').update(bytes).digest('hex');
    files.set(id,bytes);
    return { id,name,mime:MIME,size:bytes.length,at:stamp(created),actor:clone(actor) };
  }
  function checkPlan(type,fields,project) {
    validatePlan({type,fields,patch:fields,create:true,project,normalizeDate:v=>v||'',choice:v=>v||''});
  }

  for (let pmIndex=0;pmIndex<5;pmIndex++) {
    const pm=managers[pmIndex];
    for (let s=0;s<SCENARIOS.length;s++) {
      const scenario=SCENARIOS[s], seq=pmIndex*10+s+1, tag=String(seq).padStart(2,'0');
      const id=PREFIX+'project-'+tag, name=`测试${tag}·${CLIENTS[pmIndex]}${SOLUTIONS[s]}（${scenario.name}）`;
      const client=`测试客户·${CLIENTS[pmIndex]}${String(s+1).padStart(2,'0')}公司`;
      const estDays=32+pmIndex*4, start=at(scenario.phases[0][0]), end=at(scenario.phases[4][1]);
      const actualHours=scenario.actualDays?scenario.actualDays*8:Math.round(estDays*scenario.ratio*8);
      const prodAmount=6000+pmIndex*2000, devAmount=estDays*1800, contract=prodAmount+devAmount;
      const fields={'项目名称':name,'客户名称':client,'负责PM':person(pm.id),'开发人员':pm.devs.map(unionId=>({unionId})),'销售':person(PREFIX+'sales-'+(seq%3+1)),'项目阶段':scenario.status,'优先级':[3,4].includes(s)?'高':'中','合同状态':'已签','开始日期':start,'计划完成':end,'实际完成':scenario.done===5?end:null,'产品金额':prodAmount,'开发服务包金额':devAmount,'合同总额':contract,'评估人天':estDays,'人天单价':1800,'备注':`完全虚构的本地测试项目。场景：${scenario.name}；覆盖工作量、阶段计划、工时、沟通、风险、分期回款和服务期限，不代表真实客户业务。`,'关闭类型':scenario.closed?'客户终止合作':null,'关闭说明':scenario.closed?'测试客户在开发阶段终止合作，保留已完成需求和方案及全部历史，后续阶段未完成；本项目不纳入日常统计。':'','关闭日期':scenario.closed?at(-180):null};
      checkPlan('project',fields);
      add('projects',id,fields);
      const info={ id,name,client,pmId:pm.id,scenario:scenario.name,scenarioIndex:s,closed:!!scenario.closed,startDate:start,planEnd:end,actualEnd:fields['实际完成'],estDays,actualHours,actualDays:actualHours/8,contractAmount:contract };
      projectInfo.push(info);

      const stages=scenario.phases.map(([begin,finish],phase) => {
        let status=phase<scenario.done?'已完成':phase===scenario.done?'进行中':'未开始';
        if (s===3 && phase>=scenario.done) status='延期';
        const stageFields={'里程碑名称':PHASES[phase]+'阶段','所属项目':link(id),'计划开始':at(begin),'计划完成':at(finish),'实际完成':phase<scenario.done?at(finish):null,'状态':status,'负责人':person(phase===2||phase===3?pm.devs[phase-2]:pm.id),'交付物':DELIVERABLES[phase]+`（测试项目${tag}）`};
        checkPlan('milestone',stageFields,fields);
        const stage=add('milestones',PREFIX+'stage-'+tag+'-'+(phase+1),stageFields);
        return {id:stage.id,name:stageFields['里程碑名称'],planStart:stageFields['计划开始'],planDate:stageFields['计划完成'],actualDate:stageFields['实际完成'],status,ownerName:phase===2||phase===3?'测试开发'+String(pmIndex*2+phase-1).padStart(2,'0'):pm.name,deliverable:stageFields['交付物']};
      });
      const workNames=['需求调研与范围确认','总体方案与项目管理','业务功能开发','数据接口联调','用户验收与培训','上线交接与保障'];
      const weights=[10,15,35,20,10,10], roles=['PM','PM','开发','开发','实施','实施'];
      const items=normalizeItems(workNames.map((work,j)=>({id:PREFIX+'work-'+tag+'-'+(j+1),module:j<2?'测试规划':j<4?'测试建设':'测试交付',name:work,description:`测试工作项：${work}，对应${name}；按确认范围提交可核对的清单、版本或交接记录。`,days:round(estDays*weights[j]/100),role:roles[j],note:'完全虚构；仅用于本地演示，不包含销售投入。'})));
      const originalDays=s===4?estDays-4:estDays;
      const baselineItems=s===4?normalizeItems(items.map((item,j)=>({...item,days:round(originalDays*weights[j]/100)}))):clone(items);
      const workloadFile=attachment(WorkloadExcel.write({items}),name+'-测试工作量清单.xlsx',pm.actor,start);
      const planFile=attachment(PlanExcel.write({project:{name,client,startDate:start,planEnd:end,estDays,desc:fields['备注']},stages}),name+'-测试项目阶段计划.xlsx',pm.actor,start);
      const attachments=[workloadFile,planFile], baselineAt=stamp(start), updatedAt=stamp(at(scenario.phases[0][0]+1));
      const baseline={items:baselineItems,attachments:s===4?[]:clone(attachments),at:baselineAt,actor:clone(pm.actor),total:originalDays,knownTotal:originalDays};
      const history=[{kind:'edit',...clone(baseline),reason:'测试：首次录入售前工作量清单并保存基线。'}];
      if(s===4) history.push({kind:'edit',items:clone(items),attachments:clone(attachments),at:updatedAt,actor:clone(pm.actor),total:estDays,knownTotal:estDays,reason:'测试：确认接口范围增加，工作量增加 4 人天；调整后仍有实际超出评估，用于检查超投入提醒。'});
      history.push({kind:'reconcile',items:clone(items),attachments:clone(attachments),at:updatedAt,actor:clone(pm.actor),total:estDays,knownTotal:estDays,from:originalDays,to:estDays,reason:'测试：项目经理核对清单总人天并同步项目评估。'});
      state.workloads[id]={items,baseline,history,attachments,updatedAt,actor:clone(pm.actor)};
      state.history[id]={originalEstDays:originalDays,capturedAt:baselineAt,captureSource:'测试数据生成时建立项目评估基线',entries:s===4?[{date:updatedAt,actor:clone(pm.actor),from:originalDays,to:estDays,reason:'测试：确认接口范围增加 4 人天，与工作量清单同步。',operationId:PREFIX+'budget-'+tag}]:[]};
      state.audit.push({id:PREFIX+'audit-project-'+tag,at:baselineAt,actor:clone(pm.actor),tableId:TABLES.projects,kind:'create',status:'committed',projectIds:[id],changes:[{id,before:null,after:clone(fields)}],reason:'生成完整链条的虚构本地测试项目'});
      state.audit.push({id:PREFIX+'audit-workload-'+tag,at:updatedAt,actor:clone(pm.actor),tableId:'workloads',kind:'update',status:'committed',projectIds:[id],changes:[{id,before:null,after:{items:clone(items),attachments:clone(attachments)}}],reason:'生成虚构测试工作量及真实 Excel 附件'});

      const lastEvent=scenario.closed?-180:s===8?-30:scenario.done===5?scenario.last:0;
      const commOffsets=[scenario.phases[0][0]+1,Math.floor((scenario.phases[0][0]+lastEvent)/2),lastEvent];
      commOffsets.forEach((offset,n)=>add('comms',PREFIX+'comm-'+tag+'-'+(n+1),{'主题':`测试${['启动范围确认','阶段进展同步','最新进展与下一步'][n]}·${name}`,'沟通日期':at(offset),'沟通人':person(pm.id),'客户联系人':`测试联系人${tag}`,'来源':n===1?'闪记':'手工','纪要摘要':`完全虚构的测试沟通。${n===0?'已确认项目目标、工作量清单和阶段计划。':n===1?'已核对已完成交付物和当期工时，跟进依赖事项。':scenario.closed?'客户终止合作，剩余范围不再执行，历史资料已归档。':s===8?'客户测试环境暂不可用，项目暂停，恢复前再次确认计划。':[3,4].includes(s)?'已同步延期或超投入情况，明确本周纠偏负责人和下一步动作。':'已同步当前阶段与交付物，按计划推进下一步。'}`,'关键词':'测试,交付,范围确认','客户情绪':[3,4,8].includes(s)&&n===2?'中性':'积极','待办事项':n===2&&!scenario.closed&&scenario.done!==5?'测试：项目经理跟进下一阶段交付物及客户确认。':'','商机线索':s===7&&n===2?'测试：客户提出续签服务需求，按到期日前 30 天提醒跟进。':'','听记ID':n===1?PREFIX+'minutes-'+tag:'','听记链接':'','项目':link(id)}));
      const openRisk=[3,4,8].includes(s);
      add('risks',PREFIX+'risk-'+tag,{'风险描述':`测试${s===3?'客户接口延期可能影响验收':s===4?'新增接口导致投入超过当前评估':s===8?'测试环境未就绪，恢复时间待协调':'阶段依赖事项已核对解决'}·${name}`,'类型':s===4?'资源':'进度','概率':openRisk?'高':'低','影响':openRisk?'中':'低','应对措施':openRisk?'测试：负责人跟进依赖方，评审剩余范围及计划，并在下次例会核对。':'测试：责任人已核对条件并关闭风险，保留处理记录。','状态':openRisk?'开放':'已关闭','登记日期':at(scenario.phases[0][0]+2),'项目':link(id),'责任人':person(pm.id)});

      const amounts=[Math.round(contract*0.3),Math.round(contract*0.4)];amounts.push(contract-amounts[0]-amounts[1]);
      const dueOffsets=[scenario.phases[0][0]+3,scenario.phases[2][1],scenario.phases[4][1]+7];
      let paid=[0,0,0];
      if(s>=1) paid[0]=amounts[0];
      if(s===2||s===3) paid[1]=Math.floor(amounts[1]/2);
      if([4,5,6,7].includes(s)) paid[1]=amounts[1];
      if([6,7].includes(s)) paid[2]=s===6&&pmIndex===0?Math.floor(amounts[2]/2):amounts[2];
      amounts.forEach((amount,n)=>add('payments',PREFIX+'payment-'+tag+'-'+(n+1),{'回款项':`测试${['首付款','上线款','尾款'][n]}·${name}`,'期次':['首付款','上线款','尾款'][n],'应收金额':amount,'实际回款金额':paid[n],'应收日期':at(dueOffsets[n]),'实际回款日期':paid[n]>0?at(Math.min(dueOffsets[n]-1,lastEvent-1)):null,'项目':link(id)}));

      const serviceDelivered=scenario.done===5;
      const expiryOffset=s===7?[-5,0,15,30,200][pmIndex]:s===6?[20,75,160,250,300][pmIndex]:scenario.phases[4][1]+365;
      add('ops',PREFIX+'ops-'+tag,{'运维标题':`${serviceDelivered?'测试运维服务':'测试计划服务（尚未交付）'}·${name}`,'客户名称':client,'运维到期日':at(expiryOffset),'运维费':s===7?12000+pmIndex*2000:0,'服务器费':2400+pmIndex*600,'运维负责人':person(pm.id),'备注':scenario.closed?'测试：项目已终止，计划服务未启用，仅保留原计划追溯。':serviceDelivered?'测试：项目已交付，按服务到期日前 30 天跟进续签；到期记录不代表尚未续签。':'测试：本记录为计划服务期限，交付验收后按实际合同启用并核对到期日，当前尚未提供运维服务。','项目':link(id)});
    }
  }

  // Each employee has one shared daily capacity ledger across all ten projects.
  // Reserve today's multi-project work before assigning historical hours.
  const occupied=new Map(), assigned=new Map();let timesheetCount=0;
  const used=(who,day)=>occupied.get(who+'|'+day)||0;
  function hoursEntry(info,who,offset,hours) {
    const workDate=at(offset), pm=managers.find(manager=>manager.id===info.pmId), isPM=who===pm.id;
    assert(hours>0&&hours<=8,'无效工时');assert(used(who,workDate)+hours<=8,`${who} ${workDate} 超过 8 小时`);
    occupied.set(who+'|'+workDate,used(who,workDate)+hours);
    const key=info.id+'|'+who;assigned.set(key,(assigned.get(key)||0)+hours);
    add('timesheets',PREFIX+'timesheet-'+String(++timesheetCount).padStart(5,'0'),{'记录':`测试工时 ${workDate} ${info.name}`,'日期':workDate,'工时数':hours,'工作类型':isPM?(info.scenarioIndex<2?'需求':info.scenarioIndex===5?'客户沟通':'项目管理'):(info.scenarioIndex>=5?'交付实施':'开发'),'工作内容':`测试工作内容：${isPM?'核对阶段计划、客户反馈及当日交付事项':'处理已确认功能、接口或交付问题并提交测试记录'}；本条 ${hours} 小时仅归属${info.name}。`,'状态':'已提交','项目':link(info.id),'填报人':person(who),'投入角色':isPM?'项目经理':'开发','录入人ID':pm.id,'录入人姓名':pm.name});
  }
  for(const pm of managers) {
    const current=projectInfo.filter(info=>info.pmId===pm.id), normal=current.find(info=>info.scenarioIndex===2), over=current.find(info=>info.scenarioIndex===4), accept=current.find(info=>info.scenarioIndex===5);
    hoursEntry(normal,pm.id,0,3);hoursEntry(over,pm.id,0,3);hoursEntry(accept,pm.id,0,2);
    hoursEntry(normal,pm.devs[0],0,4);hoursEntry(over,pm.devs[0],0,4);
    hoursEntry(normal,pm.devs[1],0,4);hoursEntry(accept,pm.devs[1],0,4);
  }
  // Shorter windows go first. A bounded reverse scan deterministically finds
  // remaining capacity without fabricating overtime or future work.
  for(const info of [...projectInfo].sort((a,b)=>(SCENARIOS[a.scenarioIndex].last-SCENARIOS[a.scenarioIndex].phases[0][0])-(SCENARIOS[b.scenarioIndex].last-SCENARIOS[b.scenarioIndex].phases[0][0])||a.id.localeCompare(b.id))) {
    const pm=managers.find(manager=>manager.id===info.pmId), scenario=SCENARIOS[info.scenarioIndex];
    const pmHours=Math.floor(info.actualHours/4), devHours=info.actualHours-pmHours;
    const targets=[[pm.id,pmHours],[pm.devs[0],Math.floor(devHours/2)],[pm.devs[1],Math.ceil(devHours/2)]];
    for(const [who,target] of targets) {
      let remaining=target-(assigned.get(info.id+'|'+who)||0);
      assert(remaining>=0,'预留今日工时超过项目人员总投入');
      for(let offset=scenario.last;remaining>0&&offset>=scenario.phases[0][0];offset--) {
        const available=8-used(who,at(offset));
        if(available>0){const hours=Math.min(available,remaining);hoursEntry(info,who,offset,hours);remaining-=hours;}
      }
      assert(remaining===0,`${info.name} ${who} 无法在项目周期内安排 ${remaining} 小时`);
    }
  }
  for(let i=1;i<=5;i++) add('comms',PREFIX+'unclaimed-'+i,{'主题':`测试待认领听记${i}：候选客户需求沟通`,'沟通日期':at(-i),'沟通人':[],'客户联系人':'测试待匹配联系人'+i,'来源':'闪记','纪要摘要':'完全虚构的测试听记。请项目经理判断是否属于自己的项目并认领；尚未关联任何项目，不计入 50 个项目。','关键词':'测试,待认领','客户情绪':'中性','待办事项':'测试：核对客户和项目后认领。','商机线索':'','听记ID':PREFIX+'unclaimed-minutes-'+i,'听记链接':'','项目':link('')});

  const todayManagers=managers.map(pm=>{
    const projectIds=new Set(projectInfo.filter(info=>info.pmId===pm.id&&!info.closed).map(info=>info.id));
    const team=rows.timesheets.filter(row=>row.fields['日期']===date&&projectIds.has(row.fields['项目'].linkedRecordIds[0]));
    const personal=team.filter(row=>row.fields['填报人'][0].unionId===pm.id);
    const byProject=entries=>[...new Set(entries.map(row=>row.fields['项目'].linkedRecordIds[0]))].map(projectId=>({projectId,name:projectInfo.find(info=>info.id===projectId).name,hours:entries.filter(row=>row.fields['项目'].linkedRecordIds[0]===projectId).reduce((n,row)=>n+row.fields['工时数'],0)}));
    return {id:pm.id,name:pm.name,personalHours:personal.reduce((n,row)=>n+row.fields['工时数'],0),personalProjects:byProject(personal),teamHours:team.reduce((n,row)=>n+row.fields['工时数'],0),teamPeople:[...new Set(team.map(row=>row.fields['填报人'][0].unionId))].length,teamProjects:byProject(team)};
  });
  const counts={...Object.fromEntries(Object.keys(TABLES).map(name=>[name,rows[name].length])),activeProjects:45,closedProjects:5,workloads:Object.keys(state.workloads).length,workloadItems:Object.values(state.workloads).reduce((n,value)=>n+value.items.length,0),workloadHistory:Object.values(state.workloads).reduce((n,value)=>n+value.history.length,0),attachments:files.size,linkedCommunications:150,unclaimedCommunications:5,audit:state.audit.length};
  const summary={format:1,fixture:'50 个完整链条的虚构本地测试项目',baseDate:date,counts,scenarios:SCENARIOS.map(scenario=>({name:scenario.name,count:5,excludedFromDailyStatistics:!!scenario.closed})),managers:managers.map(pm=>({id:pm.id,name:pm.name,developers:pm.devs,projects:10,activeProjects:9,closedProjects:1})),today:{date,managers:todayManagers,personalHours:todayManagers.reduce((n,pm)=>n+pm.personalHours,0),teamHours:todayManagers.reduce((n,pm)=>n+pm.teamHours,0)},projectTotals:projectInfo,dailyCapacity:{limitHours:8,observedMaxHours:Math.max(...occupied.values()),employeeDays:occupied.size},notes:['全部为虚构测试数据，与真实钉钉及旧表没有同步关系。','每项目包含 6 项工作量、5 个阶段、项目经理及开发工时、3 条沟通、1 项风险、3 笔分期回款、1 项服务期限及 2 个真实 Excel 附件。','已关闭项目保留历史但不参加日常统计；暂停和已关闭项目今天无工时。','团队工时包含项目经理本人，不能与本人工时相加。','未付款明确记为 0；未交付项目的运维记录明确标为计划服务，尚未启用。']};
  assert(counts.projects===50&&counts.workloadItems===300&&counts.milestones===250&&counts.attachments===100,'关联数据计数不正确');
  for(const info of projectInfo) {
    const work=state.workloads[info.id];
    assert(round(work.items.reduce((n,item)=>n+item.days,0))===info.estDays,'工作量与项目评估不一致：'+info.id);
    const actual=rows.timesheets.filter(row=>row.fields['项目'].linkedRecordIds[0]===info.id).reduce((n,row)=>n+row.fields['工时数'],0);
    assert(actual===info.actualHours,'项目实际工时不一致：'+info.id);
    const payments=rows.payments.filter(row=>row.fields['项目'].linkedRecordIds[0]===info.id);
    assert(payments.reduce((n,row)=>n+row.fields['应收金额'],0)===info.contractAmount,'应收分期合计不等于合同：'+info.id);
    assert(payments.every(row=>row.fields['实际回款金额']>=0&&row.fields['实际回款金额']<=row.fields['应收金额']),'实收超出应收：'+info.id);
  }
  return {state,files,summary};
}

function readArgs(argv) {
  const result={};
  for(let i=0;i<argv.length;i+=2) {
    const key=argv[i];assert(['--out','--date'].includes(key)&&argv[i+1], '用法：node scripts/seed-full-demo.js --out <新建或空目录> --date YYYY-MM-DD');
    assert(!Object.hasOwn(result,key.slice(2)),'参数不能重复：'+key);result[key.slice(2)]=argv[i+1];
  }
  assert(result.out&&result.date,'必须指定 --out 与 --date');return result;
}
async function main(argv=process.argv.slice(2)) {
  const args=readArgs(argv), output=path.resolve(args.out);
  assert(output!==path.parse(output).root,'不能使用文件系统根目录');
  if(fs.existsSync(output)) {
    const stat=fs.lstatSync(output);assert(stat.isDirectory()&&!stat.isSymbolicLink(),'输出路径必须是实际目录，不能是符号链接');
    assert(!fs.existsSync(path.join(output,'backend-state.json'))&&!fs.existsSync(path.join(output,'server.lock')),'拒绝覆盖现有数据或正在使用的服务目录');
    assert(fs.readdirSync(output).length===0,'输出目录必须为空，现有数据不会被覆盖');
  }
  const {state,files,summary}=await buildDataset({date:args.date});
  fs.mkdirSync(output,{recursive:true,mode:0o700});
  // Re-check after the potentially expensive build to avoid racing a live app.
  assert(fs.readdirSync(output).length===0,'输出目录在生成期间发生变化，停止写入');
  const lock=path.join(output,'.seed-full-demo.lock');
  const lockFd=fs.openSync(lock,'wx',0o600);
  try {
    const fileDir=path.join(output,'workload-files');fs.mkdirSync(fileDir,{mode:0o700});
    for(const [id,buffer] of files)fs.writeFileSync(path.join(fileDir,id),buffer,{flag:'wx',mode:0o600});
    fs.writeFileSync(path.join(output,'seed-summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.writeFileSync(path.join(output,'backend-state.json'),JSON.stringify(state,null,2)+'\n',{flag:'wx',mode:0o600});
    process.stdout.write(JSON.stringify({output,baseDate:args.date,counts:summary.counts,today:summary.today,dailyCapacity:summary.dailyCapacity},null,2)+'\n');
  } finally {fs.closeSync(lockFd);fs.unlinkSync(lock);}
}
module.exports={buildDataset,SCENARIOS,dateAt};
if(require.main===module)main().catch(error=>{process.stderr.write('测试数据生成失败：'+error.message+'\n');process.exitCode=1;});
