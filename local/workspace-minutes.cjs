'use strict';

const {randomUUID,createHash} = require('node:crypto');
const {minuteVersion}=require('./workspace-minute-links.cjs');
const {minutesWindow,nextMinutesRun}=require('./minutes-schedule.cjs');

const fail = (status,message,code) => Object.assign(new Error(message),{status,code});
const identifier = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const timestamp = () => new Date().toISOString();

function checkView(actor,db) {
  if (actor.verifyView?.(db) === false) throw fail(409,'当前账号已切换或登录已过期，请刷新后重试','VIEW_CHANGED');
}
function memberOf(actor) {
  if (!actor || !['owner','pm'].includes(actor.role) || !identifier(actor.subject) ||
      !identifier(actor.minutesMember?.corpId) || !identifier(actor.minutesMember?.userId)) {
    throw fail(403,'请使用已绑定的业务账号进入个人听记');
  }
  checkView(actor);
  return {...actor.minutesMember,subject:actor.subject,name:actor.name,role:actor.role};
}
function exactInput(body,keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== keys.length || keys.some(key=>!identifier(body[key]))) {
    throw fail(400,'听记请求参数有误');
  }
}
function httpsUrl(value,official=false) {
  if (typeof value !== 'string' || !URL.canParse(value)) return '';
  const url=new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  if (official && !(url.hostname === 'dingtalk.com' || url.hostname.endsWith('.dingtalk.com'))) return '';
  return url.href;
}
function logAction(db,actor,operation,target,count=null) {
  db.prepare(`INSERT INTO minutes_actions
    (operator_subject,operator_name,owner_subject,owner_name,operation,target_id,imported_count)
    VALUES (?,?,?,?,?,?,?)`).run(actor.developerSubject || actor.subject,actor.developerName || actor.name,
    actor.subject,actor.name,operation,target,count);
}
function publicFlow(row) {
  if (!row?.url || row.expires_at <= timestamp()) return null;
  return {flowId:row.flow_id,url:row.url,code:row.user_code || '',expiresAt:row.expires_at,status:'pending'};
}
function matchesMinutesIdentity(identity,member) {
  if (!member || !identifier(identity?.corpId) || !identifier(identity?.userId)) return false;
  if (identity.corpId!==member.corpId) return identifier(member.unionId) && identity.unionId===member.unionId;
  return identity.userId===member.userId && (!identity.unionId || !member.unionId || identity.unionId===member.unionId);
}
function verifyIdentity(identity,member) {
  if (!matchesMinutesIdentity(identity,member)) {
    throw fail(403,'钉钉授权账号与当前业务成员不一致，请使用该成员本人的账号授权');
  }
}
function validatedRecords(batch) {
  if (batch?.complete !== true || !Array.isArray(batch.records)) throw fail(502,'听记列表尚未读取完整，本次未保存');
  const records=new Map();
  for (const row of batch.records) {
    if (!identifier(row?.id) || ['title','date','summary','keywords','todos','url']
      .some(key=>row[key] != null && typeof row[key] !== 'string')) throw fail(502,'钉钉返回了无法识别的听记记录');
    const pending=['summary','keywords','todos'].filter(key=>row[key]===null);
    const record=[row.id,row.title || '未命名听记',row.date || '',row.summary || '',row.keywords || '',
      row.todos || '',httpsUrl(row.url),JSON.stringify(pending)];
    const existing=records.get(row.id);
    if (existing && existing.some((v,i)=>v!==record[i])) throw fail(502,'同一条听记返回了不同内容，本次未保存');
    records.set(row.id,record);
  }
  return records;
}

