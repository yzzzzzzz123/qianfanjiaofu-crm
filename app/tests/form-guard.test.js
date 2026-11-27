'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {attach,showDiscardPrompt}=require('../public/form-guard');

function setup(){
 const controls=[
  {name:'name',type:'text',value:'原项目'},
  {name:'date',type:'date',value:'2026-10-19'},
  {name:'enabled',type:'checkbox',value:'yes',checked:false},
  {name:'people',type:'select-multiple',multiple:true,selectedOptions:[{value:'pm'},{value:'dev'}]},
  {name:'file',type:'file',files:[]}
 ];
 const form={querySelectorAll:()=>controls};
 let closed=0,canClose=true,prompt=null,shown=0,cleanup=0;
 const guard=attach(form,{root:{},onDiscard:()=>closed++,canClose:()=>canClose,requestConfirmation:options=>{prompt=options;shown++;return()=>cleanup++;}});
 return {form,controls,guard,get closed(){return closed;},get shown(){return shown;},get prompt(){return prompt;},get cleanup(){return cleanup;},block(value){canClose=value;}};
}

test('未改动、修改后恢复原值以及多选顺序变化均不提示',()=>{
 const s=setup();assert.equal(s.guard.isDirty(),false);
 s.controls[0].value='改名';assert.equal(s.guard.isDirty(),true);
 s.controls[0].value='原项目';s.controls[3].selectedOptions.reverse();assert.equal(s.guard.isDirty(),false);
 assert.equal(s.guard.requestClose(),true);assert.equal(s.shown,0);assert.equal(s.closed,1);
});

for(const field of ['text','date','checkbox','multiple','file'])test(field+' 控件修改可以发现，恢复后不会误判',()=>{
 const s=setup(),before=s.guard.isDirty();assert.equal(before,false);
 const change={text:()=>s.controls[0].value='新项目',date:()=>s.controls[1].value='2026-10-20',checkbox:()=>s.controls[2].checked=true,multiple:()=>s.controls[3].selectedOptions.push({value:'other'}),file:()=>s.controls[4].files.push({name:'范围.xlsx',size:15,type:'xlsx',lastModified:100})};
 const revert={text:()=>s.controls[0].value='原项目',date:()=>s.controls[1].value='2026-10-19',checkbox:()=>s.controls[2].checked=false,multiple:()=>s.controls[3].selectedOptions.pop(),file:()=>s.controls[4].files.pop()};
 change[field]();assert.equal(s.guard.isDirty(),true);revert[field]();assert.equal(s.guard.isDirty(),false);
});

test('异步补齐初值后可重设基线；动态字段和调用方快照都被跟踪',async()=>{
 const s=setup(),items=[];s.form.guardSnapshot=()=>({items,pendingImport:null});s.guard.resetBaseline();
 await Promise.resolve();items.push({id:'one',days:3});assert.equal(s.guard.isDirty(),true);
 s.guard.resetBaseline();assert.equal(s.guard.isDirty(),false);
 s.controls.push({id:'stage-new',type:'text',value:''});assert.equal(s.guard.isDirty(),true);
 s.controls.pop();assert.equal(s.guard.isDirty(),false);
 items.push({id:'two',days:2});assert.equal(s.guard.isDirty(),true);items.pop();assert.equal(s.guard.isDirty(),false);
 items[0].days=4;assert.equal(s.guard.isDirty(),true);items[0].days=3;assert.equal(s.guard.isDirty(),false);
});

for(const trigger of ['关闭按钮','取消按钮','Escape'])test(trigger+' 使用统一退出流程；继续编辑保留草稿，放弃才关闭',()=>{
 const s=setup();s.controls[0].value='尚未保存';
 assert.equal(s.guard.requestClose({trigger}),false);assert.equal(s.closed,0);assert.equal(s.shown,1);assert.equal(s.guard.hasPrompt(),true);
 assert.equal(s.guard.requestClose({trigger}),false);assert.equal(s.shown,1,'重复退出不能叠加确认框');
 s.prompt.onContinue();assert.equal(s.guard.hasPrompt(),false);assert.equal(s.controls[0].value,'尚未保存');assert.equal(s.closed,0);
 s.guard.requestClose({trigger});s.prompt.onDiscard();assert.equal(s.closed,1);assert.equal(s.cleanup,2);
 assert.equal(s.guard.requestClose(),true);assert.equal(s.closed,1,'已关闭不重复执行关闭回调');
});

test('读取中的 beforeClose 和保存中的 canClose 会阻止丢弃；保存成功强制关闭不再提示',()=>{
 const s=setup();s.controls[0].value='尚未保存';s.form.beforeClose=()=>false;
 assert.equal(s.guard.requestClose(),false);assert.equal(s.shown,0);
 s.form.beforeClose=()=>true;s.block(false);assert.equal(s.guard.requestClose(),false);assert.equal(s.shown,0);
 s.block(true);s.guard.requestClose();assert.equal(s.shown,1);
 s.block(false);s.prompt.onDiscard();assert.equal(s.closed,0);
 s.block(true);assert.equal(s.guard.requestClose({force:true}),true);assert.equal(s.closed,1);assert.equal(s.cleanup,1);assert.equal(s.shown,1);
});

test('保存后的 force 关闭会绕过读取 hook 和草稿提示',()=>{
 const s=setup();s.controls[0].value='已保存';s.form.beforeClose=()=>false;
 assert.equal(s.guard.requestClose({force:true}),true);assert.equal(s.shown,0);assert.equal(s.closed,1);
});

test('页内确认默认聚焦继续编辑，隔离底层表单，Escape 和键盘循环不触发原生弹窗',()=>{
 const attributes=new Map(),doc={activeElement:null};let overlay,kept=0,discarded=0;
 const button=()=>({focus(){doc.activeElement=this;}}),keep=button(),discard=button();
 const previous={isConnected:true,focus(){doc.activeElement=this;}};doc.activeElement=previous;
 const modal={inert:false,getAttribute:key=>attributes.get(key)??null,setAttribute:(key,value)=>attributes.set(key,value),removeAttribute:key=>attributes.delete(key)};
 doc.createElement=()=>({querySelector:selector=>selector==='[data-keep-draft]'?keep:discard,remove(){this.removed=true;}});
 const form={ownerDocument:doc,closest:()=>modal},root={append:node=>{overlay=node;}};
 const cleanup=showDiscardPrompt({form,root,onContinue:()=>kept++,onDiscard:()=>discarded++});
 assert.equal(doc.activeElement,keep);assert.equal(modal.inert,true);assert.equal(attributes.get('aria-hidden'),'true');
 assert.match(overlay.innerHTML,/role="alertdialog"/);assert.match(overlay.innerHTML,/继续编辑/);assert.match(overlay.innerHTML,/放弃修改/);
 let prevented=0,stopped=0;const key=key=>overlay.onkeydown({key,preventDefault(){prevented++;},stopPropagation(){stopped++;}});
 key('Tab');assert.equal(doc.activeElement,discard);key('Tab');assert.equal(doc.activeElement,keep);
 key('Escape');assert.equal(kept,1);assert.equal(discarded,0);assert.equal(prevented,3);assert.equal(stopped,3);
 keep.onclick();discard.onclick();assert.equal(kept,2);assert.equal(discarded,1);
 cleanup(true);assert.equal(modal.inert,false);assert.equal(attributes.has('aria-hidden'),false);assert.equal(doc.activeElement,previous);assert.equal(overlay.removed,true);
});
