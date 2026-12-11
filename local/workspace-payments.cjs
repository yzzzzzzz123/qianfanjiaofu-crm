'use strict';
const {randomUUID}=require('node:crypto');

const paymentSelect=`SELECT r.id,r.projectId,r.stage,r.due,r.received,r.dueDate,r.receivedDate,r.sourceRow,r.revision,
  r.originalReceived,r.imported,r.sourceChanged,
  CASE WHEN r.sourceChanged THEN (SELECT json_object('stage',p.installment,'due',p.receivable_cents/100.0,
    'received',p.received_cents/100.0,'dueDate',p.due_on,'receivedDate',p.received_on) FROM current_import c
    JOIN payments p ON p.version=c.version WHERE p.record_id=r.id) END AS changedSource
  FROM workspace_active_payments r`;
const chinaDay=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'});
const cents=value=>Math.round(value*100);
const reject=(status,message)=>{throw Object.assign(new Error(message),{status});};

function parseAmount(value) {
  if (value == null || value === '') return null;
  if ((typeof value!=='number' && typeof value!=='string') || !/^\d{1,12}(?:\.\d{1,2})?$/.test(String(value))) {
    reject(400,'金额须为非负金额，最多两位小数，未知可留空');
  }
  const [integer,decimals='']=String(value).split('.');
  return Number(integer)*100+Number(decimals.padEnd(2,'0'));
}
// An imported plan may remain blank when its receipt was saved as a new row.
// Keep both editable records. Only collapse a uniquely reconciled plan in the totals.
function reconcileSeparateReceipts(project,items,removed,today) {
  const plans=items.filter(r=>r.imported);
  const receipts=items.filter(r=>!r.imported);
  const pending=plans.filter(r=>r.received==null);
  if (!pending.length || pending.length!==receipts.length || removed.length ||
      items.some(r=>r.sourceChanged) || !(project.contract>0) ||
      plans.some(r=>r.due==null || r.due<0 || (r.received!=null && (r.received<0 || r.received>r.due))) ||
      plans.reduce((sum,r)=>sum+cents(r.due),0)!==cents(project.contract)) return items;
  const historicalSum=plans.reduce((sum,r)=>sum+cents(r.originalReceived??0),0);
  if (project.collected!=null && cents(project.collected)!==historicalSum) return items;

  const stageKey=r=>String(r.stage??'').trim();
  const matches=new Map();
  for (const receipt of receipts) {
    if (!stageKey(receipt) || !(receipt.received>0) || receipt.due==null || receipt.received>receipt.due) return items;
    const candidates=plans.filter(r=>stageKey(r)===stageKey(receipt) && cents(r.due)===cents(receipt.due) &&
      (!r.dueDate || !receipt.dueDate || r.dueDate===receipt.dueDate));
    const plan=candidates[0];
    if (candidates.length!==1 || plan.received!=null || plan.originalReceived!=null ||
        plan.receivedDate || plan.revision>0 || matches.has(plan)) return items;
    matches.set(plan,receipt);
  }
  for (const [plan,receipt] of matches) {
    plan.separateReceiptId=receipt.id;
    if (!receipt.dueDate && plan.dueDate) {
      receipt.planDueDate=plan.dueDate;
      receipt.overdue=plan.dueDate<today?Math.max(0,receipt.balance):0;
    }
  }
  return items.filter(r=>!matches.has(r));
}
function attachPaymentTotals(projects,rows,today=chinaDay.format(new Date()),deleted=[]) {
  const grouped=new Map();
  for (const row of rows) {
    delete row.separateReceiptId;
    delete row.planDueDate;
    if (!grouped.has(row.projectId)) grouped.set(row.projectId,[]);
    grouped.get(row.projectId).push(row);
    row.balance=row.due==null || row.received==null ? null : (cents(row.due)-cents(row.received))/100;
    row.overdue=row.sourceChanged || row.balance==null || !row.dueDate ? null
      : row.dueDate<today ? Math.max(0,row.balance) : 0;
  }
  for (const p of projects) {
    const removed=deleted.filter(r=>r.projectId===p.id && r.imported);
    const items=reconcileSeparateReceipts(p,grouped.get(p.id) || [],removed,today);
    const historic=p.collected;
    p.reportedCollected=historic;
    const known=items.filter(r=>r.received!=null);
    const collected=known.reduce((sum,r)=>sum+cents(r.received),0);
    const complete=(items.length>0 || removed.length>0) && known.length===items.length;
    const original=[...items.filter(r=>r.imported),...removed];
    const originalSum=original.reduce((sum,r)=>sum+(r.originalReceived==null?0:cents(r.originalReceived)),0);
    const agrees=historic!=null && original.length>0 && original.every(r=>r.originalReceived!=null)
      && originalSum===cents(historic);
    const zeroHistoryWithoutInstallments=historic===0 && original.length===0;
    const changed=removed.some(r=>r.originalReceived!==0) || items.some(r=>r.imported ? r.received!==r.originalReceived : r.received!=null && r.received!==0);
    const conflict=items.some(r=>r.sourceChanged);
    const paidInFull=p.contract>0 && collected===cents(p.contract) && removed.length===0 &&
      items.every(r=>r.balance===0) && (historic==null || (historic>=0 && cents(historic)<=collected));
    if (!conflict && complete && (historic==null || zeroHistoryWithoutInstallments || agrees || cents(historic)===collected || paidInFull)) {
      p.collected=collected/100;
      p.collectionBasis='分期实收';
    } else if (!conflict && !changed && historic!=null && (!complete || collected===cents(historic)) && collected<=cents(historic)) {
      p.collectionBasis='历史累计';
    } else {
      p.collected=null;
      p.collectionBasis='待核实';
    }
    p.contractBalance=p.contract==null || p.collected==null ? null : (cents(p.contract)-cents(p.collected))/100;
    p.overdue=items.reduce((sum,r)=>sum+cents(r.overdue || 0),0)/100;
    p.paymentNeedsReview=items.length===0 || p.contractBalance==null || items.some(r=>r.sourceChanged || r.balance==null ||
      r.balance<0 || (r.balance>0 && !r.dueDate && !r.planDueDate));
  }
  return rows;
}
function savePayment(db,id,payload,helpers) {
  const {assertKeys,checkVersion,projectOf,rememberProject,validDate,stringValue,once,requestHash}=helpers;
  const editable=['stage','due','received','dueDate','receivedDate'];
  assertKeys(payload,['version',...(id?['revision','confirmSource']:['requestId','projectId']),...editable]);
  checkVersion(db,payload);
  const lookup=db.prepare(paymentSelect+' WHERE id=?');
  const old=id?lookup.get(id):null;
  if (id && !old) reject(404,'找不到当前分期，请刷新');
  if (id && (!Number.isSafeInteger(payload.revision) || payload.revision<0)) reject(400,'缺少正确的分期修订号');
  if (id && old.revision!==payload.revision) reject(409,'分期已修改，请刷新核对');
  const projectId=old?.projectId || payload.projectId;
  if (!projectId || typeof projectId!=='string') reject(400,'请选择所属项目');
  projectOf(db,projectId);
  if (old?.sourceChanged && (!old.imported || payload.confirmSource!==true)) {
    reject(409,old.imported?'导入原值已变动，请核对后确认保存':'新导入中已找不到此分期，请先核对原记录');
  }
  const values={...old,...payload};
  const stage=stringValue(values.stage ?? '','回款期次',80,true);
  const due=parseAmount(values.due), received=parseAmount(values.received);
  if (due!=null && received!=null && received>due) reject(400,'该笔已回金额不能超过应收金额');
  const dates=['dueDate','receivedDate'].map(key=>{
    const v=values[key];
    if (v!=null && (typeof v!=='string' || !validDate(v))) reject(400,'请填写有效的回款日期');
    return v || null;
  });
  if (id && !old.sourceChanged && old.stage===stage &&
      (old.due==null?null:cents(old.due))===due && (old.received==null?null:cents(old.received))===received &&
      (old.dueDate || null)===dates[0] && (old.receivedDate || null)===dates[1]) {
    return {status:200,data:{payment:old}};
  }
  function write() {
    const recordId=id || 'local-payment-'+randomUUID();
    rememberProject(db,projectId,payload.version);
    db.prepare(`INSERT INTO workspace_payments(id,project_id,source_version,stage,due_cents,received_cents,due_date,received_date,revision)
      VALUES (?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET source_version=excluded.source_version,stage=excluded.stage,
      due_cents=excluded.due_cents,received_cents=excluded.received_cents,due_date=excluded.due_date,
      received_date=excluded.received_date,revision=workspace_payments.revision+1`)
      .run(recordId,projectId,old?.imported?payload.version:null,stage,due,received,...dates);
    return {payment:lookup.get(recordId)};
  }
  if (id) return {status:200,data:write()};
  return once(db,payload.requestId,requestHash('payment',{projectId,stage,due,received,dueDate:dates[0],receivedDate:dates[1]}),write);
}

module.exports={parseAmount,paymentSelect,attachPaymentTotals,savePayment};
