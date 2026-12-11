import { workspaceFetch } from './auth.js';
import { downloadPlanTemplate, mountPlanning } from './planning.js';
import { projectActions,projectDetailFields,projectDetailsChanges } from './management.js';
import { bindPeoplePickers,peoplePicker } from './people-picker.js';
import { activeManagerNames, bindFilterActions, healthDetails, managerSwitch, projectHealth, selectDashboard } from './dashboard.js';
import { renderProjectInsights } from './project-insights.js';
import { openWorkhourForm, workhourButton } from './workhours.js';
import { openProjectCustomerEditor, communicationCard, bindCommunicationCards } from './customer.js';

const pageNames = {
  comms:'客户沟通',risks:'风险登记册',customerIssues:'客户问题与责任',
  projects: '项目台账', payments: '回款管理', milestones: '交付阶段',
  ops: '运维台账', activities: '项目跟进',workhours:'工时填报',team:'团队投入'
};
const pageSize = 15;
const currency = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
const collator = new Intl.Collator('zh-CN', {numeric: true});
const projectStages = ['立项', '需求方案', '执行交付', '验收', '已结项', '运维中', '暂停'];
const activityKinds = ['跟进', '沟通', '风险'];
const chinaDay = new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'});

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}
function numberKnown(value) { return typeof value === 'number' && Number.isFinite(value); }
function money(value) { return numberKnown(value) ? '¥' + currency.format(value) : '—'; }
function display(value) { return value === null || value === undefined || value === '' ? '—' : esc(value); }
function people(value) { return String(value || '').split(/[、，,；;]/).map(s => s.trim()).filter(Boolean); }
function localDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone:'Asia/Shanghai'
  }).format(date);
}
function dueStatus(date, asOf = chinaDay.format(new Date())) {
  if (!date) return '未填日期';
  const days = (Date.parse(date + 'T00:00:00Z') - Date.parse(asOf + 'T00:00:00Z')) / 86400000;
  if (!Number.isFinite(days)) return '有到期日';
  if (days < 0) return '已到期';
  return days <= 30 ? '30天内到期' : days<=60?'60天内到期':'在保';
}
function opsCalendar(ctx,rows) {
  const query=ctx.route.query,now=chinaDay.format(new Date()),requested=query.get('month');
  const month=/^\d{4}-(0[1-9]|1[0-2])$/.test(requested || '')?requested:now.slice(0,7);
  const start=new Date(month+'-01T00:00:00Z');
  const monthDate=offset=>new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+offset,1));
  const end=monthDate(1),days=Math.round((end-start)/86400000),byDay=new Map();
  for (const o of rows) {
    if (!o.expiresOn?.startsWith(month+'-')) continue;
    if (!byDay.has(o.expiresOn)) byDay.set(o.expiresOn,[]);
    byDay.get(o.expiresOn).push(o);
  }
  const calendarLink=(params,label,cls='rec-btn',attrs='')=>`<a class="${cls}" href="${esc(href('ops','',paramsWith(query,params)))}" ${attrs}>${esc(label)}</a>`;
  const months=[...new Set(rows.filter(o=>o.expiresOn).map(o=>o.expiresOn.slice(0,7)))].sort();
  const blanks=(start.getUTCDay()+6)%7,bits=Array.from({length:blanks},()=>'<td></td>');
  for(let d=1;d<=days;d++){
    const date=month+'-'+String(d).padStart(2,'0'),n=byDay.get(date)?.length;
    bits.push('<td>'+ (n?calendarLink({day:date,p:1},d+' · '+n,'calendar-date','aria-current="'+(date===query.get('day')?'date':'false')+'" aria-label="'+date+'，'+n+' 项服务到期"'):'<span>'+d+'</span>')+'</td>');
  }
  const weeks=[];
  for(let i=0;i<bits.length;i+=7) weeks.push('<tr>'+bits.slice(i,i+7).join('')+'</tr>');
  const selected=byDay.has(query.get('day'))?query.get('day'):'';
  return `<section class="rec-panel rec-report"><h2>到期日历</h2><div class="service-calendar-controls">
    ${calendarLink({month:monthDate(-1).toISOString().slice(0,7),day:null},'‹ 上月')} <b>${start.getUTCFullYear()}年${start.getUTCMonth()+1}月</b>
    ${calendarLink({month:end.toISOString().slice(0,7),day:null},'下月 ›')}<div class="calendar-months"><span>有到期的月份</span>
    ${months.map(m=>calendarLink({month:m,day:null},m,'calendar-month','aria-current="'+(m===month?'date':'false')+'"')).join('') || '无'}</div></div><div class="rec-scroll"><table class="rec-table service-calendar"><thead><tr>
    ${[...'一二三四五六日'].map(v=>'<th>周'+v+'</th>').join('')}</tr></thead><tbody>${weeks.join('')}</tbody></table></div>
    ${selected?'<h3>'+esc(selected)+' 到期服务</h3>'+((byDay.get(selected) || []).map(o=>`<p><a class="rec-link" href="${esc(routeToRecord(ctx,'ops',o.id))}">${display(o.name || o.client)}</a>
    ${o.projectId && ctx.data.projects.some(p=>p.id===o.projectId)?'<a class="rec-btn" href="'+esc(routeToRecord(ctx,'projects',o.projectId,'business'))+'">查看项目</a>':'<small>尚未关联项目</small>'}</p>`).join('')):''}</section>`;
}
function paymentStatus(row) {
  if (row.separateReceiptId) return '计划（实收另录）';
  if (!numberKnown(row.due) || !numberKnown(row.received)) return '待核实';
  if (row.due === 0 && row.received === 0) return '无应收';
  if (row.received > row.due) return '超收';
  if (row.received === row.due) return '已收';
  return row.received > 0 ? '部分回款' : '未收';
}
function paymentDueDate(row) {
  return row.planDueDate ? display(row.planDueDate)+'（计划）' : display(row.dueDate);
}
function badge(label) {
  if (!label) return '<span class="rec-muted">—</span>';
  const tone = ['正常','已结项','已完成','已收','服务中','已归档'].includes(label) ? 'green'
    : ['超出评估','已到期','风险','逾期'].includes(label) ? 'red'
    : ['预警','暂停','待核实','30天内到期','部分回款','验收'].includes(label) ? 'amber'
    : ['立项','执行交付','进行中','需求方案','运维中','跟进','沟通'].includes(label) ? 'blue' : 'gray';
  return `<span class="rec-badge rec-${tone}">${esc(label)}</span>`;
}
function href(page, id = '', query = {}) {
  const params = new URLSearchParams(query).toString();
  return '#/' + page + (id ? '/' + encodeURIComponent(id) : '') + (params ? '?' + params : '');
}
function paramsWith(query, changes) {
  const next = new URLSearchParams(query);
  for (const [key,value] of Object.entries(changes)) {
    if (value === '' || value == null || (key === 'p' && value === 1)) next.delete(key);
    else next.set(key,String(value));
  }
  return Object.fromEntries(next);
}
function button(ctx, action, label, icon, primary = false) {
  return `<button type="button" class="rec-btn${primary?' rec-primary':''}" data-rec-action="${action}">${ctx.icon(icon)}<span>${label}</span></button>`;
}
function editRow(kind,id,label) {
  return `<button type="button" class="rec-edit-row" data-rec-action="${kind}" data-rec-id="${esc(id)}">${label}</button>`;
}
export function deleteControl(ctx,kind,row,{label,buttonClass='rec-edit-row'}={}) {
  if(ctx.session.user?.role!=='owner' || kind==='comms' && row.convertedRiskId) return '';
  return `<button type="button" class="${esc(buttonClass)}" data-delete-kind="${esc(kind)}" data-delete-id="${esc(row.id)}">${esc(label || (kind==='customerIssues'?'清除登记':'删除'))}</button>`;
}
export function confirmDeletion(ctx,kind,row) {
  const noun=({activities:'跟进',comms:'沟通',risks:'风险',customerIssues:'客户问题',payments:'分期回款',ops:'运维服务',workhours:'工时'})[kind];
  const title=(kind==='customerIssues'?'清除':'删除')+noun;
  const label=row.title || row.name || row.description || row.stage || row.body || row.content || noun;
  const project=ctx.data.projects.find(p=>p.id===row.projectId);
  const detail=kind==='customerIssues'?'清除分类、说明、日期及确认链接。已提交的确认文件会保留。':
    '确认后该记录从工作台和日常统计中移除，删除前内容和操作人留档。';
  openForm(ctx,{title,fields:`<p class="rec-form-context">${esc(project?.name || row.client || '独立服务')} · ${esc(label)}</p><p>${detail}</p>`,
    submitText:'确认'+title,submit:()=>submitJson(ctx,'api/workspace/deletions/'+kind+'/'+encodeURIComponent(row.id).replace(/%3A/gi,':'),'POST',
      {version:ctx.data.version,projectId:row.projectId ?? null,revision:row.revision ?? 0,confirmed:true}),
    after:()=>{if(ctx.route.page===kind && ctx.route.id===row.id)ctx.navigate(kind,'',Object.fromEntries(ctx.route.query));}});
}
function bindDeletion(ctx) {
  for (const button of ctx.root.querySelectorAll('[data-delete-kind]')) button.onclick=()=>{
    const kind=button.dataset.deleteKind,row=ctx.data[kind].find(r=>r.id===button.dataset.deleteId);
    if (row) confirmDeletion(ctx,kind,row);
  };
}
function option(value, selected, label = value) {
  return `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
}
function selectFilter(name, label, values, query) {
  const current = query.get(name) || '';
  const options = [...new Set([...values, current].filter(Boolean))];
  return `<select name="${name}" aria-label="${label}">${option('',current,'全部'+label)}${options.map(v => option(v,current)).join('')}</select>`;
}
export function ledgerFilters(ctx,{placeholder,count,dates,hidden={},managerButtons=false,manager=ctx.route.query.get('owner') || '',term=ctx.route.query.get('q') || ''}) {
  const dateRange=dates?'<div class="ledger-period"><label>时间 <input type="date" name="'+dates[0]+'" aria-label="开始日期" value="'+esc(dates[2])+'"></label><span>至</span><input type="date" aria-label="结束日期" name="'+dates[1]+'" value="'+esc(dates[3])+'"></div>':'';
  const managers=managerButtons?managerSwitch(ctx,manager,true):'<label>项目经理<select aria-label="项目经理" name="owner">'+option('',manager,'全部')+activeManagerNames(ctx.data).map(n=>option(n,manager,n)).join('')+'</select></label>';
  return '<form class="ledger-filters" aria-label="列表筛选">'+Object.entries(hidden).map(([k,v])=>'<input type="hidden" name="'+esc(k)+'" value="'+esc(v)+'">').join('')+
    dateRange+managers+
    '<input class="ledger-search" type="search" name="q" aria-label="'+esc(placeholder)+'" placeholder="'+esc(placeholder)+'" value="'+esc(term)+'">'+
    (count==null?'':'<span class="ledger-count">'+esc(count)+'</span>')+(term?'<button type="button" class="rec-btn" data-clear-ledger>清除搜索</button>':'')+'</form>';
}
export function bindLedgerFilters(form,submit,invalid) {
  form.onsubmit=event=>{
    event.preventDefault();
    const [from,to]=form.querySelectorAll('input[type=date]');
    if(from?.value && to?.value && from.value>to.value){
      if(invalid)invalid('开始日期不能晚于结束日期');
      from.value=from.defaultValue;to.value=to.defaultValue;return;
    }
    submit(Object.fromEntries(new FormData(form)));
  };
  form.querySelectorAll('select,input[type=date]').forEach(control=>control.onchange=()=>form.requestSubmit());
  const clear=form.querySelector('[data-clear-ledger]');
  if(clear)clear.onclick=()=>{form.elements.q.value='';form.requestSubmit();};
  bindFilterActions(form);
}
function routeToRecord(ctx, page, id, tab) {
  const back = {from:ctx.route.page,fromId:ctx.route.id || '',back:ctx.route.query.toString()};
  if (tab) back.tab = tab;
  return href(page,id,Object.fromEntries(Object.entries(back).filter(([,v]) => v)));
}
function projectAnchor(ctx, project, tab) {
  if (!project) return '<span class="rec-muted">未关联项目</span>';
  return `<a href="${esc(routeToRecord(ctx,'projects',project.id,tab))}" class="rec-link rec-project-link">${esc(project.name)}</a>`;
}
function backLink(ctx) {
  const from = ctx.route.query.get('from');
  const previous = from==='overview' || Object.hasOwn(pageNames,from) ? from : ctx.route.page;
  const query = from === previous ? new URLSearchParams(ctx.route.query.get('back') || '') : {};
  const id = from===previous && ['projects','ops','comms','risks','customerIssues'].includes(from) ? ctx.route.query.get('fromId') || '' : '';
  const label = previous==='overview' ? '交付总览' : previous==='workhours' && query.get('tab')==='analysis'?'工时分析':id && previous==='projects'?'项目详情':id && previous==='ops'?'运维详情':pageNames[previous];
  return `<a class="rec-back" href="${esc(href(previous,id,query))}">${ctx.icon('chevron-left')}返回${label}</a>`;
}
function header(title, subtitle, actions = '') {
  return `<header class="rec-head"><div><h1>${esc(title)}</h1>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div>${actions?`<div class="rec-actions">${actions}</div>`:''}</header>`;
}
function sums(rows, field) {
  const known = rows.filter(r=>numberKnown(r[field]));
  return {count:known.length,amount:known.length ? known.reduce((n,r)=>n+Math.round(r[field]*100),0)/100 : null};
}
function metric(label,value,note = '') {
  return `<div class="rec-metric"><span>${esc(label)}</span><strong>${esc(value)}</strong>${note?`<small>${esc(note)}</small>`:''}</div>`;
}
function findText(row, fields, term) {
  return !term || fields.some(key => String(row[key] ?? '').toLocaleLowerCase().includes(term));
}

function reportPanel(title,content) {
  return '<section class="rec-panel rec-report"><h2>'+esc(title)+'</h2>'+content+'</section>';
}
function contractReport(ctx,projects) {
  const status=p=>p.paymentNeedsReview || p.contractBalance==null?'资料待补':p.contractBalance>0?'未回款':p.contract>0?'已全额':'';
  const buckets=['全部','资料待补','未回款','已全额'],query=ctx.route.query;
  const filter=buckets.includes(query.get('contracts'))?query.get('contracts'):'全部';
  const rows=projects.filter(p=>filter==='全部'||status(p)===filter).sort((a,b)=>(b.contractBalance??-1)-(a.contractBalance??-1));
  const tabs='<nav class="project-stage-tabs" aria-label="合同回款筛选">'+buckets.map(key=>{
    const count=key==='全部'?projects.length:projects.filter(p=>status(p)===key).length;
    return '<a href="'+esc(href('payments','',paramsWith(query,{contracts:key==='全部'?null:key,p:1})))+'"'+(key===filter?' aria-current="true"':'')+'>'+key+' <small>'+count+'</small></a>';
  }).join('')+'</nav>';
  const rate=p=>p.contract>0 && p.collected!=null?100*p.collected/p.contract:null;
  const pct=p=>rate(p)==null?'待核实':currency.format(rate(p))+'%';
  const signals=p=>[p.contractStatus==='未补签'?'合同未补签':'',p.overdue>0?'分期逾期 '+money(p.overdue):'',status(p)==='资料待补'?'资料待补':''].filter(Boolean).join(' · ')||'—';
  const balanceLabel=p=>p.contractBalance==null?'待核实':money(p.contractBalance);
  const sumLabel=(ps,key)=>{const amount=sums(ps,key).amount;return amount==null?'待核实':money(amount);};
  const overdueLabel=ps=>{
    const known=sums(ps,'overdue').amount,unverified=ps.some(p=>p.paymentNeedsReview);
    if(known==null || (!known && unverified))return '待核实';
    return money(known)+(unverified?' · 另有待核实':'');
  };
  const pending=projects.filter(p=>status(p)==='资料待补').length;
  const metrics=metric('合同总额',sumLabel(projects,'contract'),projects.length+' 个项目')+
    metric('已录回款',sumLabel(projects,'collected'),pending+' 个项目资料待补')+
    metric('合同余额（含待核实）',sumLabel(projects,'contractBalance'),pending?'存在待核实项目':'按已录数据汇总')+
    metric('已到期未回款',overdueLabel(projects),projects.filter(p=>p.overdue>0).length+' 个项目有已核实逾期');
  const ledger=reportPanel('合同与回款台账',tabs+compactTable(ctx,['客户 / 项目','负责PM','合同额','产品金额','开发服务包','已录回款','合同余额','回款率','风险'],
    rows.map(p=>[projectAnchor(ctx,p,'business')+'<small class="rec-secondary">'+display(p.client)+'</small>',display(p.owner),money(p.contract),money(p.productAmount),money(p.serviceAmount),money(p.collected),balanceLabel(p),pct(p),esc(signals(p))])));
  const groups=new Map();
  for(const p of projects) {
    const owner=p.owner||'待分配';
    if(!groups.has(owner))groups.set(owner,[]);
    groups.get(owner).push(p);
  }
  const grouped=reportPanel('按负责人汇总合同余额',compactTable(ctx,['负责PM','项目数','已核实合同余额','余额待核实项目','已核实逾期','回款率'],
    [...groups].map(([owner,ps])=>{
      const known=ps.filter(p=>p.contract>0 && p.collected!=null);
      const percent=known.length?Math.round(100*sums(known,'collected').amount/sums(known,'contract').amount)+'%':'待核实';
      return [esc(owner),ps.length,sumLabel(ps,'contractBalance'),ps.filter(p=>p.contractBalance==null).length,overdueLabel(ps),percent];
    })));
  const bands=new Map(['已全额','大部分','部分','未回款','资料待补'].map(label=>[label,0]));
  for(const p of projects) {
    const r=rate(p),group=status(p)==='资料待补'||r==null?'资料待补':r>=100?'已全额':r>=60?'大部分':r>0?'部分':'未回款';
    bands.set(group,bands.get(group)+1);
  }
  const colors=['#346ad3','#845dc7','#43559b','#c78d33','#8b96ac'];
  let offset=0;
  const segments=[...bands.values()].map((value,index)=>{
    const start=offset;offset+=projects.length?value/projects.length*100:0;
    return value?colors[index]+' '+start+'% '+offset+'%':'';
  }).filter(Boolean);
  const legend=[...bands].map(([name,count],i)=>'<li><i style="background:'+colors[i]+'"></i>'+name+' <strong>'+count+'</strong></li>').join('');
  const ring=projects.length?'<div class="payment-distribution"><div class="payment-ring" style="background:conic-gradient('+segments.join(',')+')" aria-hidden="true"><span>'+projects.length+'<small>项目</small></span></div><ul>'+legend+'</ul></div>':'<p>当前筛选下没有项目。</p>';
  const amounts=projects.filter(p=>p.contractBalance>0).sort((a,b)=>b.contractBalance-a.contractBalance).slice(0,8);
  const bars=(items,max)=>items.length?items.map(([label,value,text])=>'<div class="rec-bar"><span>'+label+'</span><progress max="'+Math.max(1,max)+'" value="'+value+'"></progress><strong>'+esc(text)+'</strong></div>').join(''):'<p class="rec-muted">暂无已录余额</p>';
  const analysis=reportPanel('回款分析','<div class="rec-charts"><div><h3>回款率分布</h3>'+ring+'</div><div><h3>合同余额 TOP8</h3>'+
    bars(amounts.map(p=>[projectAnchor(ctx,p,'business'),p.contractBalance,money(p.contractBalance)]),amounts[0]?.contractBalance||0)+'</div></div>');
  const reminders=projects.filter(p=>signals(p)!=='—');
  const remindersView=reportPanel('回款规则提醒',reminders.length?compactTable(ctx,['项目','核对事项'],reminders.map(p=>[projectAnchor(ctx,p,'business'),esc(signals(p))])):'<p>当前范围暂无已识别的回款提醒。</p>');
  return {metrics,summary:ledger+grouped+analysis+remindersView};
}
function serviceReport(ctx,rows) {
  const buckets=['待补日期','已超期','30天内','60天内','正常在保','免费运维'];
  const group=o=>!o.expiresOn?'待补日期':o.status==='已到期'?'已超期':o.fee===0?'免费运维':o.status==='30天内到期'?'30天内':o.status==='60天内到期'?'60天内':'正常在保';
  const acts=service=>'<button type="button" class="rec-btn small-action" data-rec-action="edit-ops" data-rec-id="'+esc(service.id)+'">编辑运维</button>';
  const projectById=new Map(ctx.data.projects.map(p=>[p.id,p]));
  const board=reportPanel('到期看板','<div class="service-board">'+buckets.map(label=>{
    const col=rows.filter(o=>group(o)===label).sort((a,b)=>(a.expiresOn||'').localeCompare(b.expiresOn||''));
    return '<section><h3>'+label+' <small>'+col.length+'</small></h3>'+(col.length?col.map(o=>{
      const p=projectById.get(o.projectId);
      const target=p?routeToRecord(ctx,'projects',p.id,'business'):routeToRecord(ctx,'ops',o.id);
      return '<div class="service-card"><a class="rec-link" href="'+esc(target)+'">'+display(o.client||o.name)+'</a><p>'+display(o.name)+'</p><span>'+display(o.expiresOn)+' · '+display(o.owner)+'</span><p>'+money(o.fee)+' / 年</p>'+acts(o)+'</div>';
    }).join(''):'<p class="rec-muted">无</p>')+'</section>';
  }).join('')+'</div>');
  const urgent=rows.filter(o=>o.status==='已到期'),soon=rows.filter(o=>o.status==='30天内到期'),free=rows.filter(o=>o.fee===0),known=sums(rows,'fee');
  const list=(group,text)=>group.length?'<p><strong>'+text+'（'+group.length+'）</strong>　'+group.map(o=>'<a class="rec-link" href="'+esc(routeToRecord(ctx,'ops',o.id))+'">'+display(o.name||o.client)+'</a>').join('、')+'</p>':'';
  return {metrics:metric('运维记录',rows.length+' 条')+metric('30天内到期',soon.length+' 条')+metric('已超期',urgent.length+' 条')+
    metric('已录年运维费',money(known.amount),(rows.length-known.count)+' 条费用待补 · 已录服务器费 '+money(sums(rows,'serverFee').amount)),
    summary:board+opsCalendar(ctx,rows)+reportPanel('运维规则提醒',list(urgent,'已超运维期')+list(soon,'30 天内续签')+list(free,'免费运维')||'<p>当前范围暂无已识别的超期、临期或免费服务。</p>')};
}

function buildList(ctx) {
  const {data,route} = ctx;
  const query=route.query;
  const term=(query.get('q') || '').trim().toLocaleLowerCase();
  const projects=new Map(data.projects.map(p=>[p.id,p]));
  const matchesProject=row=>!query.get('project') || row.projectId===query.get('project');
  const matchesOwner=row=>!query.get('owner') || people(row.owner).includes(query.get('owner'));
  const status=query.get('status') || '';
  const projectFor=id=>projects.get(id);
  const col=(key,label,displayCell,extra='')=>({key,label,displayCell,extra});
  const textCol=(key,label)=>col(key,label,row=>display(row[key]));
  const numCol=(key,label)=>col(key,label,row=>money(row[key]),'rec-num');
  const enriched=rows=>rows.map(r=>({...r,projectName:projectFor(r.projectId)?.name || '',projectClient:projectFor(r.projectId)?.client || ''}));
  const projectCol=tab=>col('projectName','所属项目',r=>projectAnchor(ctx,projectFor(r.projectId),tab),'rec-wide');
  if (route.page==='ops') {
    const visible=enriched(data.ops).map(o=>({...o,status:dueStatus(o.expiresOn)})).filter(o=>
      matchesProject(o) && matchesOwner(o) && findText(o,['name','client','owner','projectName','scope','note'],term) &&
      (!query.get('fromDate') || o.expiresOn && o.expiresOn>=query.get('fromDate')) && (!query.get('toDate') || o.expiresOn && o.expiresOn<=query.get('toDate')));
    const bands=['已到期','30天内到期','60天内到期','在保','免费','未填日期'];
    const inBand=(o,band)=>band==='免费'?o.fee===0:o.status===band;
    const rows=visible.filter(o=>!status || inBand(o,status));
    return {rows, all:data.ops.length, item:'条运维记录',search:'搜索客户、运维名称或负责人',
      primary:button(ctx,'add-ops','添加运维记录','plus',true),subtitle:'服务期限、续费跟进与已录费用',...serviceReport(ctx,rows),detailsTitle:'运维明细',
      filters:'<label>时间 <input aria-label="开始日期" type="date" name="fromDate" value="'+esc(query.get('fromDate'))+'"></label><label>至 <input aria-label="结束日期" type="date" name="toDate" value="'+esc(query.get('toDate'))+'"></label>'+
        selectFilter('owner','项目经理',data.ops.flatMap(o=>people(o.owner)),query),
      rowFilters:selectFilter('status','期限状态',bands,query),
      cols:[col('name','运维事项 / 客户',o=>`<a class="rec-link rec-project-link" href="${esc(routeToRecord(ctx,'ops',o.id))}">${display(o.name || o.client)}</a><small class="rec-secondary">${display(o.client)}</small>`,'rec-wide'),
        textCol('owner','负责人'),textCol('expiresOn','到期日期'),col('status','期限状态',o=>badge(o.status)),numCol('fee','运维费'),numCol('serverFee','服务器费'),
        col('','操作',o=>editRow('edit-ops',o.id,'编辑 / 续签')+deleteControl(ctx,'ops',o))]};
  }
  if (route.page==='payments') {
    const rows=enriched(data.payments).map(r=>({...r,owner:projectFor(r.projectId)?.owner,status:paymentStatus(r),dueDate:r.dueDate || r.planDueDate}))
      .filter(r=>matchesProject(r) && matchesOwner(r) && (!status || status===r.status ||
        (status==='资料待补' && !r.separateReceiptId && (r.sourceChanged || r.balance==null || r.balance>0 && !r.dueDate && !r.planDueDate)) ||
        (status==='未回款' && r.balance>0) || (status==='已全额' && r.status==='已收') ||
        (status==='已到期未回款' && r.overdue>0)) && findText(r,['projectName','projectClient','stage','owner'],term));
    const projectsInReport=data.projects.filter(p=>(!query.get('project') || p.id===query.get('project')) && matchesOwner(p) && findText(p,['name','client','owner'],term));
    return {rows,all:data.payments.length,item:'笔分期',search:'搜索客户 / 项目 / 负责人',subtitle:'合同与分期回款，由项目经理跟进',
      ...contractReport(ctx,projectsInReport),detailsTitle:'分期回款记录',
      primary:data.projects.length?button(ctx,'payment','添加回款记录','plus',true):'',
      filters:selectFilter('owner','项目经理',data.projects.flatMap(p=>people(p.owner)),query),
      rowFilters:selectFilter('status','分期状态',['资料待补','未回款','已全额','已到期未回款','部分回款','无应收','超收'],query)+
        (data.projects.length?button(ctx,'payment','添加回款记录','plus'):''),
      cols:[projectCol('payments'),textCol('stage','期次'),numCol('due','分期应收'),numCol('received','分期实收'),numCol('balance','分期余额'),
        col('status','回款状态',r=>badge(r.sourceChanged?'导入变更待核对':r.status)),col('dueDate','应收日期',paymentDueDate),numCol('overdue','逾期差额'),textCol('receivedDate','回款日期'),col('','操作',r=>editRow('edit-payment',r.id,'编辑')+deleteControl(ctx,'payments',r))]};
  }
  if (route.page==='milestones') {
    const rows=enriched(data.milestones).filter(r=>matchesProject(r) && (!status || status===r.status) && findText(r,['projectName','projectClient','name','sourceText'],term));
    return {rows,all:data.milestones.length,item:'条阶段记录',search:'搜索项目、阶段或交付内容',
      filters:selectFilter('status','状态',data.milestones.map(m=>m.status),query),
      cols:[projectCol('milestones'),textCol('name','阶段'),col('status','状态',m=>badge(m.status)),textCol('dueOn','计划完成 / 上线日期'),col('sourceText','阶段记录',m=>display(m.sourceText),'rec-wrap'),
        col('','操作',m=>'<a class="rec-link" href="'+esc(routeToRecord(ctx,'projects',m.projectId,'delivery'))+'">查看 / 更新阶段</a>')]};
  }
  const rows=enriched(data.activities).filter(r=>matchesProject(r) && (!query.get('kind') || r.kind===query.get('kind')) && findText(r,['projectName','projectClient','body','kind'],term))
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  return {rows,all:data.activities.length,item:'条记录',search:'搜索项目或跟进内容',filters:selectFilter('kind','类型',activityKinds,query),
    primary:button(ctx,'activity','记录跟进','plus',true),cols:[projectCol('activities'),col('kind','类型',r=>badge(r.kind)),col('body','跟进内容',r=>display(r.body),'rec-wrap'),col('createdAt','登记时间',r=>display(localDate(r.createdAt))),...(ctx.session.user?.role==='owner'?[col('','操作',r=>deleteControl(ctx,'activities',r))]:[])]};
}

function emptyBlock(ctx,title,action) {
  return `<div class="rec-empty">${ctx.icon('clipboard')}<strong>${esc(title)}</strong>${action || ''}</div>`;
}
function renderList(ctx) {
  const {route,root,data} = ctx;
  const {rows,all,item,search,filters,cols,primary='',subtitle='',metrics='',summary='',rowFilters='',detailsTitle=''}=buildList(ctx);
  const query=route.query;
  const activeFilters=['q','owner','stage','status','kind','project','contracts','fromDate','toDate'].some(key=>query.get(key));
  const sortedKey=query.get('sort'), direction=query.get('direction')==='desc'?-1:1;
  if (cols.some(c=>c.key===sortedKey)) rows.sort((a,b)=>{
    const x=a[sortedKey],y=b[sortedKey];
    if (x==null || x==='') return (y==null || y==='')?0:1;
    if (y==null || y==='') return -1;
    return direction*(numberKnown(x)&&numberKnown(y)?x-y:collator.compare(String(x),String(y)));
  });
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));
  const p=Math.min(pages,Math.max(1,Number.parseInt(query.get('p'),10)||1));
  const visible=rows.slice((p-1)*pageSize,p*pageSize);
  const headings=cols.map(c=>{
    if (!c.key) return `<th scope="col">${esc(c.label)}</th>`;
    const active=sortedKey===c.key;
    const params=paramsWith(query,{sort:c.key,direction:active && direction===1?'desc':'asc',p:1});
    return `<th scope="col" class="${c.extra}" aria-sort="${active?(direction===1?'ascending':'descending'):'none'}"><a class="rec-sort" href="${esc(href(route.page,'',params))}">${esc(c.label)}<span aria-hidden="true">${active?(direction===1?'↑':'↓'):'↕'}</span></a></th>`;
  }).join('');
  const table=`<div class="rec-scroll" tabindex="0" role="region" aria-label="${pageNames[route.page]}"><table class="rec-table"><thead><tr>${headings}</tr></thead><tbody>${visible.map(row=>`<tr>${cols.map(c=>`<td class="${c.extra}">${c.displayCell(row)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const pageLink=(n,label,disabled)=>disabled ? `<button class="rec-pagebtn" disabled>${label}</button>` : `<a class="rec-pagebtn" href="${esc(href(route.page,'',paramsWith(query,{p:n})))}">${label}</a>`;
  const selectedProject=query.get('project') ? data.projects.find(row=>row.id===query.get('project')) : null;
  const projectSubpage=route.page==='milestones' || route.page==='activities';
  const projectReturn=projectSubpage?href('projects','',query.get('from')==='projects'?new URLSearchParams(query.get('back') || ''):{}):'';
  const clearFilters=href(route.page,'',projectSubpage && query.get('from')==='projects'?{from:'projects',back:query.get('back') || ''}:{});
  const searchBox=`<label class="rec-search">${ctx.icon('search')}<input name="q" type="search" autocomplete="off" aria-label="${search}" placeholder="${search}" value="${esc(query.get('q'))}"></label>`;
  const ledger=['payments','ops'].includes(route.page);
  root.innerHTML=`<div class="rec-page">${projectSubpage?`<a class="rec-back" href="${esc(projectReturn)}">${ctx.icon('chevron-left')}返回项目台账</a>`:''}${header(pageNames[route.page],subtitle,primary)}
    ${ledger?ledgerFilters(ctx,{placeholder:route.page==='ops'?'搜索客户 / 运维项':'搜索客户 / 项目',count:route.page==='ops'?rows.length+' 条':data.projects.filter(p=>(!query.get('owner') || people(p.owner).includes(query.get('owner'))) && findText(p,['name','client','owner'],(query.get('q')||'').toLowerCase()) && (!query.get('project') || p.id===query.get('project'))).length+' 个项目',dates:route.page==='ops'?['fromDate','toDate',query.get('fromDate')||'',query.get('toDate')||'']:null}):`<form class="rec-filters" data-record-filters>${searchBox}${filters}<button class="rec-btn">查询</button>
      ${activeFilters?`<a class="rec-link" href="${esc(clearFilters)}">清除筛选</a>`:''}${selectedProject?`<small class="rec-scope">${esc(selectedProject.name)}</small>`:''}</form>`}
    ${metrics?`<div class="rec-metrics">${metrics}</div>`:''}${summary}
    <section class="rec-panel">${detailsTitle?`<div class="project-panel-head"><h2>${detailsTitle}</h2>${rowFilters||''}</div>`:''}
    ${rows.length?table:emptyBlock(ctx,activeFilters?'没有符合筛选条件的记录':(route.page==='activities'?'还没有项目跟进记录':'暂无'+pageNames[route.page]+'记录'),activeFilters?'':route.page==='activities'&&data.projects.length?button(ctx,'activity','记录第一条跟进','plus'):'')}
    <footer class="rec-paging"><span>${rows.length ? ((p-1)*pageSize+1)+'–'+Math.min(p*pageSize,rows.length)+' / ' : ''}${rows.length} ${item}${activeFilters?'（全部 '+all+'）':''}</span>
    <nav aria-label="列表分页">${pageLink(p-1,'上一页',p<=1)}<span>${p} / ${pages}</span>${pageLink(p+1,'下一页',p>=pages)}</nav></footer></section></div>`;
  const form=root.querySelector('[data-record-filters],.ledger-filters');
  function applyFilters(e) {
    e.preventDefault();
    const values=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,String(v).trim()]));
    if(values.fromDate && values.toDate && values.fromDate>values.toDate) {ctx.toast('开始日期不能晚于结束日期');return;}
    ctx.navigate(route.page,'',paramsWith(query,{...values,p:1}));
  }
  form.addEventListener('submit',applyFilters);
  form.querySelectorAll('select,input[type=date]').forEach(control=>control.addEventListener('change',applyFilters));
  if(ledger){bindFilterActions(form);const clear=form.querySelector('[data-clear-ledger]');if(clear)clear.onclick=()=>{form.elements.q.value='';form.requestSubmit();};}
  root.querySelector('.project-panel-head select[name=status]')?.addEventListener('change',e=>ctx.navigate(route.page,'',paramsWith(query,{status:e.target.value,p:1})));
  bindActions(ctx);
}

