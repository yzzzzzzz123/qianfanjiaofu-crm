"""Fetch GitHub main, inspect an edited prototype, and deliver HTML plus an implementation guide."""
import argparse
import datetime
import difflib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
from prototype import (PROJECT, REPO, SITE, PAGE, SECTIONS, CAPSULE, blocks, join, make, outline,
                       section, sha, unwrap, wrap)

def git(repo,*args,input=None):
    result=subprocess.run(['git','-C',str(repo),*args],input=input,capture_output=True)
    if result.returncode:raise ValueError(result.stderr.decode('utf-8','replace').strip() or 'Git 命令失败')
    return result.stdout

def github(repo):
    remote=git(repo,'remote','get-url','origin').decode().strip().removesuffix('.git')
    if remote not in (REPO,REPO.replace('https://github.com/','git@github.com:')):
        raise ValueError('需要千帆交付 CRM 的 GitHub 克隆；origin 与目标不符。')
    args=['fetch','--no-tags','origin','refs/heads/main']
    try:git(repo,*args)
    except ValueError:
        if os.name!='nt' or remote.startswith('git@'):raise
        git(repo,'-c','http.sslBackend=openssl','-c','http.version=HTTP/1.1',*args)
    return git(repo,'rev-parse','FETCH_HEAD^{commit}').decode().strip()

def render_from_git(repo,rev,temp,sample_time=None):
    target=temp/rev
    if not target.exists():
        target.mkdir()
        blob=git(repo,'archive',rev,'workspace','local','app')
        with tarfile.open(fileobj=io.BytesIO(blob)) as archive:
            if any(not (item.isfile() or item.isdir()) for item in archive):raise ValueError('源码归档包含链接')
            archive.extractall(target,filter='data')
    sample_time=sample_time or git(repo,'show','-s','--format=%cI',rev).decode().strip()
    return make(target,rev,temp,sample_time)

def merge(name,base,product,upstream,temp):
    if base==upstream or product==upstream:return product
    if base==product:return upstream
    if None not in (base,product,upstream):
        paths=[]
        for i,body in enumerate((product,base,upstream)):
            path=temp/('merge-'+str(i));path.write_bytes(body.encode());paths.append(str(path))
        p=subprocess.run(['git','merge-file','-p',*paths],capture_output=True)
        if p.returncode==0:return p.stdout.decode()
    raise ValueError('双方修改冲突：'+name+'。对照旧 Git 提交、产品原型和当前 main 合并该处后重试，输入文件保持可用。')

