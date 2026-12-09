// Source dates are display evidence. This module never updates a project or a stage.
const datePattern=/(?<!\d)(?:(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})|(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?)(?!\d)/g;
const rangeSeparator=/^\s*(?:[-–—~～至到]|→)+\s*$/;
const notDelivery=/回款|付款|收款|结款|付费|运维(?:期|到期)|服务(?:有效期|期)|维保期|合同(?:有效期|期|到期)|^备注\s*[:：]/;

function isoDate(year,month,day) {
  if (!year || year<1000 || year>9999 || month<1 || month>12 || day<1 || day>31) return '';
  const date=new Date(Date.UTC(year,month-1,day));
  if (date.getUTCMonth()!==month-1 || date.getUTCDate()!==day) return '';
  return year+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
}
function registeredDate(value) {
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  return m?isoDate(+m[1],+m[2],+m[3]):'';
}
export const isLaunchStage=name=>typeof name==='string' && name.trim()==='上线';

export function registeredLaunchDate(stage) {
  return [stage?.launchDate,stage?.actualDate,stage?.planDate ?? stage?.dueOn,stage?.planStart]
    .map(registeredDate).find(Boolean) || '';
}
function sourceParts(text) {
  // A parenthesised actual date belongs to a different series than the planned range.
  const parts=text.replace(/[（(]([^()（）]*实际[^()（）]*)[)）]/g,'\n$1\n').split(/[\n;；。,，]+/);
  return parts.map(s=>s.trim()).filter(Boolean).map(line=>{
    const excluded=notDelivery.test(line);
    const dates=[];
    if (!excluded) for(const m of line.matchAll(datePattern)) {
      const stamp={raw:m[0].trim(),index:m.index,end:m.index+m[0].length,
        year:Number(m[1] || m[4]) || 0,month:Number(m[2] || m[5]),day:Number(m[3] || m[6])};
      dates.push(stamp);
      // For “3月2日至8日”, the second date inherits its month only within this range.
      const short=/^\s*([-–—~～至到]+)\s*(\d{1,2})[日号]/.exec(line.slice(stamp.end));
      if(short) dates.push({raw:short[2]+'日',index:stamp.end+short[0].indexOf(short[2]),end:stamp.end+short[0].length,
        year:0,month:stamp.month,day:+short[2]});
    }
    return {line,dates,excluded};
  });
}
function onlyYear(years) {return years.size===1?[...years][0]:0;}
function resolveToken(token,rowYear,projectYear,anchor,first,issues) {
  let year=token.year,yearSource='explicit';
  if(!year && anchor?.year) {
    year=anchor.year;yearSource='row';
    if(!first && anchor.month===12 && token.month===1) year++;
    if(first && token.month===12 && anchor.month===1) year--;
  }
  if (!year && rowYear) {year=rowYear;yearSource='row';}
  if (!year && projectYear) {year=projectYear;yearSource='project';}
  if (!isoDate(year || 2000,token.month,token.day)) {
    issues.add('原文日期无效：'+token.raw);return null;
  }
  if (!year) {issues.add('缺少可确认的年份');return null;}
  return {date:isoDate(year,token.month,token.day),yearSource};
}
function eventLabel(prefix,suffix,name) {
  const tagged=prefix.match(/(?:^|[)）])\s*([^()（）:：\d]{1,40})\s*[:：]\s*$/)?.[1];
  const qualifier=suffix.match(/^\s*[(（]([^()（）:：\d]{1,12}部分)[)）]/)?.[1] ||
    prefix.match(/([^()（）:：\d\s]{1,12}部分)\s*$/)?.[1];
  return qualifier?(tagged || name)+' · '+qualifier:(tagged || name);
}
function parsePart(part,item,rowYear,projectYear,issues) {
  const {line,dates,excluded}=part;
  if (excluded) {issues.add('此段为款项、服务期限或备注，不作为项目阶段日期');return [];}
  if (!dates.length) {issues.add('原文没有可定位到具体日期的节点');return [];}
  const segments=[];
  for(let i=0;i<dates.length;i++) {
    const first=dates[i];
    const previousEnd=dates[i-1]?.end || 0;
    const next=dates[i+1];
    const prefix=line.slice(previousEnd,first.index);
    const last=next && rangeSeparator.test(line.slice(first.end,next.index))?next:null;
    const left=resolveToken(first,rowYear,projectYear,last,true,issues);
    const right=last?resolveToken(last,rowYear,projectYear,first,false,issues):left;
    if(last)i++;
    if(!left || !right) continue;
    if(right.date<left.date) {issues.add('原文日期区间逆序或跨年未确认');continue;}
    const suffix=line.slice((last || first).end,dates[i+1]?.index);
    const actual=/实际/.test(prefix) || /(?:才完成|确认完成)/.test(suffix);
    const label=eventLabel(prefix,suffix,item.name);
    const yearSource=left.yearSource==='project' || right.yearSource==='project'?'project':
      left.yearSource==='row' || right.yearSource==='row'?'row':'explicit';
    segments.push({label,start:left.date,end:right.date,kind:actual?'actual':last?'range':'milestone',source:'raw',yearSource});
  }
  return segments;
}
function prepare(stage) {
  const name=stage.name || '阶段',sourceText=String(stage.sourceText || '').trim();
  const parts=sourceParts(sourceText),years=new Set();
  for(const part of parts) {
    if (part.excluded) continue;
    for(const d of part.dates) if(d.year && isoDate(d.year,d.month,d.day)) years.add(d.year);
    for(const match of part.line.matchAll(/(?<!\d)((?:19|20)\d{2})\s*年/g)) {
      if(!part.dates.some(d=>d.index<=match.index && match.index<d.end)) years.add(+match[1]);
    }
  }
  const planStart=registeredDate(stage.planStart ?? stage.startOn),planEnd=registeredDate(stage.planDate ?? stage.dueOn);
  const actual=registeredDate(stage.actualDate);
  for (const date of [planStart,planEnd,actual]) if(date) years.add(Number(date.slice(0,4)));
  const launchDate=isLaunchStage(name)?registeredLaunchDate(stage):'';
  if(launchDate) years.add(Number(launchDate.slice(0,4)));
  return {id:stage.id || '',projectId:stage.projectId || '',name,sourceText,status:stage.status || '',parts,years,planStart,planEnd,actual,launchDate};
}
function resolveOne(item,projectYear) {
  const {id,name,sourceText,status,parts,years,planStart,planEnd,actual,launchDate}=item;
  const issues=new Set(),rawIssues=new Set();
  const raw=parts.flatMap(part=>parsePart(part,item,onlyYear(years),projectYear,rawIssues));
  const segments=[];
  const registered=(start,end,kind)=>({start,end,kind,label:name,source:'registered',yearSource:'explicit'});
  if(isLaunchStage(name)) {
    if(launchDate) segments.push(registered(launchDate,launchDate,'launch'));
    else {
      const points=raw.filter(segment=>segment.start===segment.end);
      const actualPoints=points.filter(segment=>segment.kind==='actual');
      const candidates=actualPoints.length?actualPoints:points;
      if(candidates.length && new Set(candidates.map(segment=>segment.end)).size===1) {
        segments.push({...candidates[0],kind:'launch',label:name});
      } else {
        rawIssues.forEach(issue=>issues.add(issue));
        if(!issues.size) issues.add('上线日期待确认');
      }
    }
    return {id,name,sourceText,status,segments,issues:[...issues]};
  }
  if(planStart || planEnd) {
    if(planStart && planEnd && planEnd<planStart) issues.add('登记的阶段计划起止日期逆序');
    else segments.push(registered(planStart || planEnd,planEnd || planStart,planStart && planEnd?'range':'milestone'));
    if(planStart && !planEnd) issues.add('仅登记了阶段开始日期');
  } else {
    segments.push(...raw.filter(s=>s.kind!=='actual'));
    rawIssues.forEach(s=>issues.add(s));
  }
  if(actual) segments.push(registered(actual,actual,'actual'));
  else segments.push(...raw.filter(s=>s.kind==='actual'));
  if(!segments.length && !issues.size) issues.add('未提供可确认的阶段日期');
  return {id,name,sourceText,status,segments,issues:[...issues]};
}

