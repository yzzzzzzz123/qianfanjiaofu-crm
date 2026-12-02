'use strict';

const pages = {
  overview:'交付总览', projects:'项目', workhours:'工时填报', comms:'客户沟通',
  risks:'风险', payments:'回款', ops:'运维', archive:'已关闭项目', settings:'设置',
  activities:'项目跟进', milestones:'阶段计划', team:'团队投入', minutes:'钉钉听记',
  customerIssues:'客户问题与责任'
};
const expiresAfter = 90000;
const idleAfter = 120000;
const statusOrder = {active:0, idle:1, background:2};

function createPresence(now) {
  const tabs = new Map();
  function prune(at) {
    for (const [id,tab] of tabs) {
      if (at - tab.seen >= expiresAfter) tabs.delete(id);
    }
  }
  function touch(sessionHash, body) {
    if (Object.keys(body).some(key=>!['tab_id','page','visible','idle_ms','leave'].includes(key)) ||
        typeof body.tab_id !== 'string' || !/^[A-Za-z0-9-]{16,80}$/.test(body.tab_id) ||
        !Object.hasOwn(pages,body.page) || typeof body.visible !== 'boolean' ||
        !Number.isSafeInteger(body.idle_ms) || body.idle_ms < 0 || body.idle_ms > 86400000 ||
        (body.leave !== undefined && typeof body.leave !== 'boolean')) {
      throw Object.assign(new Error('在线状态参数无效'),{status:400});
    }
    const at = now();
    const id = sessionHash + ':' + body.tab_id;
    prune(at);
    if (body.leave) {
      tabs.delete(id);
      return;
    }
    if (!tabs.has(id)) {
      const own = [...tabs].filter(([,tab])=>tab.sessionHash===sessionHash);
      if (own.length >= 20) tabs.delete(own[0][0]);
      if (tabs.size >= 4096) tabs.delete(tabs.keys().next().value);
    }
    tabs.delete(id);
    tabs.set(id,{sessionHash, page:pages[body.page], visible:body.visible,
      seen:at, activeAt:at-body.idle_ms});
  }
  function drop(sessionHash) {
    for (const [id,tab] of tabs) {
      if (tab.sessionHash === sessionHash) tabs.delete(id);
    }
  }
  function read(resolveMember) {
    const at = now();
    prune(at);
    const sessions = new Map();
    const people = new Map();
    for (const [id,tab] of tabs) {
      if (!sessions.has(tab.sessionHash)) sessions.set(tab.sessionHash,resolveMember(tab.sessionHash));
      const member = sessions.get(tab.sessionHash);
      if (!member) {
        tabs.delete(id);
        continue;
      }
      if (!people.has(member.subject)) people.set(member.subject,{name:member.name,role:member.role,tabs:[]});
      people.get(member.subject).tabs.push(tab);
    }
    const members = [...people.values()].map(({name,role,tabs:memberTabs})=>{
      const visible = memberTabs.filter(tab=>tab.visible);
      const latest = (visible.length ? visible : memberTabs).reduce((best,tab)=>
        tab.activeAt > best.activeAt || tab.activeAt === best.activeAt && tab.seen > best.seen ? tab : best);
      const active = memberTabs.some(tab=>at-tab.activeAt<idleAfter);
      return {name,role,page:latest.page,status:visible.length?(active?'active':'idle'):'background',
        tab_count:memberTabs.length};
    }).sort((a,b)=>statusOrder[a.status]-statusOrder[b.status] || a.name.localeCompare(b.name,'zh-CN'));
    return {members,online_count:members.length, active_count:members.filter(member=>member.status==='active').length,
      updated_at:new Date(at).toISOString()};
  }
  return {touch,drop,read,clear:()=>tabs.clear()};
}

module.exports = {createPresence};
