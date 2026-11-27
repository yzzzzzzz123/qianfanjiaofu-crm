import {isProjectOnlyPerson,workspaceFetch} from './auth.js';

async function call(ctx,path,method='GET',body) {
  const init={method,cache:'no-store',credentials:'same-origin'};
  if (body) Object.assign(init,{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response=await workspaceFetch(ctx.session,'api/workspace/settings/'+path,init);
  if (response.status===401) {location.reload();throw new Error('会话已失效');}
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || '操作未完成，请重新读取');
  return result;
}
async function renderMembers(host,ctx) {
  const esc=ctx.escapeHtml;
  let state,working=false;
  host.innerHTML='<h2>成员</h2><div data-roster>正在读取成员…</div><p role="status"></p>';
  const area=host.querySelector('[data-roster]'),msg=host.querySelector('[role=status]');
  function group(title,kind,rows) {
    return '<h3>'+title+'</h3>'+(rows.length?'<div class="hours-scroll"><table><thead><tr><th>姓名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>'+
      rows.map(row=>{
        const role=kind==='account'?(row.role==='owner'?'管理员':'项目经理'):row.role;
        const note=kind==='account' && row.active && !row.usable?'关联业务人员已停用':row.active?'已启用':'已停用';
        return '<tr><td>'+esc(row.name)+'</td><td>'+esc(role || '未登记')+'</td><td>'+note+'</td><td>'+
          (row.locked?'来源已停用':row.self?'当前账号':'<button type="button" class="rec-btn" data-kind="'+kind+'" data-id="'+esc(row.id)+'">'+(row.active?'停用':'启用')+'</button>')+'</td></tr>';
      }).join('')+'</tbody></table></div>':'<p>尚无已登记成员</p>');
  }
  async function refresh() {
    try {
      state=await call(ctx,'members');
      if (!host.isConnected) return;
      state.people=state.people.filter(row=>!isProjectOnlyPerson(row.name));
      state.accounts=state.accounts.filter(row=>!isProjectOnlyPerson(row.name) && !isProjectOnlyPerson(row.personName));
      area.innerHTML=group('已绑定的钉钉账号','account',state.accounts)+'<p>企业免登账号由钉钉应用配置绑定。可在此启用或停用现有成员。</p><details><summary>业务关联人员（'+state.people.length+'）</summary>'+
        '<p>业务人员状态用于人员选择，已登记的历史记录保留。</p>'+group('业务人员','person',state.people)+'</details>';
    } catch(err) {area.textContent=err.message;const b=document.createElement('button');b.className='rec-btn';b.textContent='重新读取';b.onclick=refresh;area.append(b);}
  }
  area.addEventListener('click',async e=>{
    const b=e.target.closest('button[data-kind]');if(!b || working) return;
    const row=(b.dataset.kind==='account'?state.accounts:state.people).find(m=>m.id===b.dataset.id);
    if (!row || !confirm('确认'+(row.active?'停用':'启用')+'“'+row.name+'”'+(b.dataset.kind==='account'?'的工作台登录与身份切换？':'的业务成员资格？'))) return;
    working=true;b.disabled=true;
    try {
      await call(ctx,'members','PUT',{kind:b.dataset.kind,id:row.id,active:!row.active,revision:row.revision});
      if(host.isConnected) {msg.textContent='成员状态已保存';location.reload();}
    } catch(err) {if(host.isConnected) {msg.textContent=err.message;await refresh();}}
    finally {working=false;b.disabled=false;}
  });
  await refresh();
}
export function renderAdminSettings(host,ctx) {
  if (ctx.session.user?.role!=='owner') return;
  renderMembers(host.querySelector('[data-member-settings]'),ctx);
}
