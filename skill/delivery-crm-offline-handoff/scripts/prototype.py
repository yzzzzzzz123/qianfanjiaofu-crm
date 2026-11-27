"""Editable single-file delivery CRM prototype and embedded baseline."""
import base64
import gzip
import hashlib
import html
import json
import mimetypes
import re
from pathlib import Path, PurePosixPath

from full_workspace import resources

HERE = Path(__file__).resolve().parent
PROJECT = 'qianfanjiaofu-crm'
REPO = 'https://github.com/yzzzzzzz123/' + PROJECT
SITE = 'https://qfspark.thousand-sails.com/qfjiaofu-crm/'
PAGE = PROJECT + '-offline.html'
MARK = '<!--qf:original-->'
SOURCE = re.compile(r'<script\b(?=[^>]*\bdata-file="([^"]+)")[^>]*>(.*?)</script\s*>', re.I | re.S)
CAPSULE = re.compile(r'<script id="qf-original" type="application/octet-stream">([A-Za-z0-9+/=]+)</script>')
SECTIONS = ('qf-meta', 'qf-demo', 'qf-assets')
def sha(data):
    return hashlib.sha256(data).hexdigest()
def text_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
def allowed(name):
    p = PurePosixPath(name)
    return bool(re.fullmatch(r'(workspace|app/public)/[A-Za-z0-9_./\-\u0080-\uffff]+', name) and
                all(part and part not in ('.','..') and not part.startswith('.') for part in name.split('/')) and
                p.suffix.lower() in ('.html','.css','.js'))
def section_regex(key):
    return re.compile(r'(<script id="'+key+r'" type="application/json">)(.*?)(</script>)',re.S)
def section(raw,key):
    matches=section_regex(key).findall(raw)
    if len(matches)!=1:raise ValueError('缺少或重复内嵌段 '+key)
    return matches[0][1]
def blocks(raw):
    result={}
    for match in SOURCE.finditer(raw):
        name=match[1]
        if not allowed(name) or name in result:raise ValueError('不支持的源码路径或重复 '+name)
        result[name]=re.sub(r'__QF_LT__(/script)',r'<\1',match[2],flags=re.I)
    if 'workspace/index.html' not in result:raise ValueError('缺少工作台入口源码')
    return result
def block(name,value):
    escaped=re.sub(r'<(/script)',r'__QF_LT__\1',value,flags=re.I)
    return '<script type="text/plain" data-file="'+html.escape(name,quote=True)+'">'+escaped+'</script>'
def data_block(key,value):
    return '<script id="'+key+'" type="application/json">'+text_json(value)+'</script>'
def wrap(raw, original):
    if raw.count(MARK)!=1:raise ValueError('原始基线标记不唯一')
    encoded=base64.b64encode(gzip.compress(original.encode(),mtime=0)).decode()
    return raw.replace(MARK,'<script id="qf-original" type="application/octet-stream">'+encoded+'</script>')
def unwrap(raw):
    matches=CAPSULE.findall(raw)
    if len(matches)!=1:raise ValueError('需要 Skill 生成的原型及其内嵌基线；请用原始 HTML 核对确实被移除的基线。')
    return CAPSULE.sub(MARK,raw),gzip.decompress(base64.b64decode(matches[0],validate=True)).decode()
def outline(raw):
    raw=SOURCE.sub('',raw)
    for key in SECTIONS:
        raw=section_regex(key).sub(lambda m:m[1]+'@@'+key+'@@'+m[3],raw)
    return re.sub(r'(<!--qf:sources-->)(?:\n)+(<!--/qf:sources-->)',r'\1\n\2',raw)
def join(outline_text, sources, sections):
    result=outline_text.replace('<!--qf:sources-->','<!--qf:sources-->\n'+'\n'.join(block(k,v) for k,v in sorted(sources.items())))
    for key,value in sections.items():
        result=result.replace('@@'+key+'@@',value)
    return result
def make(root,revision):
    assets={}
    sources={}
    def read(name):
        path=root/name
        if path.is_symlink() or not path.is_file():raise ValueError('缺少正规文件 '+name)
        return path.read_bytes()
    for path in sorted((root/'workspace').rglob('*')):
        if not path.is_file():continue
        name=path.relative_to(root).as_posix()
        if name.endswith('dingtalk-sdk-3.0.12.js'):continue
        if allowed(name):sources[name]=read(name).decode('utf-8-sig').replace('\r\n','\n')
        elif path.suffix.lower() in {'.png','.svg','.jpg','.webp','.woff2','.ico'}:
            mime=mimetypes.guess_type(name)[0] or 'application/octet-stream'
            assets[name]='data:'+mime+';base64,'+base64.b64encode(read(name)).decode()
    for file in ['daily-workload.js','workload-charts.js','workload-charts.css','plan-excel.js','workload-excel.js']:
        key='app/public/'+file
        sources[key]=read(key).decode('utf-8-sig').replace('\r\n','\n')
    vendor='app/public/vendor/xlsx.mini.min.js'
    assets[vendor]='data:text/javascript;base64,'+base64.b64encode(read(vendor)).decode()
    samples,offline_assets=resources(root)
    assets.update(offline_assets)
    meta={'project':PROJECT,'repository':REPO,'branch':'main','baseline':revision,'site':SITE,
          'entry':'workspace/index.html','data':samples['kind'],'snapshotDate':samples['date']}
    header="""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'">
<title>千帆交付 CRM · 离线产品原型</title>
<style>.offline-menu{position:relative;font:12px system-ui;color:#34475e}.offline-menu summary{cursor:pointer;white-space:nowrap;padding:5px}.offline-menu>div{position:absolute;z-index:45;right:0;top:100%;width:210px;background:white;border:1px solid #d6e0ec;padding:12px;border-radius:8px;box-shadow:0 5px 24px #182a461c}.offline-menu small{display:block;line-height:1.7;margin-bottom:8px}.offline-menu button{cursor:pointer;color:#274469;background:white;border:1px solid #c7d3e2;border-radius:5px;padding:5px 8px;margin:2px}.offline-menu button:hover{background:#f0f5fb}@media(max-width:530px){.top-actions>.offline-menu{grid-column:1/-1;grid-row:3;justify-self:start}.offline-menu>div{left:0;right:auto}}</style>
<!-- 编辑方法：用文本编辑器或本地 Agent 直接修改本 HTML。搜索 data-file="workspace/index.html" 改页面结构，
data-file="workspace/shell.js" 改导航，其他模块以真实源码路径标记。保存后刷新查看。
改交互时可添加同目录 JS / CSS 源码段并从现有模块引用。qf-demo 只放虚构数据。
将修改后的本文件交给 delivery-crm-offline-handoff，就能生成新版 HTML 和需求变更对齐清单。 -->
"""
    # Keep the product template first so a colleague can find the editable layout immediately.
    keys=['workspace/index.html']+[k for k in sorted(sources) if k!='workspace/index.html']
    parts=[header,'<!--qf:sources-->',*[block(k,sources[k]) for k in keys],'<!--/qf:sources-->',
           data_block('qf-meta',meta),data_block('qf-demo',samples),data_block('qf-assets',assets), MARK,
           '</head><body><script id="qf-boot">'+(HERE.parent/'assets/boot.js').read_text('utf-8')+'</script></body></html>\n']
    return '\n'.join(parts)