function saveRecords(db,sourceId,records,checkedAt) {
  const save=db.prepare(`INSERT INTO minutes_records(source_id,external_id,title,date,summary,keywords,todos,url,pending_artifacts,artifact_checked_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM workspace_record_deletions
      WHERE kind='minutes' AND record_id=json_array(?,?) AND source_scope='')
    ON CONFLICT(source_id,external_id) DO UPDATE SET title=excluded.title,date=excluded.date,
    summary=CASE WHEN 'summary' IN(SELECT value FROM json_each(excluded.pending_artifacts)) THEN minutes_records.summary ELSE excluded.summary END,
    keywords=CASE WHEN 'keywords' IN(SELECT value FROM json_each(excluded.pending_artifacts)) THEN minutes_records.keywords ELSE excluded.keywords END,
    todos=CASE WHEN 'todos' IN(SELECT value FROM json_each(excluded.pending_artifacts)) THEN minutes_records.todos ELSE excluded.todos END,
    url=excluded.url,pending_artifacts=excluded.pending_artifacts,artifact_checked_at=excluded.artifact_checked_at`);
  let count=0,pendingCount=0;
  for (const row of records.values()) {
    if (!save.run(sourceId,...row,checkedAt,sourceId,row[0]).changes) continue;
    count++;
    if (row.at(-1)!=='[]') pendingCount++;
  }
  return {count,pendingCount};
}

function storedArtifacts(db,sourceId,ids,retryOlder) {
  const columns='external_id AS id,title,date,summary,keywords,todos,url,pending_artifacts AS pendingArtifacts';
  const selected=JSON.stringify(ids);
  const rows=db.prepare(`SELECT ${columns} FROM minutes_records WHERE source_id=? AND external_id IN (SELECT value FROM json_each(?))`)
    .all(sourceId,selected);
  const pending=retryOlder?db.prepare(`SELECT ${columns} FROM minutes_records WHERE source_id=? AND pending_artifacts<>'[]'
    AND external_id NOT IN (SELECT value FROM json_each(?)) ORDER BY artifact_checked_at,external_id LIMIT 10`).all(sourceId,selected):[];
  for (const row of [...rows,...pending]) row.pendingArtifacts=JSON.parse(row.pendingArtifacts);
  const excluded=new Set(db.prepare(`SELECT candidate.value AS id FROM json_each(?) candidate
    WHERE EXISTS(SELECT 1 FROM workspace_record_deletions WHERE kind='minutes'
      AND record_id=json_array(?,candidate.value) AND source_scope='')`).all(selected,sourceId).map(row=>row.id));
  return {existing:new Map(rows.map(row=>[row.id,row])),pending,excluded};
}

