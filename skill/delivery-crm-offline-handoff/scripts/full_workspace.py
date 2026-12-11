"""Build a portable SQLite fixture and bundle the Git version of the workspace API."""
import base64
import gzip
import hashlib
import json
import posixpath
import re
import sqlite3
import sys
from pathlib import Path

VENDOR = Path(__file__).resolve().parent.parent / 'assets/vendor'
def enc(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'))

def sample(root):
    sys.path.insert(0,str(root/'local'))
    from delivery_db import insert_entities, TABLES
    reference=(root/'preview/index.html').read_text('utf-8')
    match=re.search(r'<script type="application/json" id="offline-demo-data">(.*?)</script>',reference,re.S)
    model=json.loads(match[1])
    if '虚构' not in model['fixture']:raise ValueError('需要仓库内明确标记为虚构的完整链条样例')
    date=model['date']; version=hashlib.sha256(model['fixture'].encode()).hexdigest()
    replies=model['responses']
    def rows(table):return replies['/api/tables/'+TABLES[table]+'/records']['records']
    members={r['fields']['钉钉UnionId']:r['fields']['姓名'] for r in rows('members')}
    def annotate(value):
        if isinstance(value,dict):
            if value.get('unionId') in members:value.setdefault('name',members[value['unionId']])
            for v in value.values():annotate(v)
        elif isinstance(value,list):
            for v in value:annotate(v)
    annotate(replies)
    accounts=[{'id':'owner','name':'示例管理员','role':'owner','memberId':''}]
    for rec in rows('members'):
        f=rec['fields']
        if f['角色']=='项目经理':
            accounts.append({'id':f['钉钉UserId'],'name':f['姓名'],'role':'pm','memberId':rec['recordId']})
    db=sqlite3.connect(':memory:')
    db.execute('pragma application_id=0x514a4643');db.execute('pragma foreign_keys=on')
    for path in sorted((root/'local/migrations').glob('*.sql')):db.executescript(path.read_text('utf-8'))
    db.execute("insert into import_versions(version,as_of,content_sha256,imported_at) values(?,?,?,?)",(version,date,version,date))
    insert_entities(db,version,{**model,'responses':{k:v for k,v in replies.items() if k.startswith('/api/tables/')}})
    # The application's current-import trigger materializes the five closed projects.
    db.execute('insert into current_import values(1,?)',(version,))
    for no,rec in enumerate(rows('projects'),1):
        pid=rec['recordId'];key='/api/projects/'+pid+'/workload';work=replies[key]
        fields=rec['fields']
        db.execute('insert into workspace_projects(id,source_version,start_date,plan_end) values(?,?,?,?) '
                   'on conflict(id) do update set start_date=excluded.start_date,plan_end=excluded.plan_end',
                   (pid,version,fields['开始日期'],fields['计划完成']))
        for entry in [work['baseline'],*work['history']]:
            entry.update(by=entry['actor']['name'],files=entry['attachments'],estimate=entry['total'])
        db.execute('insert into workspace_workloads values(?,?,?,1)',(pid,enc(work['items']),enc(work['baseline'])))
        for entry in sorted(work['history'],key=lambda row:row['at']):
            db.execute('insert into workspace_workload_history(project_id,entry) values(?,?)',(pid,enc(entry)))
        for item in work['attachments']:
            payload=model['attachments'][key+'/attachments/'+item['id']]
            content=base64.b64decode(payload['base64'],validate=True)
            if hashlib.sha256(content).hexdigest()!=item['id']:raise ValueError('样例附件摘要不符')
            db.execute('insert into workspace_workload_files values(?,?,?,?,?)',(pid,item['id'],item['name'],item['mime'],content))
        db.execute('insert into workspace_activities(id,project_id,kind,body,created_at) values(?,?,?,?,?)',
                   ('follow-'+pid,pid,'跟进','已与客户核对阶段交付物，责任人将在下次例会确认排期。',date+'T08:00:00.000Z'))
        if no%4==1:
            issue={'type':'客户未提供资料','description':'待客户提供接口字段字典，已约定下次评审日期。','confirmedOn':date,'link':''}
            db.execute('insert into workspace_customer_records values(?,?,?,?,?,1)',('issue-'+pid,'customerIssues',pid,None,enc(issue)))
            body=('项目 '+rec['fields']['项目名称']+'\n示例确认函：客户确认接口字段字典将在下次评审前提供。').encode()
            db.execute('insert into workspace_customer_evidence values(?,?,?,?,?)',('evidence-'+pid,pid,'示例客户确认函.txt',body,hashlib.sha256(body).hexdigest()))
    people={r['fields']['钉钉UnionId']:r['recordId'] for r in rows('members')}
    for rec in rows('milestones'):
        f=rec['fields']; owners=[people[p['unionId']] for p in f['负责人']]
        db.execute('insert into workspace_plan_stages values(?,?,0,?,?,?,?,?,?,?,1,?)',
                   (rec['recordId'],f['所属项目']['linkedRecordIds'][0],f['里程碑名称'],f['计划开始'],f['计划完成'],
                    enc(owners),f['状态'],f['实际完成'],f['交付物'],date+'T08:00:00.000Z'))
    for actor in accounts[1:]:
        aid=actor['id'];sid='source-'+aid
        db.execute('insert into minutes_sources(id,owner_subject,corp_id,user_id,account_name,organization,credential_ref,flow_id,last_sync_at) values(?,?,?,?,?,?,?,?,?)',
                   (sid,aid,'demo-corp',aid,actor['name'],'离线示例企业','demo-'+aid,'fixture-'+aid,date+'T08:00:00.000Z'))
        for i,title in enumerate(['需求澄清会','交付风险复盘','验收范围确认']):
            db.execute('insert into minutes_records(source_id,external_id,title,date,summary,keywords,todos,url) values(?,?,?,?,?,?,?,?)',
                       (sid,'meeting-'+str(i),actor['name']+' · '+title,date,'双方确认本期交付计划，已列出待补资料和下次演示时间。','交付，客户，验收','安排下轮联调，跟进责任人回复。',''))
        db.execute("update minutes_records set pending_artifacts='[\"todos\"]',todos='' where source_id=? and external_id='meeting-2'",(sid,))
        pid=next(p['recordId'] for p in rows('projects') if any(people[user['unionId']]==actor['memberId'] for user in p['fields']['负责PM']))
        cid='linked-'+sid
        communication={'title':actor['name']+' · 需求澄清会','date':date,'summary':'确认接口范围与下次演示时间。','source':'钉钉听记'}
        db.execute('insert into workspace_customer_records values(?,?,?,?,?,1)',(cid,'comms',pid,None,enc(communication)))
        db.execute('insert into workspace_project_minute_links values(?,?,?,?,?,?,?,?)',
                   (sid,'meeting-0',pid,cid,aid,aid,date+'T08:00:00.000Z',enc(communication)))
    if db.execute('pragma foreign_key_check').fetchone():raise ValueError('样例数据关联有误')
    db.execute('update workspace_projects set created_at=?',(date+'T08:00:00.000Z',))
    db.commit();db.execute('vacuum');blob=db.serialize();db.close()
    schema=hashlib.sha256('\n'.join(p.read_text('utf-8') for p in sorted((root/'local/migrations').glob('*.sql'))).encode()).hexdigest()
    return {'kind':'synthetic-sqlite','schema':schema,'date':date,'accounts':accounts,'counts':model['counts'],
            'projects':{r['recordId']:r['fields']['项目名称'] for r in rows('projects')}},gzip.compress(blob,mtime=0)

def bundle(root):
    modules={}
    def collect(name):
        if name in modules:return
        code=(root/name).read_text('utf-8-sig')
        if name=='workspace/stage-dates.js':
            exports=re.findall(r'^export (?:const|function) (\w+)',code,re.M)
            code=re.sub(r'^export (?=const |function )','',code,flags=re.M)
            code+='\nmodule.exports={'+','.join(exports)+'};'
        modules[name]=code
        for dep in re.findall(r"""require\(['"]([^'"]+)['"]\)""",code):
            if dep.startswith('node:'):
                if dep not in ('node:fs','node:path','node:sqlite','node:crypto'):raise ValueError('需要适配的依赖 '+dep)
                continue
            child=posixpath.normpath(posixpath.join(posixpath.dirname(name),dep))
            if not (root/child).is_file():child+='.js'
            collect(child)
    collect('local/workspace-db.cjs')
    return 'globalThis.deliveryFactories={\n'+',\n'.join(enc(k)+':function(module,exports,require,Buffer){\n'+v+'\n}' for k,v in sorted(modules.items()))+'\n};'

def resources(root):
    demo,db=sample(root)
    assets={}
    def asset(k,t,data):assets[k]='data:'+t+';base64,'+base64.b64encode(data).decode()
    asset('offline/database.gz','application/gzip',db)
    asset('offline/backend.js','text/javascript',bundle(root).encode())
    for name in ('sql-wasm.js','sql-wasm.wasm','sha256.min.js','sql-js-LICENSE.txt','sha256-LICENSE.txt'):
        asset('offline/'+name,'application/wasm' if name.endswith('.wasm') else 'text/javascript' if name.endswith('.js') else 'text/plain',(VENDOR/name).read_bytes())
    asset('offline/engine.js','text/javascript',(VENDOR.parent/'engine.js').read_bytes())
    return demo,assets
