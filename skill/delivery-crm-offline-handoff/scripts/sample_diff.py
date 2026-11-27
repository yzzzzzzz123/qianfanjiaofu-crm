"""Report product-edited fixture rows without including binary attachments or local credentials."""
import base64
import gzip
import hashlib
import json
import sqlite3
from contextlib import closing
from prototype import section

TABLES = ('workspace_projects','workspace_activities','workspace_settings','workspace_member_status',
          'workspace_customer_records','workspace_customer_evidence','workspace_services','workspace_payments',
          'workspace_workhours','workspace_workhour_notes','workspace_workloads','workspace_workload_files',
          'workspace_workload_history','workspace_plan_stages','workspace_plan_removals','workspace_project_closures',
          'workspace_estimates','workspace_record_deletions','minutes_records','workspace_project_minute_links')

def records(raw):
    demo=json.loads(section(raw,'qf-demo'))
    assets=json.loads(section(raw,'qf-assets'))
    encoded=demo.get('savedDatabase') or assets.get('offline/database.gz')
    if not encoded:return {}
    with closing(sqlite3.connect(':memory:')) as db:
        db.deserialize(gzip.decompress(base64.b64decode(encoded.split(',',1)[1],validate=True)))
        db.execute('pragma trusted_schema=off')
        db.execute('pragma query_only=on')
        tables={name for name, in db.execute("select name from sqlite_schema where type='table'")}
        data={}
        for table in TABLES:
            if table not in tables:continue
            columns=db.execute('pragma table_info('+table+')').fetchall()
            keys=[col[1] for col in sorted(columns,key=lambda c:c[5]) if col[5]]
            if not keys:continue
            by_key={}
            for row in db.execute('select * from '+table):
                values={}
                for col,value in zip(columns,row):
                    if isinstance(value,bytes):value={'bytes':len(value),'sha256':hashlib.sha256(value).hexdigest()}
                    values[col[1]]=value
                key=tuple(values[k] for k in keys)
                by_key[key]=values
            data[table]=by_key
        return data

def changes(base,target):
    before=json.loads(section(base,'qf-demo')).get('savedDatabase')
    after=json.loads(section(target,'qf-demo')).get('savedDatabase')
    if before==after:return {}
    original,edited=records(base),records(target)
    result={}
    for table in TABLES:
        old,new=original.get(table,{}),edited.get(table,{})
        entries=[]
        for key in sorted(old.keys()|new.keys(),key=str):
            a,b=old.get(key,{}),new.get(key,{})
            if a==b:continue
            entries.append({'主键':list(key),'操作':'新增' if not a else '删除' if not b else '修改',
                            '字段':{k:{'原值':a.get(k),'目标值':b.get(k)} for k in sorted(a.keys()|b.keys()) if a.get(k)!=b.get(k)}})
        if entries:result[table]=entries
    return result