/** Resolve one project's stage geometry without assuming today's year or a service period. */
export function resolveStageDates(stages=[]) {
  const prepared=stages.map(prepare),yearsByProject=new Map();
  for(const item of prepared) {
    if(!yearsByProject.has(item.projectId)) yearsByProject.set(item.projectId,new Set());
    for(const year of item.years) yearsByProject.get(item.projectId).add(year);
  }
  const items=prepared.map(item=>resolveOne(item,onlyYear(yearsByProject.get(item.projectId))));
  const bounds=items.flatMap(item=>item.segments.flatMap(s=>[s.start,s.end])).sort();
  return {items,start:bounds[0] || '',end:bounds.at(-1) || '',pendingCount:items.filter(item=>item.issues.length).length};
}

export function stageTimelineOrder(items) {
  const dates=items.map(item=>{
    const planned=item.segments.filter(segment=>segment.kind!=='actual');
    return (planned.length?planned:item.segments).map(segment=>segment.start).sort()[0] || '9999-12-31';
  });
  return items.map((_,index)=>index).sort((a,b)=>dates[a].localeCompare(dates[b]));
}

export function ganttScale(values) {
  const dates=[...values].sort();
  const dayMs=86400000;
  const diff=(a,b)=>(Date.parse(b)-Date.parse(a))/dayMs;
  const shiftDay=(date,n)=>new Date(Date.parse(date)+n*dayMs).toISOString().slice(0,10);
  const margin=Math.max(5,Math.ceil(diff(dates[0],dates.at(-1))*.04));
  const start=shiftDay(dates[0],-margin),end=shiftDay(dates.at(-1),margin),span=diff(start,end);
  const at=date=>100*diff(start,date)/span;
  const monthly=span>100,ticks=[];
  const cursor=new Date(start+'T00:00:00Z');
  if(monthly) {
    cursor.setUTCDate(1);
    if(cursor.toISOString().slice(0,10)<start)cursor.setUTCMonth(cursor.getUTCMonth()+1);
  } else cursor.setUTCDate(cursor.getUTCDate()+(8-(cursor.getUTCDay()||7))%7);
  while(cursor.toISOString().slice(0,10)<=end) {
    const d=cursor.toISOString().slice(0,10);
    ticks.push({at:at(d),text:monthly?((!ticks.length||cursor.getUTCMonth()===0)?d.slice(0,4)+'/':'')+(cursor.getUTCMonth()+1)+'月':d.slice(5)});
    if(monthly)cursor.setUTCMonth(cursor.getUTCMonth()+1);else cursor.setUTCDate(cursor.getUTCDate()+7);
  }
  return {at,ticks,start,end};
}