def rebase(edited,original,remote,temp):
    old,local,up=map(blocks,(original,edited,remote))
    result={}
    for name in sorted(old.keys()|local.keys()|up.keys()):
        value=merge(name,old.get(name),local.get(name),up.get(name),temp)
        if value is not None:result[name]=value
    outer=merge('原型公共外壳',outline(original),outline(edited),outline(remote),temp)
    sections={}
    for key in ('qf-demo','qf-assets'):
        values=[section(source,key) for source in (original,edited,remote)]
        if len(set(values))==3:
            formatted=[json.dumps(json.loads(v),ensure_ascii=False,sort_keys=True,indent=2) for v in values]
            sections[key]=json.dumps(json.loads(merge(key,*formatted,temp)),ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
        else:
            sections[key]=merge(key,*values,temp)
    sections['qf-meta']=section(remote,'qf-meta')
    return join(outer,result,sections)

def snapshot(repo,rev,names):
    result={}
    for name in names:
        data=subprocess.run(['git','-C',str(repo),'show',rev+':'+name],capture_output=True)
        if data.returncode==0:result[name]=data.stdout.decode('utf-8-sig').replace('\r\n','\n')
    return result

def evidence(base,target,temp):
    paths=sorted(k for k in base.keys()|target.keys() if base.get(k)!=target.get(k))
    if not paths:return [],''
    repo=temp/'patch-test';repo.mkdir()
    git(repo,'init','-q')
    def tree(files):
        git(repo,'read-tree','--empty')
        for name in paths:
            path=repo/name
            if name in files:
                path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(files[name].encode())
                git(repo,'-c','core.autocrlf=false','add','-f','--',name)
            elif path.exists():path.unlink()
        return git(repo,'write-tree').decode().strip()
    before=tree(base);after=tree(target)
    patch=git(repo,'-c','core.quotePath=false','diff','--no-ext-diff','--no-renames','--full-index','--binary',before,after)
    git(repo,'read-tree',before)
    git(repo,'apply','--cached','--whitespace=nowarn','-',input=patch)
    if git(repo,'write-tree').decode().strip()!=after:raise ValueError('源码补丁回放校验失败')
    return paths,patch.decode()

def fenced(language,body):
    fence=chr(96)*max(3,1+max((len(x) for x in re.findall(r'\x60+',body)),default=0))
    return fence+language+'\n'+body+('' if body.endswith('\n') else '\n')+fence

def write_pair(output,html_bytes,guide):
    output.mkdir(parents=True,exist_ok=True)
    outputs={PAGE:html_bytes}
    if guide is not None:outputs['需求变更对齐清单.md']=guide.encode()
    # Refuse to mix files from different exports. Identical artifacts are reusable.
    for name,body in outputs.items():
        path=output/name
        if path.exists() and path.read_bytes()!=body:raise ValueError('交付目录已有其他版本，请选用新目录：'+str(path))
    for name,body in outputs.items():
        path=output/name
        if not path.exists():path.write_bytes(body)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('mode',choices=['seed','inspect','export'])
    p.add_argument('--repo',type=Path,required=True,help='千帆交付 CRM 的本地 GitHub 克隆')
    p.add_argument('--html',type=Path)
    p.add_argument('--original-html',type=Path,help='产品工具完全改写单文件时，提供同批原始 HTML')
    p.add_argument('--out',type=Path)
    p.add_argument('--requirements',type=Path,help='Agent 依据已核实差异撰写的 REQ 条目与实际验收记录，UTF-8')
    p.add_argument('--expected-main',help='导出时校验 inspect 回报的 GitHub main 提交')
    p.add_argument('--scratch',type=Path,help='工作区外的临时目录')
    args=p.parse_args()
    repo=args.repo.resolve()
    revision=github(repo)
    if args.expected_main and revision!=args.expected_main:
        raise ValueError('GitHub main 已更新为 '+revision+'，请重新检查差异和需求正文。')
    if args.mode!='seed' and not args.html:p.error('需要 --html')
    if args.mode!='inspect' and not args.out:p.error('需要 --out')
    if args.scratch:args.scratch.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.scratch) as directory:
        temp=Path(directory)
        if args.mode=='seed':
            original=render_from_git(repo,revision,temp)
            write_pair(args.out,wrap(original,original).encode(),None)
            print('基准原型 '+revision);return
        given=args.html.read_bytes()
        supplied=given.decode('utf-8-sig').replace('\r\n','\n')
        standalone=not CAPSULE.search(supplied)
        if standalone:
            if not args.original_html:p.error('修改稿已重写文件结构，请用 --original-html 指向同批的原始 HTML。')
            _,original=unwrap(args.original_html.read_text('utf-8-sig'))
            edited=original
        else:
            edited,original=unwrap(supplied)
        meta=json.loads(section(original,'qf-meta'))
        if meta['project']!=PROJECT or meta['repository']!=REPO or meta['site']!=SITE:
            raise ValueError('原型与千帆交付 CRM 不匹配')
        if section(edited,'qf-meta')!=section(original,'qf-meta'):raise ValueError('原型标识或记录的基线被改动，请恢复标识后重试。')
        old=meta['baseline']
        if not re.fullmatch('[0-9a-f]{40}',old):raise ValueError('缺少原始 Git 提交')
        git(repo,'merge-base','--is-ancestor',old,revision)
        initial=blocks(original)
        if initial!=snapshot(repo,old,initial):
            raise ValueError('内嵌原始源码与原型记录的 Git 提交不符')
        if revision==old:
            remote=original;current=edited;html_bytes=given
        else:
            remote=render_from_git(repo,revision,temp,meta['snapshotDate']+'T12:00:00+08:00')
            fixture_inputs=['app','local','skill/delivery-crm-offline-handoff/scripts/capture.cjs']
            changed=git(repo,'diff','--name-only',old,revision,'--',*fixture_inputs).decode().splitlines()
            # Adding the exporter to an existing application did not change the captured business views.
            capture='skill/delivery-crm-offline-handoff/scripts/capture.cjs'
            if changed==[capture] and not git(repo,'ls-tree','--name-only',old,'--',capture):changed=[]
            if not changed:
                from prototype import section_regex
                remote=section_regex('qf-demo').sub(lambda m:m[1]+section(original,'qf-demo')+m[3],remote)
            current=rebase(edited,original,remote,temp)
            html_bytes=wrap(current,remote).encode()
        target=blocks(current);known=blocks(remote)
        base=snapshot(repo,revision,known.keys()|target.keys())
        # A source not included in the prototype is not a deletion.
        for key in list(base):
            if key not in target and key not in known:del base[key]
        paths,patch=evidence(base,target,temp)
        extra=list(difflib.unified_diff(outline(remote).splitlines(True),outline(current).splitlines(True),
                                       fromfile='GitHub原型外壳',tofile='产品原型外壳'))
        auxiliary=[k for k in ('qf-demo','qf-assets') if section(remote,k)!=section(current,k)]
        if standalone:
            html_bytes=given
            auxiliary.append('整页重写，待映射到工作台；以随附页面及逐项 REQ 为准')
        has_changes=bool(paths or extra or auxiliary)
        print(json.dumps({'github_main':revision,'prototype_base':old,'source_paths':paths,'prototype_shell_changed':bool(extra),
                          'changed_data_or_assets':auxiliary,'html_sha256':sha(html_bytes)},ensure_ascii=False))
        if args.mode=='inspect':
            if args.out:
                args.out.mkdir(parents=True,exist_ok=True)
                (args.out/'源码差异.patch').write_bytes(patch.encode())
                (args.out/'原型外壳差异.patch').write_text(''.join(extra),'utf-8')
                if standalone:
                    (args.out/'整页重写说明.txt').write_text('原始 Git '+old+'；已取回 main '+revision+'。修改稿已整体重写，按页面操作流程对照同批原始 HTML。', 'utf-8')
            return
        if has_changes and not args.requirements:p.error('先按 Skill 阅读实际差异并撰写 --requirements，再导出交付对。')
        narrative=args.requirements.read_text('utf-8-sig') if args.requirements else '未检测到相对 GitHub main 的产品改动，本轮无需实施或发布。'
        if has_changes and not re.search(r'^### REQ-\d+\b',narrative,re.M):p.error('需求说明应含 ### REQ-001 等逐项业务需求。')
        rows=['| 编号 | 状态 | 相对仓库路径 | 目标文件 SHA-256（UTF-8/LF） |','| --- | --- | --- | --- |']
        for i,name in enumerate(paths,1):
            status='新增' if name not in base else '删除' if name not in target else '修改'
            rows.append('| CHG-%03d | %s | %s | %s |'%(i,status,name,sha(target[name].encode()) if name in target else '删除'))
        when=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
        parts=['# 千帆交付 CRM 需求变更对齐清单','## 给本地实施 Agent 的任务',
            '先读取本清单和同批 HTML，在本地交付 CRM 源码落实逐项需求与测试。通过后使用本项目 skill/sync-local-to-server 发布至 '+SITE+'。线上功能、权限和数据保留验收通过后，再把已上线源码同步到 '+REPO+' 的 main，回读提交与文件树。没有产品差异时只记录核对结果。',
            '## 比对依据',
            '| 项目 | 实际值 |\n| --- | --- |\n| GitHub 仓库 | '+REPO+' |\n| 导出时实际取得的 main | '+revision+' |\n| 同事开始修改时的基线 | '+old+' |\n| 导出时间（UTC） | '+when+' |\n| 离线 HTML | '+PAGE+' |\n| HTML SHA-256 | '+sha(html_bytes)+' |\n| 页面入口与身份 | workspace/index.html，虚构管理员与项目经理样例 |',
            '## 逐项业务需求与验收',narrative.strip(),'## 文件差异与复现', '\n'.join(rows) if paths else '当前没有可直接映射到仓库前端文件的修改。']
        if patch:parts+=['补丁相对上方 GitHub main 生成。已在隔离 Git 索引回放，结果文件树与目标一致。',fenced('diff',patch)]
        for name in paths:
            if name not in base and name in target:parts+=['### 新增文件 '+name,fenced('text',target[name])]
        if extra:parts+=['### 单文件原型外壳差异','以下是原型层变更，实施 Agent 按需求映射回工作台。',fenced('diff',''.join(extra))]
        if standalone:parts+=['### 整页重写','随附 HTML 按产品同事提供的原字节交付。原型结构已重新设计，实际产品需求以逐项 REQ 和操作效果为准；接收方需在上述 GitHub 基线上实现。']
        elif auxiliary:parts+=['### 示例数据和离线资源','已变动 '+', '.join(auxiliary)+'。从随附 HTML 的同名段核对目标效果，示例数据仅供验收。']
        parts+=['## 数据、接口与上线验收',
          '逐条核对本地实现的页面、API、数据字段、岗位范围与失败反馈。需要迁移时先用服务器自己的备份演练，保留真实项目、工时、分期、附件和身份。离线样例仅用于查看产品设计。',
          '按本项目约定运行隔离测试，并验证管理员与项目经理的实际操作范围。涉及保存时检查成功、失败、拒绝和刷新后的结果。发布后在 /qfjiaofu-crm/ 核对相应页面和接口，再记录 GitHub 最终提交。',
          '本次产物状态为离线产品交接。本地业务实现、正式部署和发布后的 GitHub 回写由接收 Agent 逐项记录实际结果。']
        write_pair(args.out,html_bytes,'\n\n'.join(parts)+'\n')
if __name__=='__main__':
    try:main()
    except (ValueError,OSError,subprocess.CalledProcessError) as error:
        sys.exit(str(error))
