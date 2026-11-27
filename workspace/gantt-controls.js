// The reference date is view state only. Project plans and milestone evidence are independent.
export function bindGanttCursor(panel) {
  const controls=panel?.querySelector('[data-gantt-cursor-controls]'),axis=panel?.querySelector('[data-gantt-cursor-axis]');
  if(!controls || !axis || controls.childElementCount)return;
  const unit=86400000,first=Date.parse(panel.dataset.ganttAxisStart)/unit,last=Date.parse(panel.dataset.ganttAxisEnd)/unit;
  if(!Number.isInteger(first) || !Number.isInteger(last) || last<=first)return;
  const iso=day=>new Date(day*unit).toISOString().slice(0,10);
  const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const today=Date.parse(localDay)/unit,limit=value=>Math.max(first,Math.min(last,value));
  let date=limit(today),hidden=false,drag=null,keyOrigin=null;
  const lines=[...panel.querySelectorAll('[data-gantt-cursor-line]')];
  controls.innerHTML='<label>参考日期 <input type="date" data-cursor-date></label><button type="button" class="rec-btn rec-small" data-cursor-today>回到今天</button>'+
    '<button type="button" class="rec-btn rec-small" data-cursor-toggle></button><output aria-live="polite"></output>';
  const input=controls.querySelector('input'),toggle=controls.querySelector('[data-cursor-toggle]'),label=controls.querySelector('output');
  input.min=iso(first);input.max=iso(last);
  const handle=document.createElement('button');
  handle.type='button';handle.dataset.ganttCursorHandle='';
  handle.setAttribute('role','slider');handle.setAttribute('aria-label','拖动甘特图参考日期');
  handle.setAttribute('aria-valuemin',first);handle.setAttribute('aria-valuemax',last);
  axis.append(handle);
  function paint() {
    const value=iso(date),left=100*(date-first)/(last-first)+'%';
    const text=date===today?'今天 '+value:'参考日期 '+value+' · 今天 '+localDay;
    for(const el of [...lines,handle]){el.hidden=hidden;el.style.left=left;el.title=text;}
    handle.dataset.cursorLabel=date===today?'今天':'参考';
    handle.setAttribute('aria-valuenow',date);handle.setAttribute('aria-valuetext',value);
    input.value=value;input.disabled=hidden;input.setCustomValidity('');
    toggle.textContent=hidden?'显示参考线':'隐藏参考线';toggle.setAttribute('aria-pressed',String(!hidden));
    label.textContent=(hidden?'已隐藏 · ':'')+text;
  }
  function stop(cancel) {
    if(!drag)return;
    const {base,el,pointer}=drag;drag=null;
    if(cancel)date=base;
    if(el.hasPointerCapture(pointer))el.releasePointerCapture(pointer);
    paint();
  }
  for(const el of [handle,...lines]) {
    el.onpointerdown=event=>{
      if(!event.isPrimary || event.button!==0 || hidden)return;
      event.stopPropagation();event.preventDefault();
      stop(true);handle.focus({preventScroll:true});
      drag={el,pointer:event.pointerId,base:date,x:event.clientX};
      el.setPointerCapture(event.pointerId);
    };
    el.onpointermove=event=>{
      if(drag?.el!==el || drag.pointer!==event.pointerId)return;
      event.stopPropagation();
      const width=axis.getBoundingClientRect().width;
      if(width>0){date=limit(drag.base+Math.round((event.clientX-drag.x)*(last-first)/width));paint();}
    };
    el.onpointerup=event=>{if(drag?.el===el && drag.pointer===event.pointerId){event.stopPropagation();stop(false);}};
    el.onlostpointercapture=el.onpointercancel=event=>{if(drag?.el===el && drag.pointer===event.pointerId)stop(true);};
    el.onclick=event=>event.stopPropagation();
  }
  handle.onkeydown=event=>{
    if(!['ArrowLeft','ArrowRight','Home','End','Escape','Enter'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    if(event.key==='Escape'){
      if(drag)stop(true);else if(keyOrigin!==null)date=keyOrigin;
      keyOrigin=null;
    } else if(event.key==='Enter')keyOrigin=null;
    else {
      keyOrigin??=date;
      date=limit(event.key==='Home'?today:event.key==='End'?last:date+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?7:1));
    }
    paint();
  };
  handle.onblur=()=>{keyOrigin=null;};
  input.onchange=()=>{
    const selected=Date.parse(input.value)/unit;
    if(!Number.isInteger(selected) || selected<first || selected>last){input.value=iso(date);return;}
    date=selected;paint();
  };
  controls.querySelector('[data-cursor-today]').onclick=()=>{stop(true);hidden=false;date=limit(today);paint();};
  toggle.onclick=()=>{stop(true);hidden=!hidden;paint();};
  paint();
}
