/* Shared draft protection. Confirmation stays in the page, never in a native dialog. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.FormGuard=api;
})(typeof window!=='undefined'?window:globalThis,function(){
 'use strict';
 let promptId=0;
 const stringify=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
 function snapshotForm(form){
  return [...form.querySelectorAll('input,select,textarea')].filter(el=>!['button','submit','reset'].includes(el.type)&&!el.hasAttribute?.('data-form-guard-ignore')).map((el,index)=>({
   key:el.name||el.id||String(index),type:el.type||el.tagName,
   value:el.type==='checkbox'||el.type==='radio'?{checked:!!el.checked,value:el.value}:el.type==='file'?[...(el.files||[])].map(file=>({name:file.name,size:file.size,type:file.type,lastModified:file.lastModified})):el.multiple?[...el.selectedOptions].map(option=>option.value).sort():el.value
  }));
 }
 function showDiscardPrompt({form,root,onContinue,onDiscard}){
  const doc=form.ownerDocument||root.ownerDocument,previous=doc.activeElement,modal=form.closest('.modal'),id='draft-discard-'+(++promptId);
  const wasInert=modal?.inert,wasHidden=modal?.getAttribute('aria-hidden');
  const overlay=doc.createElement('div');overlay.className='form-discard-overlay';
  overlay.innerHTML=`<section class="form-discard-confirm" role="alertdialog" aria-modal="true" aria-labelledby="${id}-title" aria-describedby="${id}-body"><h3 id="${id}-title">修改尚未保存</h3><p id="${id}-body">关闭会丢弃本次填写、修改和选择的文件。是否继续编辑？</p><div class="form-discard-actions"><button class="btn btn-primary" type="button" data-keep-draft>继续编辑</button><button class="btn" type="button" data-discard-draft>放弃修改</button></div></section>`;
  const keep=overlay.querySelector('[data-keep-draft]'),discard=overlay.querySelector('[data-discard-draft]');
  keep.onclick=onContinue;discard.onclick=onDiscard;
  overlay.onkeydown=event=>{
   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onContinue();}
   if(event.key==='Tab'){event.preventDefault();event.stopPropagation();(doc.activeElement===keep?discard:keep).focus();}
  };
  if(modal){modal.inert=true;modal.setAttribute('aria-hidden','true');}
  root.append(overlay);keep.focus();
  return restoreFocus=>{
   overlay.remove();
   if(modal){modal.inert=wasInert;if(wasHidden==null)modal.removeAttribute('aria-hidden');else modal.setAttribute('aria-hidden',wasHidden);}
   if(restoreFocus&&previous?.isConnected)previous.focus();
  };
 }
 function attach(form,{root,onDiscard,canClose=()=>true,requestConfirmation=showDiscardPrompt,snapshot}={}){
  if(!form||!root||typeof onDiscard!=='function')throw new Error('FormGuard requires form, root and onDiscard.');
  let baseline,cleanup=null,pending=false,closed=false;
  const capture=()=>stringify({fields:snapshotForm(form),extra:(snapshot||form.guardSnapshot)?.call(form)});
  const clearPrompt=restoreFocus=>{const remove=cleanup;cleanup=null;pending=false;remove?.(restoreFocus);};
  const discard=()=>{if(closed||!canClose())return false;clearPrompt(false);closed=true;onDiscard();return true;};
  const guard={
   resetBaseline(){baseline=capture();},
   isDirty(){return capture()!==baseline;},
   hasPrompt(){return pending;},
   requestClose({force=false}={}){
    if(closed)return true;
    if(!canClose())return false;
    if(force)return discard();
    if(pending)return false;
    if(form.beforeClose?.()===false)return false;
    if(!guard.isDirty())return discard();
    pending=true;
    cleanup=requestConfirmation({form,root,onContinue:()=>clearPrompt(true),onDiscard:discard});
    return false;
   },
   dispose(){clearPrompt(false);closed=true;}
  };
  guard.resetBaseline();return guard;
 }
 return {snapshotForm,showDiscardPrompt,attach};
});