function fieldControl(label,value,action) {
  return '<button type="button" class="project-field-control" data-project-field="'+esc(action)+'" aria-label="'+esc(label)+'" title="'+esc(label)+'"><span>'+display(value)+'</span></button>';
}
function facts(items) {
  return `<dl class="rec-facts">${items.map(([label,val,action])=>`<div><dt>${esc(label)}</dt><dd>${action?fieldControl(action==='workhour'?'填报实际投入':'编辑'+label,val,action):display(val)}</dd></div>`).join('')}</dl>`;
}
function compactTable(ctx,columns,rows) {
  if (!rows.length) return emptyBlock(ctx,'暂无相关记录');
  return `<div class="rec-scroll" tabindex="0" role="region" aria-label="关联明细"><table class="rec-table"><thead><tr>${columns.map(c=>`<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function scheduleText(p) {
  const finalized=Boolean(p.closed) || ['已结项','运维中'].includes(p.stage);
  if (finalized && !p.actualEnd) return '实际完成日期待补录';
  if (!p.planEnd) return '计划完成日期待补';
  const day=p.actualEnd || chinaDay.format(new Date());
  const days=Math.round((Date.parse(p.planEnd)-Date.parse(day))/86400000);
  if (!Number.isFinite(days)) return '日期待核实';
  if (p.actualEnd) return days>0?'提前 '+days+' 天完成':days<0?'延期 '+(-days)+' 天完成':'按期完成';
  return days>0?'剩余 '+days+' 天':days<0?'已延期 '+(-days)+' 天':'今天计划完成';
}
function projectAttention(p,sets) {
  const date=chinaDay.format(new Date());
  return [
    ['项目整体延期',p.planEnd && p.planEnd<date && !p.actualEnd && !p.closed && !['已结项','运维中'].includes(p.stage)?1:0],
    ['逾期阶段',sets.milestones.filter(m=>m.dueOn && m.dueOn<date && ['未开始','进行中','延期'].includes(m.status)).length],
    ['实际投入超过预计',numberKnown(p.actualDays) && numberKnown(p.estimatedDays) && p.actualDays>p.estimatedDays?1:0],
    ['开放风险',sets.risks.filter(r=>r.status==='开放').length],['客户确认材料待补',sets.customerIssues.filter(r=>!r.materialComplete).length],
    ['到期未回款',sets.payments.filter(r=>r.overdue>0).length],['合同未补签',p.contractStatus==='未补签'?1:0],
    ['需跟进续签的服务',sets.ops.filter(o=>['已到期','30天内到期'].includes(dueStatus(o.expiresOn,date))).length]
  ].filter(([,count])=>count>0);
}
const projectSections={workload:'工作量清单',delivery:'交付与工时',business:'回款与运维',customer:'沟通与责任',analysis:'规则与风险'};
const legacyTabs={overview:'delivery',milestones:'delivery',payments:'business',ops:'business',activities:'customer'};
function renewalSummary(rows) {
  const dated=rows.filter(o=>o.expiresOn).sort((a,b)=>a.expiresOn.localeCompare(b.expiresOn));
  const soon=dated.filter(o=>['已到期','30天内到期'].includes(dueStatus(o.expiresOn)));
  if(!dated.length)return rows.length?'服务到期日待补':'尚未登记服务期限';
  const missing=rows.length-dated.length;
  const summary=soon.length?'续签提醒 '+soon.length+' 项 · '+soon[0].expiresOn+' 服务到期':'服务到期 '+dated[0].expiresOn;
  return summary+(missing?' · '+missing+' 项日期待补':'');
}
function renewalPanel(ctx,rows) {
  const items=[...rows].sort((a,b)=>(a.expiresOn||'9999').localeCompare(b.expiresOn||'9999'));
  const content=items.length?compactTable(ctx,['服务','服务到期','开始提醒','状态','操作'],items.map(o=>{
    const date=Date.parse(o.expiresOn+'T00:00:00Z');
    const reminder=Number.isFinite(date)?new Date(date-30*86400000).toISOString().slice(0,10):'待补充';
    const status=dueStatus(o.expiresOn);
    return [display(o.name),display(o.expiresOn),reminder,badge(status==='已到期'?'已到期 · 核对续签':status==='30天内到期'?'跟进续签':o.expiresOn?'尚未到提醒时间':'到期日待补'),editRow('edit-ops',o.id,'维护日期')];
  })):'<div class="renewal-empty"><span>尚未登记服务到期日，补充后显示续签提醒。</span><button type="button" class="rec-btn rec-small" data-rec-action="add-ops">登记服务期限</button></div>';
  return '<section class="project-renewals"><header><h3>合同续签提醒</h3><small>按运维 / 服务到期日 · 提前 30 天</small></header>'+content+'</section>';
}
function projectPanel(ctx,p,tab,sets) {
  const head=(label,actions='',tag='')=>'<header class="project-panel-head"><h3>'+label+'</h3>'+tag+(actions?'<div class="project-panel-actions">'+actions+'</div>':'')+'</header>';
  const link=(url,label)=>'<a class="rec-link" href="'+esc(url)+'">'+esc(label)+'</a>';
  const action=(kind,label)=>'<button type="button" class="rec-btn rec-small" data-rec-action="'+kind+'">'+label+'</button>';
  const edit=(kind,id,label)=>'<button type="button" class="rec-btn rec-small" data-project-editor="'+kind+'" data-record="'+esc(id || '')+'">'+label+'</button>';
  if(tab==='workload') return '<div class="project-planning rec-detail-pad" data-planning="workload">正在读取工作量清单…</div>';
  if(tab==='delivery') {
    const people=new Map([...(ctx.data.directory||[]),...ctx.data.members].map(row=>[row.id,row.name]));
    const names=ids=>(ids||[]).map(id=>people.get(id)||id).join('、');
    const ratio=p.estimatedDays>0 && numberKnown(p.actualDays)?p.actualDays/p.estimatedDays:null;
    const known=sets.milestones.length && sets.milestones.every(s=>['未开始','进行中','延期','已完成'].includes(s.status));
    const progress=known?sets.milestones.filter(s=>s.status==='已完成').length/sets.milestones.length:null;
    const state=!numberKnown(p.estimatedDays)?'未评估':!numberKnown(p.actualDays)?'待填报':p.actualDays>p.estimatedDays?'超出评估':p.stage!=='已结项' && ratio!=null && (ratio>=.85 || progress!=null && ratio>progress+.15)?'预警':'正常';
    return '<header class="project-panel-head effort-heading"><h3>投入与评估</h3><button type="button" class="project-estimate-badge" data-project-field="estimate" aria-label="调整预计人天，当前'+esc(state)+'">'+badge(state)+'</button>'+workhourButton(ctx,'data-rec-action="workhour"','填报工时',false)+'</header>'+
      facts([['累计实际投入',numberKnown(p.actualDays)?p.actualDays+' 人天':p.workhoursNeedReview?'待核实':'待填报','workhour'],['预计投入',numberKnown(p.estimatedDays)?p.estimatedDays+' 人天':'待评估','estimate'],
        ['关联开发',names(p.developerIds)||'未关联','developers'],['关联销售',names(p.salesIds)||'未关联','sales']])+
      '<details class="project-hour-basis"><summary>累计投入明细与来源</summary><p>历史导入 '+(p.workhoursNeedReview?'待核实':numberKnown(p.historicalDays)?esc(p.historicalDays)+' 人天':'暂无历史基准')+' · 系统填报 '+esc(p.loggedHours || 0)+' 小时；每 8 小时计 1 人天。</p><p>历史基准取自原表的「新系统实际人天」，为空时按已导入的工时明细汇总。</p></details>'+
      '<div class="project-planning" data-planning="plan">正在读取阶段计划…</div><div data-project-insights></div>';
  }
  if(tab==='business') {
    const incomplete=sets.payments.some(r=>!r.separateReceiptId && (r.received==null || r.due==null || r.sourceChanged));
    const owed=numberKnown(p.overdue) && p.overdue>0?money(p.overdue)+(p.paymentNeedsReview?' · 另有待核实':''):p.paymentNeedsReview?'待核实':money(p.overdue);
    return facts([['合同金额',money(p.contract),'business'],['产品金额',money(p.productAmount),'business'],['开发服务包',money(p.serviceAmount),'business']])+
      head('分期回款记录',action('payment','添加回款记录'))+
      compactTable(ctx,['期次','应收金额','已回金额','分期余额','逾期差额','回款状态','应收日期','实收日期','操作'],sets.payments.map(r=>[display(r.stage),money(r.due),money(r.received),money(r.balance),money(r.overdue),badge(r.sourceChanged?'导入变更待核对':paymentStatus(r)),paymentDueDate(r),display(r.receivedDate),editRow('edit-payment',r.id,'编辑')+deleteControl(ctx,'payments',r)]))+
      head('回款进度','',incomplete?'<small>回款金额待核实</small>':'')+facts([['累计已回',money(p.collected)],['合同余额',p.contractBalance==null?'待核实':money(p.contractBalance)],['已到期未回款',owed],['回款资料',incomplete?'分期回款金额待核实':p.collectionBasis]])+
      head('运维状态')+compactTable(ctx,['运维事项','负责人','到期日期','续签提醒','年运维费','年服务器费'],sets.ops.map(o=>[link(routeToRecord(ctx,'ops',o.id),o.name||o.client),display(o.owner),display(o.expiresOn),badge(dueStatus(o.expiresOn)),money(o.fee),money(o.serverFee)]));
  }
  if(tab==='customer') {
    const own=ctx.session.user.role==='owner';
    return head('客户问题与责任确认',own && !sets.customerIssues.length?edit('customerIssues','','+ 登记客户问题'):'')+
      (sets.customerIssues.length?sets.customerIssues.map(r=>'<div class="project-issue">'+facts([['问题类型',r.type],['说明',r.description],['确认日期',r.confirmedOn],['确认材料',r.materialComplete?'已齐全':'待补材料']])+
        (own?'<div class="rec-actions"><a class="rec-btn rec-small" href="'+esc(href('customerIssues',r.id,{project:p.id}))+'">编辑 / 补文件</a>'+deleteControl(ctx,'customerIssues',r)+'</div>':'')+'</div>').join(''):'<p class="rec-empty">暂无客户问题登记</p>')+
      head('客户沟通记录',edit('comms','','+ 添加'))+'<div data-project-comms></div>'+
      head('项目跟进',action('activity','记录跟进'))+compactTable(ctx,['类型','登记时间','跟进内容','操作'],sets.activities.map(r=>[badge(r.kind),display(localDate(r.createdAt)),display(r.body),deleteControl(ctx,'activities',r)]));
  }
  const pending=projectAttention(p,sets);
  return head('规则分析','','<small>基于已录数据和固定规则</small>')+healthDetails(ctx,p)+head('待处理事项')+
    (pending.length?'<ul>'+pending.map(([title,count])=>'<li>'+esc(title)+' · '+count+' 项</li>').join('')+'</ul>':'<p class="rec-muted">暂无已识别的待处理事项</p>')+
    '<div data-project-insights></div>'+head('风险登记',edit('risks','','+ 添加'))+compactTable(ctx,['风险说明','等级','责任人','状态','操作'],sets.risks.map(r=>[link(href('risks',r.id,{project:p.id}),r.description),badge(r.level),display(r.owner),badge(r.status),edit('risks',r.id,'编辑')]));
}
function renderProject(ctx,p) {
  const sets={};
  for (const key of ['payments','milestones','ops','activities','comms','risks','customerIssues']) sets[key]=(ctx.data[key]||[]).filter(r=>r.projectId===p.id);
  sets.activities.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const requested=ctx.route.query.get('tab'),tab=Object.hasOwn(projectSections,requested)?requested:Object.hasOwn(legacyTabs,requested)?legacyTabs[requested]:'delivery';
  const dayCount=(v,unknown)=>numberKnown(v)?currency.format(v)+' 人天':unknown;
  const knownStages=sets.milestones.filter(m=>['未开始','进行中','已完成','延期'].includes(m.status));
  const unresolvedStages=sets.milestones.length-knownStages.length;
  const metrics=metric('交付日期',p.actualEnd || p.planEnd || '待补录',scheduleText(p))+
    metric('未回款金额',p.contractBalance==null?'待核实':money(p.contractBalance),'合同 '+money(p.contract)+' · 已回 '+money(p.collected))+
    '<div class="rec-metric"><span>人天投入</span><strong>'+fieldControl('填报累计实际投入',dayCount(p.actualDays,p.workhoursNeedReview?'待核实':'待填报'),'workhour')+'</strong><small>预计 '+fieldControl('调整项目预计人天',dayCount(p.estimatedDays,'待评估'),'estimate')+'</small></div>'+
    metric('里程碑完成',knownStages.length?knownStages.filter(m=>m.status==='已完成').length+' / '+knownStages.length:(unresolvedStages?'状态待核实':'待补资料'),
      unresolvedStages?unresolvedStages+' 项状态待核实':'')+
    metric('待处理事项',projectAttention(p,sets).reduce((n,r)=>n+r[1],0)+' 项');
  const origin=ctx.route.query.get('from');
  const listBack=href('projects','',paramsWith(ctx.route.query,{tab:null,from:null,fromId:null,back:null}));
  ctx.root.innerHTML='<div class="project-reader-content"><div class="project-reader-back"><a class="rec-back return-project-index" href="'+esc(listBack)+'">返回项目列表</a>'+
    (origin && origin!=='projects'?backLink(ctx):'')+'</div><header class="rec-head project-record-head"><div class="project-record-title"><h2>'+esc(p.name)+'</h2><p>'+display(p.client)+' · '+display(p.owner)+' 负责</p><div class="project-record-badges">'+badge(projectHealth(p,ctx.data).level)+' '+badge(p.stage)+'</div></div>'+
    '<div class="rec-actions">'+button(ctx,'edit','编辑项目','edit',true)+(ctx.session.user?.role==='owner'?'<button type="button" class="rec-btn rec-danger" data-management="close">关闭留档</button>':'')+'</div></header>'+
    '<div class="rec-metrics">'+metrics+'</div>'+renewalPanel(ctx,sets.ops)+
    '<dl class="project-inline-fields">'+[['开始',p.startDate,'dates'],['计划完成',p.planEnd,'dates'],['实际完成',p.actualEnd,'actualEnd'],['优先级',p.priority,'priority']].map(([label,val,action])=>'<div><dt>'+label+'</dt><dd>'+fieldControl('编辑'+label,val||'未填写',action)+'</dd></div>').join('')+'</dl>'+(p.note?'<p class="rec-prose project-record-note">'+esc(p.note)+'</p>':'')+
    '<nav class="project-section-tabs" aria-label="项目详情分组">'+Object.entries(projectSections).map(([key,label])=>'<a href="'+esc(href('projects',p.id,paramsWith(ctx.route.query,{tab:key})))+'"'+(key===tab?' aria-current="page"':'')+'>'+label+'</a>').join('')+
    '</nav><section class="project-section-body" aria-label="'+projectSections[tab]+'">'+projectPanel(ctx,p,tab,sets)+'</section></div>';
  bindActions(ctx,p);
  for(const button of ctx.root.querySelectorAll('[data-project-field=dates]'))button.onclick=()=>openForm(ctx,{title:'修改项目排期',
    fields:field('开始日期',textInput('startDate',p.startDate,0,false,'date'))+field('计划完成日期',textInput('planEnd',p.planEnd,0,false,'date')),
    submit:values=>submitJson(ctx,'api/workspace/projects/'+encodeURIComponent(p.id),'PATCH',{version:ctx.data.version,revision:p.revision,...changedFields(values,p)})});
  for(const logHours of ctx.root.querySelectorAll('[data-project-field=workhour]'))
    logHours.onclick=()=>openWorkhourForm(ctx,{projectId:p.id,trigger:logHours});
  let readingEstimate=false;
  async function editEstimate(trigger) {
    if(readingEstimate || document.querySelector('dialog[open]'))return;
    readingEstimate=true;trigger.setAttribute('aria-busy','true');
    const path='api/workspace/projects/'+encodeURIComponent(p.id)+'/workload';
    try{
      const response=await workspaceFetch(ctx.session,path,{cache:'no-store'});
      const model=await response.json();
      if(!response.ok)throw new Error(model.error || '无法读取项目评估');
      if(!trigger.isConnected || document.querySelector('dialog[open]'))return;
      const current=model.project.estimatedDays;
      const history=model.history.filter(h=>h.kind==='reconcile'||h.kind==='estimate');
      const historyView=history.length?'<details class="rec-field-wide"><summary>评估调整记录（'+history.length+'）</summary>'+history.map(h=>'<p>'+esc(h.from??'未评估')+' → '+esc(h.to)+' 人天 · '+esc(h.by)+' · '+esc(h.at?.slice(0,10))+'</p><p>'+esc(h.reason)+'</p>').join('')+'</details>':'';
      openForm(ctx,{title:current==null?'设置预计投入':'调整预计投入',
        fields:'<p class="rec-form-context rec-field-wide">'+esc(p.name)+' · 当前预计 '+(current==null?'待评估':esc(current)+' 人天')+'</p>'+
          field('预计投入（人天）','<input type="number" name="estimatedDays" min="0" step=".0001" value="'+esc(current??'')+'" required>',true)+
          field('评估依据 / 调整原因','<textarea name="reason" rows="3" maxlength="2000" required></textarea>',true,true)+historyView,
        submit:values=>{const days=Number(values.estimatedDays);if(days===current)throw new Error('预计人天与当前值相同');
          return submitJson(ctx,path+'/reconcile','POST',{version:ctx.data.version,revision:model.revision,projectRevision:model.project.revision,estimatedDays:days,reason:values.reason});}});
    }catch(error){if(trigger.isConnected)ctx.toast(error.message);}
    finally{readingEstimate=false;trigger.removeAttribute('aria-busy');}
  }
  for(const estimate of ctx.root.querySelectorAll('[data-project-field=estimate]'))estimate.onclick=()=>editEstimate(estimate);
  const comms=ctx.root.querySelector('[data-project-comms]');
  if(comms) {
    const context={project:p.id,from:'projects',fromId:p.id,back:ctx.route.query.toString()};
    comms.innerHTML=sets.comms.length?sets.comms.slice(0,8).map(row=>communicationCard(row,p,context)).join(''):'<p class="rec-empty">暂无沟通记录</p>';
    bindCommunicationCards(ctx,comms,sets.comms,new Map([[p.id,p]]));
    for(const button of comms.querySelectorAll('[data-convert]'))button.onclick=()=>{
      const source=sets.comms.find(row=>row.id===button.dataset.convert);
      if(source?.canConvert)openProjectCustomerEditor(ctx,'risks',null,p.id,source);
    };
  }
  for(const button of ctx.root.querySelectorAll('[data-project-editor]'))button.onclick=()=>{
    const kind=button.dataset.projectEditor,id=button.dataset.record;
    openProjectCustomerEditor(ctx,kind,id?sets[kind].find(row=>row.id===id):null,p.id);
  };
  const plan=ctx.root.querySelector('[data-planning]');
  if(plan) mountPlanning(ctx,p,plan.dataset.planning,plan);
  const insights=ctx.root.querySelector('[data-project-insights]');
  if(insights)renderProjectInsights(ctx,p,tab,sets,insights);
  const health=ctx.root.querySelector('.health-detail');
  if(health)health.open=true;
  projectActions(ctx,p);
}
function renderProjectWorkspace(ctx,projects) {
  const {query,id}=ctx.route;
  const term=(query.get('q')||'').trim().toLocaleLowerCase(),owner=query.get('owner')||'',stage=query.get('stage')||'';
  const filters=JSON.stringify([term,owner,stage]);
  const previousList=ctx.root.querySelector('.project-index-list');
  const sameList=previousList?.dataset.filters===filters;
  const listTop=sameList?previousList.scrollTop:0;
  const previousSelection=previousList?.querySelector('[aria-current]')?.dataset.projectId;
  const focusedId=sameList && previousList.contains(document.activeElement)?document.activeElement.dataset.projectId:null;
  const filtered=projects.filter(p=>(!owner||people(p.owner).includes(owner))&&findText(p,['name','client','owner'],term));
  const rows=filtered.filter(p=>!stage || (p.stage||'待补阶段')===stage);
  const selected=id?ctx.data.projects.find(p=>p.id===id):rows[0];
  const shown=selected && !rows.includes(selected)?[selected,...rows]:rows;
  const renewals=new Map();
  for(const o of ctx.data.ops) {if(!renewals.has(o.projectId))renewals.set(o.projectId,[]);renewals.get(o.projectId).push(o);}
  const listQuery=paramsWith(query,{tab:null,from:null,fromId:null,back:null});
  const stageChoices=['',...new Set([...projectStages,...projects.map(p=>p.stage||'待补阶段')])];
  const links=['milestones','activities'].map(page=>'<a class="rec-link" href="'+esc(href(page,'',{from:'projects',back:new URLSearchParams(listQuery).toString()}))+'">'+pageNames[page]+'</a>').join('');
  const selectedHref=p=>href('projects',p.id,listQuery);
  ctx.root.innerHTML='<div class="rec-page project-workbench">'+header('项目台账',projects.length+' 个项目参与统计 · '+(ctx.data.archived||[]).length+' 个已关闭留档',
    button(ctx,'template','下载计划模板','file')+button(ctx,'create','新建项目','plus',true))+
    ledgerFilters(ctx,{placeholder:'搜索项目 / 客户',count:rows.length+' 个项目',managerButtons:true})+
    '<nav class="project-stage-tabs" aria-label="项目阶段筛选">'+stageChoices.map(s=>'<a href="'+esc(href('projects','',paramsWith(new URLSearchParams(listQuery),{stage:s})))+'"'+(s===stage?' aria-current="true"':'')+'>'+esc(s||'全部')+' <small>'+(s?filtered.filter(p=>(p.stage||'待补阶段')===s).length:filtered.length)+'</small></a>').join('')+'</nav>'+
    '<div class="project-layout'+(id?' has-detail':'')+'"><aside class="project-index" aria-label="项目列表"><header><strong>项目</strong><span>'+rows.length+'</span></header><div class="project-index-list">'+
    (shown.length?shown.map(p=>{
      const renewal=renewalSummary(renewals.get(p.id)||[]),health=projectHealth(p,ctx.data);
      return '<a class="project-index-item" data-project-id="'+esc(p.id)+'" href="'+esc(selectedHref(p))+'"'+(p===selected?' aria-current="true"':'')+'><strong>'+esc(p.name)+'</strong><span>'+display(p.client)+' · '+display(p.owner)+'</span><span>'+badge(p.stage)+' '+badge(health.level)+'</span><span>实际 '+(p.actualDays==null?'待填报':p.actualDays+' 人天')+' · 预计 '+(p.estimatedDays==null?'待评估':p.estimatedDays+' 人天')+'</span>'+(renewal?'<b>'+esc(renewal)+'</b>':'')+'</a>';
    }).join(''):'<p class="rec-empty">当前筛选下暂无项目</p>')+'</div><footer>'+links+'</footer></aside><article class="project-reader" aria-label="项目详情"></article></div></div>';
  const form=ctx.root.querySelector('.ledger-filters');
  bindLedgerFilters(form,values=>ctx.navigate('projects','',paramsWith(new URLSearchParams(listQuery),values)));
  ctx.root.querySelector('[data-rec-action=create]').onclick=()=>openProjectForm(ctx);
  ctx.root.querySelector('[data-rec-action=template]').onclick=()=>downloadPlanTemplate().catch(e=>ctx.toast(e.message));
  const reader=ctx.root.querySelector('.project-reader');
  if(selected) renderProject({...ctx,root:reader,route:{...ctx.route,id:selected.id}},selected);
  else reader.innerHTML='<p class="rec-empty">'+(id?'项目记录不存在或不在可见范围内':'选择一个项目查看投入、交付进度和待处理事项')+'</p>';
  const list=ctx.root.querySelector('.project-index-list');
  list.dataset.filters=filters;
  list.scrollTop=listTop;
  const selectedItem=list.querySelector('[aria-current]');
  if (selectedItem && list.clientHeight && (!sameList || previousSelection!==selected.id)) {
    const viewport=list.getBoundingClientRect(),item=selectedItem.getBoundingClientRect();
    if (item.top<viewport.top) list.scrollTop+=item.top-viewport.top;
    else if (item.bottom>viewport.bottom) list.scrollTop+=item.bottom-viewport.bottom;
  }
  if (focusedId) [...list.querySelectorAll('.project-index-item')].find(item=>item.dataset.projectId===focusedId)?.focus({preventScroll:true});
}
function renderOps(ctx,o) {
  const project=ctx.data.projects.find(p=>p.id===o.projectId);
  ctx.root.innerHTML=`<div class="rec-page">${backLink(ctx)}${header(o.name||o.client||'运维详情',o.client,button(ctx,'edit-ops','编辑 / 续签','edit',true))}
    <div class="rec-metrics">${metric('运维费',money(o.fee))}${metric('服务器费',money(o.serverFee))}${metric('服务到期',o.expiresOn||'—')}</div>
    <section class="rec-panel rec-detail-pad"><h2>服务资料</h2>${facts([['客户',o.client],['运维负责人',o.owner],['期限状态',dueStatus(o.expiresOn)]])}
    <h3 class="rec-subhead">关联项目</h3>${projectAnchor(ctx,project,'ops')}<h3 class="rec-subhead">服务范围</h3><p class="rec-prose">${display(o.scope)}</p><h3 class="rec-subhead">备注</h3><p class="rec-prose">${display(o.note)}</p></section></div>`;
  bindActions(ctx);
}
function bindActions(ctx,project = null) {
  bindDeletion(ctx);
  for (const btn of ctx.root.querySelectorAll('[data-rec-action]')) {
    btn.addEventListener('click',()=>{
      const name=btn.dataset.recAction;
      if (name==='workhour') openWorkhourForm(ctx,{projectId:project.id,trigger:btn});
      else if (name==='activity') openActivityForm(ctx,project?.id || '');
      else if(name==='add-ops') openServiceForm(ctx,null,ctx.route.query.get('project') || project?.id || '');
      else if(name==='edit-ops'){
        const row=ctx.data.ops.find(r=>r.id===(btn.dataset.recId || ctx.route.id));
        if(row)openServiceForm(ctx,row,row.projectId);
      }
      else if (name==='payment' || name==='edit-payment') {
        const row=ctx.data.payments.find(r=>r.id===btn.dataset.recId);
        openPaymentForm(ctx,row,project?.id || ctx.route.query.get('project') || '');
      }
      else openProjectForm(ctx,name==='edit'?project:null);
    });
  }
}
export function renderRecords(ctx) {
  const {page,id}=ctx.route;
  if(page==='projects') {
    const origin=ctx.route.query.get('dashboard');
    const projects=origin?selectDashboard(ctx.data,new URLSearchParams(origin)).data.projects:ctx.data.projects;
    renderProjectWorkspace(ctx,projects);
    if(origin)ctx.root.querySelector('.rec-page').insertAdjacentHTML('afterbegin','<a class="rec-back" href="'+esc(href('overview','',new URLSearchParams(origin)))+'">返回筛选后的交付总览</a>');
    return;
  }
  if (!id && ctx.route.query.has('dashboard')) {
    const original=new URLSearchParams(ctx.route.query.get('dashboard'));
    const scoped=selectDashboard(ctx.data,original);
    renderList({...ctx,data:scoped.data});
    ctx.root.querySelector('.rec-page')?.insertAdjacentHTML('afterbegin','<a class="rec-link" href="'+esc(href('overview','',original))+'">返回筛选后的交付总览</a>');
    return;
  }
  if (!id) return renderList(ctx);
  const row=ctx.data[page]?.find(r=>r.id===id);
  if (row && page==='ops') return renderOps(ctx,row);
  ctx.root.innerHTML=`<div class="rec-page">${backLink(ctx)}${emptyBlock(ctx,'当前记录不存在或已更新')}</div>`;
}

function field(label,input,required=false,wide=false) {
  return `<label class="rec-field${wide?' rec-field-wide':''}"><span>${label}${required?'<b aria-hidden="true"> *</b>':''}</span>${input}</label>`;
}
function textInput(name,value,max,required=false,type='text') {
  return `<input name="${name}" type="${type}" value="${esc(value)}"${max?' maxlength="'+max+'"':''}${required?' required':''}>`;
}
async function submitJson(ctx,path,method,payload) {
  const recordCheck=async()=>{
    if (payload.requestId) {
      const receipt=await workspaceFetch(ctx.session,'api/workspace/saves/'+encodeURIComponent(payload.requestId));
      const body=await receipt.json();
      if (!receipt.ok) throw new Error(body.error || '核对读取失败');
      if (body.status==='saved') return '已保存。记录编号 '+body.record.id+
        '，当前记录 '+(body.record.name || body.record.title || body.record.stage || body.record.body || body.record.id);
      return body.status==='missing'?'当前尚未查到这笔请求，可用同一草稿重试。':'该记录已移出当前可见范围，请核对归属。';
    }
    const match=/api\/workspace\/(projects|ops|milestones|payments|comms|risks|customerIssues)\/([^/]+)$/.exec(path);
    if (match) {
      const response=await workspaceFetch(ctx.session,'api/workspace');
      if (!response.ok) throw new Error('无法读取当前台账');
      const row=(await response.json())[match[1]].find(r=>r.id===decodeURIComponent(match[2]));
      if (!row) return '当前台账中未找到该记录，请核对项目状态。';
      const changes=Object.keys(payload).filter(k=>!['version','revision','confirmSource'].includes(k));
      const requested={...Object.fromEntries(changes.filter(key=>key!=='details').map(key=>[key,payload[key]])),...payload.details};
      const matches=Object.entries(requested).every(([key,value])=>String(row[key]??'')===String(value??''));
      return (matches?'当前保存值与草稿相符。':'当前保存值与草稿有差异。')+'修订号 '+row.revision+'。'+
        Object.keys(requested).map(k=>k+' = '+String(row[k]??'空')).join('，');
    }
    return '请重新读取记录并对照已下载的草稿。';
  };
  let response;
  try {
    response=await workspaceFetch(ctx.session,path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  } catch (error) {
    if (error instanceof TypeError) throw Object.assign(new Error('连接中断。请恢复连接后核对保存结果。'),{recordCheck});
    throw error;
  }
  let result;
  try { result=await response.json(); } catch { throw Object.assign(new Error('服务返回了无法读取的结果，请核对已保存记录。'),{recordCheck}); }
  if (!response.ok) throw Object.assign(new Error(result.error || '保存失败，请核对资料后重试。'),{recordCheck});
  return result;
}
export function openForm(ctx,{title,fields,submitText='保存',submit,after,grouped=false}) {
  if (document.querySelector('dialog.rec-dialog[open]')) return;
  const d=document.createElement('dialog');
  d.className='rec-dialog'+(grouped?' rec-grouped-dialog':'');
  d.setAttribute('aria-labelledby','rec-dialog-title');
  d.innerHTML=`<form class="rec-workform"><header><h2 id="rec-dialog-title">${title}</h2><button type="button" class="rec-close" aria-label="关闭表单" data-cancel>${ctx.icon('x')}</button></header><div class="rec-form-scroll"><div class="rec-fields">${fields}</div><p class="rec-form-error" role="alert" hidden></p></div><footer><button type="button" class="rec-btn" data-cancel>取消</button><button type="submit" class="rec-btn rec-primary">${submitText}</button></footer></form>`;
  document.body.append(d);
  const form=d.querySelector('form'), error=form.querySelector('[role=alert]'), save=form.querySelector('[type=submit]');
  bindPeoplePickers(form);
  const pickerNames=[...form.querySelectorAll('.people-picker[data-name]')].map(picker=>picker.dataset.name);
  const serialize=()=>{
    const data=new FormData(form);
    const values=Object.fromEntries([...data].map(([k,v])=>[k,String(v).trim()]));
    for(const name of pickerNames) values[name]=data.getAll(name);
    return values;
  };
  const initial=JSON.stringify(serialize());
  const routeBefore=location.hash;
  let sending=false, requestId=crypto.randomUUID(), lastPayload='';
  const close=()=>{if (!sending && (JSON.stringify(serialize())===initial || window.confirm('放弃尚未保存的修改？'))) d.close();};
  d.querySelectorAll('[data-cancel]').forEach(b=>b.addEventListener('click',close));
  d.addEventListener('cancel',e=>{e.preventDefault();close();});
  const beforeUnload=e=>{if (JSON.stringify(serialize())!==initial) {e.preventDefault();e.returnValue='';}};
  window.addEventListener('beforeunload',beforeUnload);
  d.addEventListener('close',()=>{window.removeEventListener('beforeunload',beforeUnload);d.remove();},{once:true});
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    if (sending) return;
    const values=serialize(), content=JSON.stringify(values);
    if (lastPayload && lastPayload!==content) requestId=crypto.randomUUID();
    lastPayload=content;
    error.hidden=true; save.disabled=true; sending=true; save.textContent='正在保存…';
    const fields=form.querySelector('.rec-fields');
    fields.inert=true;
    let result;
    try { result=await submit(values,requestId); }
    catch (err) {
      error.hidden=false;error.textContent=err.message+' ';
      const download=document.createElement('button');
      download.type='button';download.className='rec-btn';download.textContent='下载当前草稿';
      download.onclick=()=>{
        const url=URL.createObjectURL(new Blob([JSON.stringify({title,values,requestId},null,2)],{type:'application/json'}));
        const link=document.createElement('a');link.href=url;link.download=title+'-草稿.json';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      };
      const check=document.createElement('button');check.type='button';check.className='rec-btn';check.textContent='核对已保存记录';
      check.onclick=async()=>{
        if (!err.recordCheck) {window.open(location.href,'_blank','noopener');return;}
        check.disabled=true;
        let status=error.querySelector('[data-save-status]');
        if (!status) {status=document.createElement('span');status.dataset.saveStatus='';error.append(status);}
        try {status.textContent=' '+await err.recordCheck();} catch(failure) {status.textContent=' '+failure.message;}
        finally {check.disabled=false;}
      };
      error.append(download,' ',check);
      fields.inert=false;sending=false;save.disabled=false;save.textContent=submitText;
      error.scrollIntoView({block:'nearest'});
      return;
    }
    save.textContent='正在核对…';
    try { await ctx.reload({draw:false}); }
    catch { d.close();ctx.toast('记录已保存，重新加载页面即可查看。');return; }
    ctx.toast('已保存');
    if (location.hash===routeBefore) after?.(result);
    if (location.hash===routeBefore) ctx.render?.();
    d.close();
  });
  form.addEventListener('invalid',event=>{
    const section=event.target.closest('.rec-form-section');
    if(section) section.open=true;
  },true);
  d.showModal();
  const plan=form.elements.planEnd,start=form.elements.startDate;
  if (plan && start) {
    function dateLimits() {plan.min=start.value;start.max=plan.value;}
    start.addEventListener('input',dateLimits);plan.addEventListener('input',dateLimits);
    if(!grouped) dateLimits();
  }
  return form;
}
export function openProjectForm(ctx,project=null) {
  const p=project||{},isNew=!project;
  const pm=ctx.session?.user?.role==='pm';
  const owner=pm && isNew ? ctx.session.user.name : p.owner;
  const existingOwners=people(owner);
  const activeOwners=ctx.data.assignableOwners ?? ctx.data.members.map(m=>m.name);
  const owners=[...new Set([...existingOwners,...activeOwners].filter(Boolean))];
  const stages=[...new Set([...projectStages,...ctx.data.projects.map(r=>r.stage).filter(Boolean)])];
  const assignment=pm?field('负责人','<input name="owner" value="'+esc(owner)+'" readonly>'):
    peoplePicker(esc,{name:'projectOwners',label:'负责人',selected:existingOwners,people:owners.map(name=>
      ({id:name,name,role:activeOwners.includes(name)?'':'原关联'}))});
  const basic=field('项目名称',textInput('name',p.name,200,isNew||!!p.name),isNew||!!p.name,true)
    +field('客户名称',textInput('client',p.client,200,isNew||!!p.client),isNew||!!p.client)
    +field('当前项目阶段',`<select name="stage">${!isNew&&!p.stage?option('','','未填写'):''}${stages.map(s=>option(s,p.stage||(isNew?'立项':''))).join('')}</select>`)
    +field('项目说明',`<textarea name="note" rows="3" maxlength="4000">${esc(p.note)}</textarea>`,false,true);
  const schedule=field('开始日期',textInput('startDate',p.startDate,0,isNew,'date'),isNew)
    +field('计划完成',textInput('planEnd',p.planEnd,0,isNew,'date'),isNew)
    +(isNew?field('初始预计人天','<input name="estimatedDays" type="number" min="0" step="0.01" placeholder="待评估可留空">'):'');
  const section=(label,content)=>'<details class="rec-form-section" open><summary>'+label+'</summary><div class="rec-form-section-fields">'+content+'</div></details>';
  const extra=isNew?null:projectDetailFields(ctx,p);
  const fields=isNew?basic+assignment+schedule:section('基本信息',basic+extra.priority)+
    section('项目排期',schedule+extra.actualEnd)+section('项目成员',assignment+extra.developers+extra.sales)+section('经营资料',extra.business);
  openForm(ctx,{title:isNew?'新建项目':'编辑项目',fields,grouped:!isNew,submitText:isNew?'创建项目':'保存修改',
    submit:(values,requestId)=>{
      const {projectOwners,actualEnd,priority,contractStatus,contract,productAmount,serviceAmount,developerIds,salesIds,...payload}=values;
      if (!pm) {
        const selected=projectOwners;
        if (!selected.length && (isNew || owner)) throw new Error('请选择项目负责人');
        payload.owner=selected.length===existingOwners.length && selected.every(n=>existingOwners.includes(n))?(owner || ''):selected.join('、');
      }
      if(isNew) return submitJson(ctx,'api/workspace/projects','POST',{version:ctx.data.version,requestId,...payload,estimatedDays:values.estimatedDays===''?null:Number(values.estimatedDays)});
      const changes=changedFields(payload,p,false);
      const details=projectDetailsChanges({actualEnd,priority,contractStatus,contract,productAmount,serviceAmount,developerIds,salesIds},p);
      if(Object.keys(details).length) changes.details=details;
      if(!Object.keys(changes).length) throw new Error('尚未修改字段。');
      return submitJson(ctx,'api/workspace/projects/'+encodeURIComponent(p.id),'PATCH',{version:ctx.data.version,revision:p.revision,...changes});
    },
    after:result=>{if(isNew && result.project?.id) ctx.navigate('projects',result.project.id);}});
}
function changedFields(values,original,required=true) {
  const changes=Object.fromEntries(Object.entries(values).filter(([k,v])=>v!==String(original[k] ?? '').trim()));
  if (required && !Object.keys(changes).length) throw new Error('尚未修改字段。');
  return changes;
}
export {esc,field,textInput,option,submitJson,changedFields,href,compactTable,badge};
function openPaymentForm(ctx,row,projectId) {
  const projects=ctx.data.projects.filter(p=>!p.closed);
  const id=row?.projectId || projectId;
  const project=ctx.data.projects.find(p=>p.id===id);
  const projectField=row ? '<p class="rec-form-context">'+display(project?.name)+'</p>':
    field('所属项目','<select name="projectId" required>'+option('',id,'选择项目')+
      projects.map(p=>option(p.id,id,p.name+(p.client?' · '+p.client:''))).join('')+'</select>',true,true);
  const amount=(key,label)=>field(label,`<input type="number" name="${key}" step="0.01" min="0" value="${esc(row?.[key])}" placeholder="未知留空">`);
  const fields=projectField+field('期次',`<input name="stage" list="payment-stages" maxlength="80" value="${esc(row?.stage)}" required>
    <datalist id="payment-stages">${['首付款','上线款','尾款','产品款'].map(s=>option(s,'')).join('')}</datalist>`,true,true)+
    amount('due','应收金额（元）')+amount('received','已回金额（元，明确未收填 0）')+
    field('应收日期',textInput('dueDate',row?.dueDate,0,false,'date'))+field('实收日期',textInput('receivedDate',row?.receivedDate,0,false,'date'));
  let confirm='';
  if (row?.sourceChanged) {
    if (!row.changedSource) {ctx.toast('新导入中已找不到该期，对应关系待核实。');return;}
    const source=JSON.parse(row.changedSource);
    confirm=field('本次导入的原值',`<small>${display(source.stage)} · 应收 ${money(source.due)} · 实收 ${money(source.received)} · 应收日 ${display(source.dueDate)} · 实收日 ${display(source.receivedDate)}</small>`,false,true)+
      field('已核对原值，以本表单为准','<input type="checkbox" name="confirmSource" value="yes" required>',true,true);
  }
  openForm(ctx,{title:row?'编辑分期回款':'新增分期回款',fields:fields+confirm,
    submit:(values,requestId)=>{
      if (values.confirmSource==='yes') values.confirmSource=true;
      return row ? submitJson(ctx,'api/workspace/payments/'+encodeURIComponent(row.id),'PATCH',
        {version:ctx.data.version,revision:row.revision,...changedFields(values,row)}) :
        submitJson(ctx,'api/workspace/payments','POST',{version:ctx.data.version,requestId,...values});
    }});
}
function openServiceForm(ctx,row,projectId) {
  const project=ctx.data.projects.find(p=>p.id===projectId),p=row || {};
  const projectField=row?'<p class="rec-form-context">'+display(project?.name || row.projectName || '独立服务')+'</p>':
    field('所属项目','<select name="projectId">'+option('',projectId,'独立服务')+
      ctx.data.projects.map(r=>option(r.id,projectId,r.name)).join('')+'</select>',false,true);
  const selected=p.managerIds || (p.managerId?[p.managerId]:[]);
  const people=(ctx.data.directory || ctx.data.members).filter(m=>m.active!==false || selected.includes(m.id))
    .map(m=>({...m,role:m.active===false?'原关联':m.role}));
  for(const id of selected) if(!people.some(m=>m.id===id)) people.push({id,name:'原负责人',role:'原关联'});
  const ownerView=ctx.session.user?.role==='owner';
  const manager=ownerView || !row || projectId?peoplePicker(esc,{name:'managerIds',label:'运维负责人',people,selected}):'';
  const fee=(k,l)=>field(l,`<input name="${k}" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(p[k])}" placeholder="未知留空，免费填 0">`);
  const fields=projectField+field('服务名称',textInput('name',p.name,200,!row || !!p.name),!row || !!p.name,true)+
    field('客户名称',textInput('client',p.client || project?.client,200,!row || !!p.client),!row || !!p.client)+manager+
    field('服务到期日期',textInput('expiresOn',p.expiresOn,0,false,'date'))+fee('fee','年运维费（元）')+fee('serverFee','年服务器费（元）')+
    field('服务范围',`<textarea name="scope" maxlength="4000">${esc(p.scope)}</textarea>`,false,true)+
    field('备注',`<textarea name="note" maxlength="4000">${esc(p.note)}</textarea>`,false,true);
  const form=openForm(ctx,{title:row?'编辑服务 / 续签':'新增运维服务',fields,
    submit:(values,requestId)=>{
      const {managerIds,...rest}=values;
      const assignments=managerIds && (managerIds.length!==selected.length || managerIds.some(id=>!selected.includes(id)))?{managerIds}:{};
      if(!row) return submitJson(ctx,'api/workspace/ops','POST',{version:ctx.data.version,requestId,...rest,...assignments});
      const changes={...changedFields(rest,p,false),...assignments};
      if(!Object.keys(changes).length) throw new Error('尚未修改字段。');
      return submitJson(ctx,'api/workspace/ops/'+encodeURIComponent(row.id),'PATCH',{version:ctx.data.version,revision:row.revision,...changes});
    },
    after:saved=>{if(!row)ctx.navigate('ops',saved.ops.id,{from:'ops'});}});
  if(!ownerView && !row && form) {
    const picker=form.querySelector('[data-name=managerIds]');
    const toggle=()=>{picker.hidden=picker.disabled=!form.elements.projectId.value;};
    form.elements.projectId.addEventListener('change',toggle);toggle();
  }
}
export function openActivityForm(ctx,projectId='') {
  if (!ctx.data.projects.length) {ctx.toast('请先创建项目，再登记跟进。');return;}
  const choices=ctx.data.projects.map(p=>option(p.id,projectId,p.name+(p.client?' · '+p.client:''))).join('');
  const fields=field('所属项目',`<select name="projectId" required>${option('',projectId,'选择项目')}${choices}</select>`,true,true)
    +field('跟进类型',`<select name="kind" required>${activityKinds.map(k=>option(k,'跟进')).join('')}</select>`,true,true)
    +field('跟进内容','<textarea name="body" rows="5" maxlength="4000" required></textarea>',true,true);
  openForm(ctx,{title:'记录跟进',fields,submitText:'保存跟进',
    submit:(values,requestId)=>submitJson(ctx,'api/workspace/activities','POST',{version:ctx.data.version,requestId,...values}),
    after:result=>{if(ctx.route.page==='projects' && result.activity?.projectId===projectId) ctx.navigate('projects',projectId,paramsWith(ctx.route.query,{tab:'activities'}));}});
}