function createWorkspaceMinutes({database,withDb,provider,now=Date.now}) {
  const readDb=fn=>withDb(database,false,fn);
  const writeDb=fn=>withDb(database,true,fn);
  const busy=new Set();
  const flowFor=(db,id)=>db.prepare('SELECT * FROM minutes_authorizations WHERE owner_subject=?').get(id);
  const sourceFor=(db,member,id)=>{
    const source=db.prepare('SELECT * FROM minutes_sources WHERE owner_subject=? AND id=?').get(member.subject,id);
    if (!source) throw fail(404,'当前业务账号没有该听记来源');
    return source;
  };
  async function change(actor,fn) {
    const member=memberOf(actor);
    if (member.role !== 'pm') throw fail(403,'管理员直接查看所有成员的听记，无需连接个人听记账号');
    if (busy.has(member.subject)) throw fail(409,'这个账号正在处理听记请求，请稍后重试');
    busy.add(member.subject);
    try {return await fn(member);} finally {busy.delete(member.subject);}
  }
  async function retireCredentials(member) {
    const refs=readDb(db=>db.prepare('SELECT credential_ref FROM minutes_retired_credentials WHERE owner_subject=?')
      .all(member.subject));
    for (const row of refs) {
      await provider.release({credentialRef:row.credential_ref,member});
      writeDb(db=>db.prepare('DELETE FROM minutes_retired_credentials WHERE owner_subject=? AND credential_ref=?')
        .run(member.subject,row.credential_ref));
    }
  }
  function retire(db,member,ref) {
    if (ref) db.prepare('INSERT OR IGNORE INTO minutes_retired_credentials VALUES (?,?)').run(ref,member.subject);
  }
  function removeFlow(db,member,flowId) {
    return db.prepare('DELETE FROM minutes_authorizations WHERE owner_subject=? AND flow_id=?').run(member.subject,flowId).changes;
  }
  function retireFlow(db,member,flowId) {
    if (!removeFlow(db,member,flowId)) return false;
    retire(db,member,flowId);
    return true;
  }
  async function cleanFlow(member,flowId) {
    await provider.cancel({flowId,member});
    writeDb(db=>db.prepare('DELETE FROM minutes_retired_credentials WHERE owner_subject=? AND credential_ref=?')
      .run(member.subject,flowId));
  }
  function visibleMembers(actor,member) {
    const me={id:member.subject,name:member.name,role:member.role};
    const people=new Map([[member.subject,me]]);
    if (member.role === 'owner') for (const m of actor.minutesMembers || []) {
      if (m.role !== 'developer' && identifier(m.subject) && m.enabled !== false && m.subject !== member.subject) {
        people.set(m.subject,{id:m.subject,name:m.name,role:m.role || 'pm'});
      }
    }
    return people;
  }
  function read(actor,{owner=''}={},visibleCommunications) {
    const member=memberOf(actor);
    const people=visibleMembers(actor,member);
    if (owner && !people.has(owner)) throw fail(403,'仅能查看授权业务成员的听记');
    const visible=JSON.stringify([...people.keys()]);
    const filtered=owner ? JSON.stringify([owner]) : visible;
    return readDb(db=>{
      const sources=db.prepare(`SELECT id,owner_subject AS ownerId,account_name AS accountName,organization,
        last_sync_at AS lastSyncAt,CASE WHEN credential_ref IS NULL THEN 'disconnected' ELSE 'connected' END AS status
        FROM minutes_sources WHERE owner_subject IN(SELECT value FROM json_each(?)) ORDER BY account_name,id`).all(visible);
      const records=db.prepare(`SELECT r.external_id AS id,s.id AS sourceId,s.owner_subject AS ownerId,
        r.title,r.date,r.summary,r.keywords,r.todos,r.url,r.pending_artifacts AS pendingArtifacts,l.communication_id AS linkedId FROM minutes_records r JOIN minutes_sources s ON s.id=r.source_id
        LEFT JOIN workspace_project_minute_links l ON l.source_id=r.source_id AND l.external_id=r.external_id
        WHERE s.owner_subject IN(SELECT value FROM json_each(?)) ORDER BY r.date DESC,s.id,r.external_id`).all(filtered);
      for (const row of [...sources,...records]) row.ownerName=people.get(row.ownerId).name;
      const canOpen=visibleCommunications && records.some(r=>r.linkedId)?visibleCommunications(db):null;
      for(const record of records){
        record.pendingArtifacts=JSON.parse(record.pendingArtifacts);
        record.linked=Boolean(record.linkedId);
        if(record.linkedId && canOpen?.has(record.linkedId)) record.communicationId=record.linkedId;
        delete record.linkedId;
        if (!record.linked) {
          record.deleteVersion=minuteVersion(record);
          if (record.ownerId===member.subject) record.recordVersion=record.deleteVersion;
        }
      }
      return {member:people.get(member.subject),members:[...people.values()],sources,records,
        pending:member.role === 'pm' ? publicFlow(flowFor(db,member.subject)) : null};
    });
  }
  function remove(actor,body) {
    const member=memberOf(actor);
    const {confirmed,...target}=body || {};
    exactInput(target,['sourceId','recordId','recordVersion']);
    const {sourceId,recordId,recordVersion}=target;
    if (confirmed!==true || sourceId.length>200 || recordId.length>200 || !/^[a-f0-9]{64}$/.test(recordVersion)) {
      throw fail(400,'请核对这条听记后确认删除');
    }
    const people=visibleMembers(actor,member);
    return writeDb(db=>{
      checkView(actor,db);
      const source=db.prepare('SELECT owner_subject FROM minutes_sources WHERE id=?').get(sourceId);
      if (!source || !people.has(source.owner_subject)) throw fail(404,'当前业务账号中找不到这条听记');
      const prior=db.prepare(`SELECT snapshot FROM workspace_record_deletions
        WHERE kind='minutes' AND record_id=json_array(?,?) AND source_scope=''`).get(sourceId,recordId);
      const row=prior?JSON.parse(prior.snapshot):db.prepare('SELECT * FROM minutes_records WHERE source_id=? AND external_id=?')
        .get(sourceId,recordId);
      if (!row) throw fail(404,'当前业务账号中找不到这条听记');
      if (!prior && db.prepare('SELECT 1 FROM workspace_project_minute_links WHERE source_id=? AND external_id=?').get(sourceId,recordId)) {
        throw fail(409,'此听记已关联项目沟通，请保留来源记录');
      }
      if (minuteVersion(row)!==recordVersion) throw fail(409,'听记内容已更新，请重新核对后再删除');
      if (!prior) {
        db.prepare(`INSERT INTO workspace_record_deletions(kind,record_id,source_scope,import_version,revision,
          operator_subject,acting_subject,snapshot) VALUES('minutes',json_array(?,?),'',
            coalesce((SELECT version FROM current_import WHERE singleton=1),''),0,?,?,?)`)
          .run(sourceId,recordId,actor.developerSubject || member.subject,member.subject,JSON.stringify(row));
        db.prepare('DELETE FROM minutes_records WHERE source_id=? AND external_id=?').run(sourceId,recordId);
      }
      return {sourceId,recordId,deleted:true};
    });
  }
  function begin(actor,body={}) {
    exactInput(body,[]);
    return change(actor,async member=>{
      await retireCredentials(member);
      checkView(actor);
      const flowId=randomUUID();
      const prior=writeDb(db=>{
        const old=flowFor(db,member.subject);
        if (old && old.expires_at>timestamp()) {
          if (!old.url) throw fail(409,'正在准备钉钉授权，请稍后重试');
          return old;
        }
        if (old) retireFlow(db,member,old.flow_id);
        db.prepare('INSERT INTO minutes_authorizations(owner_subject,flow_id,expires_at) VALUES (?,?,?)')
          .run(member.subject,flowId,new Date(Date.now()+120000).toISOString());
        return old;
      });
      if (publicFlow(prior)) return {status:'pending',pending:publicFlow(prior)};
      try {
        if (prior) await cleanFlow(member,prior.flow_id);
        const offer=await provider.begin({flowId,member});
        const url=httpsUrl(offer?.url,true), expires=Date.parse(offer?.expiresAt);
        if (!url || !Number.isFinite(expires) || expires<=Date.now()) throw fail(502,'钉钉未返回有效的授权链接');
        const expiresAt=new Date(expires).toISOString();
        const pending=writeDb(db=>{
          checkView(actor);
          const update=db.prepare(`UPDATE minutes_authorizations SET url=?,user_code=?,expires_at=?
            WHERE owner_subject=? AND flow_id=?`).run(url,offer.code || '',expiresAt,member.subject,flowId);
          if (!update.changes) throw fail(409,'授权请求已变更，请刷新后重试');
          logAction(db,actor,'authorize',flowId);
          return publicFlow(flowFor(db,member.subject));
        });
        return {status:'pending',pending};
      } catch (err) {
        const retired=writeDb(db=>retireFlow(db,member,flowId));
        if (retired) await cleanFlow(member,flowId).catch(()=>{});
        throw err;
      }
    });
  }
  function poll(actor,body) {
    exactInput(body,['flowId']);
    const {flowId}=body;
    return change(actor,async member=>{
      const prior=readDb(db=>db.prepare('SELECT id FROM minutes_sources WHERE owner_subject=? AND flow_id=? AND credential_ref IS NOT NULL')
        .get(member.subject,flowId));
      if (prior) return {status:'connected',pending:null,sourceId:prior.id};
      const flow=readDb(db=>flowFor(db,member.subject));
      if (flow?.flow_id !== flowId) throw fail(404,'找不到此账号的授权请求');
      const pending=publicFlow(flow);
      if (!pending) {
        const retired=writeDb(db=>retireFlow(db,member,flowId));
        if (retired) await cleanFlow(member,flowId);
        throw fail(410,'钉钉授权链接已过期，请重新发起');
      }
      let verified;
      try {
        verified=await provider.poll({flowId,member});
        checkView(actor);
        if (!verified) return {status:'pending',pending};
        verifyIdentity(verified.identity,member);
        if (!identifier(verified.credentialRef)) throw fail(502,'钉钉授权凭证未就绪');
        const id=writeDb(db=>{
          const already=db.prepare('SELECT id FROM minutes_sources WHERE owner_subject=? AND flow_id=? AND credential_ref IS NOT NULL')
            .get(member.subject,flowId);
          if (already) return already.id;
          if (!removeFlow(db,member,flowId)) throw fail(409,'授权请求已结束，请刷新');
          if (flow.expires_at <= timestamp()) throw fail(410,'钉钉授权链接已过期，请重新发起');
          const {identity,credentialRef}=verified;
          const old=db.prepare('SELECT * FROM minutes_sources WHERE corp_id=? AND user_id=?').get(identity.corpId,identity.userId);
          if (old && old.owner_subject!==member.subject) throw fail(409,'这个钉钉听记账号已绑定其他业务成员');
          const connected=db.prepare('SELECT 1 FROM minutes_sources WHERE owner_subject=? AND corp_id=? AND credential_ref IS NOT NULL')
            .get(member.subject,identity.corpId);
          if (connected) throw fail(400,'该组织已连接，请在钉钉授权页选择另一个组织','MINUTES_ORG_CONNECTED');
          const id=old?.id || randomUUID();
          db.prepare(`INSERT INTO minutes_sources(id,owner_subject,corp_id,user_id,union_id,account_name,organization,credential_ref,flow_id)
            VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET union_id=excluded.union_id,account_name=excluded.account_name,
            organization=excluded.organization,credential_ref=excluded.credential_ref,flow_id=excluded.flow_id,revision=revision+1`)
            .run(id,member.subject,identity.corpId,identity.userId,identity.unionId || null,identity.name || member.name,
              identity.organization || '',credentialRef,flowId);
          if (old?.credential_ref !== credentialRef) retire(db,member,old?.credential_ref);
          logAction(db,actor,'connect',id);
          return id;
        });
        // A saved connection is usable even if cleanup of the replaced directory must be retried.
        await retireCredentials(member).catch(()=>{});
        return {status:'connected',pending:null,sourceId:id};
      } catch (err) {
        if (verified || [400,401,403,404,410].includes(err.status)) {
          const removed=writeDb(db=>retireFlow(db,member,flowId));
          if (removed) await cleanFlow(member,flowId).catch(()=>{});
        }
        throw err;
      }
    });
  }
  function cancel(actor,body) {
    exactInput(body,['flowId']);
    return change(actor,async member=>{
      writeDb(db=>{
        if (!retireFlow(db,member,body.flowId)) throw fail(404,'找不到此账号的授权请求');
        logAction(db,actor,'cancel',body.flowId);
      });
      await cleanFlow(member,body.flowId);
      return {status:'cancelled',pending:null};
    });
  }
  function sync(actor,body) {
    exactInput(body,['sourceId']);
    return change(actor,async member=>{
      const source=readDb(db=>sourceFor(db,member,body.sourceId));
      if (!source.credential_ref) throw fail(409,'此听记账号已断开，请重新连接');
      const identity={corpId:source.corp_id,userId:source.user_id,unionId:source.union_id,name:source.account_name};
      verifyIdentity(identity,member);
      let batch;
      try {
        batch=await provider.read({credentialRef:source.credential_ref,identity,member,sourceId:source.id});
      } catch (error) {
        if (['MINUTES_AUTH_EXPIRED','MINUTES_ACCOUNT_MISMATCH'].includes(error.code)) {
          checkView(actor);
          writeDb(db=>{
            const result=db.prepare(`UPDATE minutes_sources SET credential_ref=NULL,revision=revision+1
              WHERE id=? AND owner_subject=? AND credential_ref=?`).run(source.id,member.subject,source.credential_ref);
            if (result.changes) {
              retire(db,member,source.credential_ref);
              logAction(db,actor,'disconnect',source.id);
            }
          });
          await retireCredentials(member).catch(()=>{});
        }
        throw error;
      }
      const records=validatedRecords(batch);
      return writeDb(db=>{
        checkView(actor);
        const changed=db.prepare(`UPDATE minutes_sources SET revision=revision+1,last_sync_at=?
          WHERE id=? AND owner_subject=? AND revision=? AND credential_ref=?`)
          .run(timestamp(),source.id,member.subject,source.revision,source.credential_ref);
        if (!changed.changes) throw fail(409,'此听记账号已更新或断开，请刷新');
        const {count,pendingCount}=saveRecords(db,source.id,records,timestamp());
        logAction(db,actor,'sync',source.id,count);
        return {count,sourceId:source.id,...(pendingCount>0 && {pendingCount})};
      });
    });
  }
  function dueSources() {
    return readDb(db=>db.prepare(`SELECT s.id,s.owner_subject AS subject,s.corp_id AS corpId,s.user_id AS userId,
      s.union_id AS unionId FROM minutes_sources s LEFT JOIN minutes_sync_progress p ON p.source_id=s.id
      WHERE s.credential_ref IS NOT NULL AND (p.flow_id IS NULL OR p.flow_id<>s.flow_id OR p.next_run_at<=?)
      ORDER BY p.next_run_at,s.id`).all(new Date(now()).toISOString()));
  }
  function syncIncremental(actor,sourceId) {
    return change(actor,async member=>{
      const started=new Date(now()).toISOString();
      const {source,state,identity}=writeDb(db=>{
        checkView(actor,db);
        const source=sourceFor(db,member,sourceId);
        const identity={corpId:source.corp_id,userId:source.user_id,unionId:source.union_id,name:source.account_name};
        verifyIdentity(identity,member);
        if (!source.credential_ref) return {};
        const saved=db.prepare('SELECT * FROM minutes_sync_progress WHERE source_id=?').get(source.id);
        if (saved?.flow_id===source.flow_id && saved.next_run_at>started) return {};
        if (saved?.flow_id===source.flow_id && saved.window_end) return {source,identity,state:saved};
        const {from,to}=minutesWindow(saved?.synced_until || source.last_sync_at,Date.parse(started));
        const state={window_start:from,window_end:to,cursor:'',visited_cursors:'[]',failure_count:0};
        db.prepare(`INSERT INTO minutes_sync_progress(source_id,flow_id,window_start,window_end) VALUES (?,?,?,?)
          ON CONFLICT(source_id) DO UPDATE SET flow_id=excluded.flow_id,window_start=excluded.window_start,
          window_end=excluded.window_end,cursor='',visited_cursors='[]',scanned_count=0,failure_count=0,next_run_at=''`)
          .run(source.id,source.flow_id,from,to);
        return {source,state,identity};
      });
      if (!source) return {status:'skipped'};
      function advanceSource(db,completedAt=null) {
        checkView(actor,db);
        const updated=db.prepare(`UPDATE minutes_sources SET revision=revision+1,last_sync_at=COALESCE(?,last_sync_at)
          WHERE id=? AND owner_subject=? AND revision=? AND credential_ref=?`)
          .run(completedAt,source.id,member.subject,source.revision,source.credential_ref);
        if (!updated.changes) throw fail(409,'听记账号或同步进度已更新','MINUTES_SOURCE_CHANGED');
      }
      try {
        const batch=await provider.readIncremental({credentialRef:source.credential_ref,identity,member,
          cursor:state.cursor,from:state.window_start,to:state.window_end,
          loadRecords:ids=>readDb(db=>storedArtifacts(db,source.id,ids,!state.cursor))});
        const records=validatedRecords(batch);
        if (typeof batch.next!=='string') throw fail(502,'听记分页状态无效','MINUTES_CURSOR');
        const history=JSON.parse(state.visited_cursors);
        if (batch.next) {
          const fingerprint=createHash('sha256').update(batch.next).digest('hex');
          if (history.includes(fingerprint)) throw fail(502,'听记分页游标重复','MINUTES_CURSOR');
          history.push(fingerprint);
        }
        return writeDb(db=>{
          const finished=now(),at=new Date(finished).toISOString();
          advanceSource(db,batch.next?null:at);
          const {count}=saveRecords(db,source.id,records,at);
          if (batch.next) {
            db.prepare(`UPDATE minutes_sync_progress SET cursor=?,visited_cursors=?,scanned_count=scanned_count+?,failure_count=0,next_run_at=''
              WHERE source_id=?`).run(batch.next,JSON.stringify(history),count,source.id);
            return {status:'continuing',count};
          }
          db.prepare(`UPDATE minutes_sync_progress SET synced_until=window_end,window_start=NULL,window_end=NULL,cursor='',
            visited_cursors='[]',scanned_count=0,failure_count=0,next_run_at=? WHERE source_id=?`)
            .run(nextMinutesRun(finished),source.id);
          logAction(db,actor,'sync',source.id,(state.scanned_count || 0)+count);
          return {status:'complete',count};
        });
      } catch (error) {
        if (['VIEW_CHANGED','MINUTES_SOURCE_CHANGED'].includes(error.code)) throw error;
        if (['MINUTES_AUTH_EXPIRED','MINUTES_ACCOUNT_MISMATCH'].includes(error.code)) {
          writeDb(db=>{
            advanceSource(db);
            db.prepare('UPDATE minutes_sources SET credential_ref=NULL WHERE id=?').run(source.id);
            retire(db,member,source.credential_ref);
            logAction(db,actor,'disconnect',source.id);
          });
          await retireCredentials(member).catch(()=>{});
          throw error;
        }
        const count=state.failure_count+1,restart=state.cursor && count%3===0;
        writeDb(db=>{
          advanceSource(db);
          db.prepare(`UPDATE minutes_sync_progress SET failure_count=?,next_run_at=?,cursor=?,visited_cursors=?,scanned_count=?
            WHERE source_id=?`).run(count,nextMinutesRun(now(),count),restart?'':state.cursor,
            restart?'[]':state.visited_cursors,restart?0:state.scanned_count || 0,source.id);
        });
        throw error;
      }
    });
  }
  function disconnect(actor,body) {
    exactInput(body,['sourceId']);
    return change(actor,async member=>{
      writeDb(db=>{
        const source=sourceFor(db,member,body.sourceId);
        if (!source.credential_ref) return;
        retire(db,member,source.credential_ref);
        db.prepare('UPDATE minutes_sources SET credential_ref=NULL,revision=revision+1 WHERE id=?').run(source.id);
        logAction(db,actor,'disconnect',source.id);
      });
      await retireCredentials(member);
      return {status:'disconnected',sourceId:body.sourceId};
    });
  }
  return {read,remove,begin,poll,cancel,sync,disconnect,dueSources,syncIncremental};
}

module.exports={createWorkspaceMinutes,memberOf,verifyIdentity,matchesMinutesIdentity};
