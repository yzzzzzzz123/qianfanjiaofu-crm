'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createWorkspaceAuth}=require('./workspace-auth.cjs');
const {getRows}=require('./workspace-admin.cjs');
const {withDb}=require('./workspace-db.cjs');
const {createWorkspaceMinutes}=require('./workspace-minutes.cjs');
const {createMinutesProvider}=require('./minutes-provider.cjs');

function runOnServer(root) {
  return process.platform==='linux' && process.getuid()===45211 && fs.realpathSync(root)==='/srv/qianfanjiaofu-crm' &&
    process.env.NODE_ENV==='production' && process.env.DELIVERY_AUTH_MODE==='dingtalk';
}

function eligible(member,source) {
  const identity=member?.minutesMember;
  return member?.subject===source.subject && identity?.corpId===source.corpId &&
    (!identity.userId || identity.userId===source.userId) &&
    (!identity.unionId || !source.unionId || identity.unionId===source.unionId);
}

async function syncDueSources(minutes,readMembers,{onFailure=()=>{}}={}) {
  const members=new Map(readMembers().map(member=>[member.subject,member]));
  const result={complete:0,continuing:0,skipped:0,failed:0};
  for (const source of minutes.dueSources()) {
    const member=members.get(source.subject);
    if (!eligible(member,source)) continue;
    const actor={...member,minutesMember:{...member.minutesMember,userId:source.userId},
      developerSubject:'delivery-crm-minutes-scheduler',developerName:'服务器定时同步',
      verifyView:db=>readMembers(db).some(current=>eligible(current,source) && current.accessVersion===member.accessVersion)};
    try {
      const {status}=await minutes.syncIncremental(actor,source.id);
      result[status]++;
    } catch (error) {
      result.failed++;
      onFailure(error);
    }
  }
  return result;
}

async function main() {
  const root=path.resolve(__dirname,'..');
  if (!runOnServer(root)) throw new Error('听记自动同步只可由交付 CRM 正式服务器执行');
  const database=path.join(root,'.private','data','delivery.sqlite3');
  const auth=createWorkspaceAuth(root,{readMemberState:()=>withDb(database,false,getRows)});
  if (auth.basePath()!=='/qfjiaofu-crm') throw new Error('交付 CRM 正式入口校验失败');
  const minutes=createWorkspaceMinutes({database,withDb,provider:createMinutesProvider({projectRoot:root})});
  const result=await syncDueSources(minutes,db=>auth.scheduledMinutesMembers(db?getRows(db):undefined),{
    onFailure:error=>console.warn('[minutes] 该来源的增量读取暂未完成',/^[A-Z_]+$/.test(error.code || '')?error.code:'UNKNOWN')
  });
  if (result.complete || result.continuing || result.failed) console.log('[minutes]',JSON.stringify(result));
}

if (require.main===module) main().catch(error=>{
  console.error('[minutes] 定时任务无法运行',error.message);
  process.exitCode=1;
});

module.exports={runOnServer,syncDueSources};
