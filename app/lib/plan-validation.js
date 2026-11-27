'use strict';
const {AppError}=require('./backend-store');
const invalid=message=>{throw new AppError(400,'INVALID_INPUT',message);};
const empty=value=>value===null||value===undefined||value==='';
function validDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const timestamp=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(timestamp)&&new Date(timestamp).toISOString().slice(0,10)===value;
}
function validatePlan({type,fields,patch,create,project,normalizeDate,choice}){
 const stage=type==='milestone',startKey=stage?'计划开始':'开始日期',endKey='计划完成',actualKey='实际完成';
 const keys=[startKey,endKey,actualKey],changed=key=>Object.hasOwn(patch,key);
 const planningChanged=create||changed(startKey)||changed(endKey)||changed(actualKey)||(stage&&changed('所属项目'));
 // The upstream may return timestamp dates. Preserve legacy values on unrelated edits,
 // but every newly submitted date must be a real, unambiguous calendar day.
 for(const key of keys)if(changed(key)&&!empty(patch[key])&&!validDate(patch[key]))invalid(key+'必须是有效的 YYYY-MM-DD 日期');
 const storedDate=key=>{const value=normalizeDate(fields[key]);return validDate(value)?value:'';};
 const start=storedDate(startKey),end=storedDate(endKey),actual=storedDate(actualKey);
 if(planningChanged)for(const key of keys)if(!empty(fields[key])&&!storedDate(key))invalid(key+'无效，请一并修正计划日期');
 if(create||(stage&&planningChanged)){
  if(!start||!end)invalid((stage?'阶段':'项目')+'必须填写有效的计划开始和完成日期');
 }
 if(planningChanged){
  if(start&&end&&end<start)invalid('计划完成不能早于'+startKey);
 }
 if(planningChanged||(stage&&changed('状态'))){
  if(actual){
   const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
   if(actual>today)invalid('实际完成不能晚于今天');
   if(start&&actual<start)invalid('实际完成不能早于'+startKey);
  }
 }
 if(stage){
  if((create||changed('里程碑名称'))&&(typeof fields['里程碑名称']!=='string'||!fields['里程碑名称'].trim()))invalid('阶段名称不能为空');
  const status=choice(fields['状态']);
  if((create||changed('状态'))&&status&&!['未开始','进行中','已完成','延期'].includes(status))invalid('阶段状态无效');
  if((planningChanged||changed('状态'))&&status==='已完成'&&!actual)invalid('已完成阶段必须填写实际完成日期');
  if(planningChanged&&project){
   const parentStart=normalizeDate(project['开始日期']),parentEnd=normalizeDate(project['计划完成']);
   if(validDate(parentStart)&&start<parentStart)invalid('阶段计划开始不能早于项目开始日期');
   if(validDate(parentEnd)&&end>parentEnd)invalid('阶段计划完成不能晚于项目计划完成日期');
  }
 }
}
module.exports={validatePlan,validDate};
