"""Import a DingTalk delivery export into the local, read-only workbench."""

import argparse
import hashlib
import json
import shutil
import tempfile
from contextlib import closing
from datetime import date
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from openpyxl import load_workbook

from delivery_db import publish_database
from import_business import adapt_business
from import_snapshot import build_snapshot
from import_source import render_source


ROOT = Path(__file__).resolve().parent.parent
BOOK_NAME = "交付项目总览表.xlsx"
ATTACHMENT_DIR = "交付项目总览表-FILE"
DATA_TAG = '<script type="application/json" id="offline-demo-data">'


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def export_files(source):
    workbook = source / BOOK_NAME
    if not workbook.is_file():
        raise ValueError(f"导出目录缺少 {BOOK_NAME}")
    folder = source / ATTACHMENT_DIR
    entries = [workbook]
    if folder.exists():
        if folder.is_symlink() or folder.resolve() != folder or not folder.is_dir():
            raise ValueError("附件目录必须是本地导出目录中的实体目录")
        for item in sorted(folder.rglob("*")):
            if item.is_symlink() or item.resolve() != item:
                raise ValueError("导出包有链接到其他位置的文件或目录")
            if item.is_file():
                entries.append(item)
    if workbook.resolve() != workbook:
        raise ValueError("工作簿必须是实体文件")
    return entries


def adapt_workbench(html, as_of, stats):
    def replace(before, after, count=1):
        nonlocal html
        if html.count(before) != count:
            raise ValueError(f"离线页面与导入器版本不符，找不到预期位置 {before[:52]}")
        html = html.replace(before, after)

    counts = f"{stats['projects']} 个项目、{stats['ops']} 条运维、{stats['attachments']} 个附件"
    replace("交付项目管理 · 离线演示", "交付项目管理 · 本地台账")
    replace("即可查看离线演示", "即可查看本地台账")
    replace("appConfig={demo:true,readOnly:true,offline:true}", "appConfig={demo:false,readOnly:true,offline:true}")
    replace('authToken=\'offline-demo\';currentUser={"userId":"","unionId":"demo-owner","name":"演示负责人","role":"owner"}',
            'authToken=null;currentUser={"userId":"","unionId":"","name":"本地查看","role":"owner"}')
    replace("flag.textContent='离线只读 · 虚构数据 · 2026-11-24'", f"flag.textContent='只读台账 · {as_of}'")
    replace("flag.title='50 个虚构项目；所有日期判断固定于 2026-11-24；无需联网或登录。'",
            f"flag.title='{counts}。日期按 {as_of} 计算。'")
    replace("const today = '2026-11-24'", f"const today = '{as_of}'")
    replace("new Date('2026-11-24T00:00:00')", f"new Date('{as_of}T00:00:00')")
    replace("此文件包含 50 个虚构项目的完整演示数据。可以筛选、查看详情及导出，不能保存修改或同步钉钉。",
            f"本次钉钉导出包含{counts}。可以在原始台账中查看全部字段和下载原件。")
    replace("重新载入演示数据", "重新载入本地数据")
    replace("已重新载入离线演示数据", "已重新载入本地数据")
    replace("离线演示只展示此入口，不执行同步。", "本机使用手动导入的只读台账。")
    replace('<span class="workspace-name">交付项目管理</span>',
            '<span class="workspace-name">交付项目管理</span>\n'
            '      <a class="btn btn-sm" href="/source/">原表与附件</a>')
    replace("meta=r=>({_recordId:r.recordId||r.id,_version:r._version})",
            "meta=r=>({_recordId:r.recordId||r.id,_version:r._version,sourceRow:r.sourceRow})")
    replace("pmId:resolve(f['负责PM']),salesIds:", "pmId:resolve(f['负责PM']),pmIds:people(f['负责PM']),salesIds:")
    replace("sel(f['项目阶段'])||'立项'", "sel(f['项目阶段'])||'阶段待补'")
    replace("sel(f['优先级'])||'中'", "sel(f['优先级'])||'未填写'")
    replace("const order=['立项','需求方案','执行交付','验收','已结项','运维中','暂停'];",
            "const order=[...new Set(ps.map(p=>p.status))];")
    replace("const counts={'全部':ps.length};PROJECT_STATUS.forEach(stage=>",
            "const stages=[...new Set([...PROJECT_STATUS,...ps.map(p=>p.status)])];"
            "const counts={'全部':ps.length};stages.forEach(stage=>")
    replace("['全部',...PROJECT_STATUS].map(stage=>", "['全部',...stages].map(stage=>")
    replace('data-pfilter="${stage}">${stage}', 'data-pfilter="${esc(stage)}">${esc(stage)}')
    replace('></span>${d.s}</span>', '></span>${esc(d.s)}</span>')
    html = html.replace('>${p.status}</span>', '>${esc(p.status)}</span>')
    replace("name:f['里程碑名称']||'',planStart:", "name:f['里程碑名称']||'',sourceText:f['来源阶段原文']||'',planStart:")
    replace('${m.deliverable?`<p class="milestone-deliverable">',
            '${m.sourceText?`<p class="milestone-deliverable">${esc(m.sourceText)}</p>`: \'\'}'
            '${m.deliverable?`<p class="milestone-deliverable">')
    replace("value:ms.length?ms.filter(x=>x.status==='已完成').length+' / '+ms.length:'待补资料',note:ms.length?msProgress(p)+'% 已完成':'尚未登记里程碑'",
            "value:ms.some(x=>x.status==='待核实')?'完成状态待核实':ms.length?ms.filter(x=>x.status==='已完成').length+' / '+ms.length:'待补资料',"
            "note:ms.some(x=>x.status==='待核实')?ms.length+' 条阶段记录':ms.length?msProgress(p)+'% 已完成':'尚未登记里程碑'")
    replace("const memberById = id =>", """function projectManagerNames(p) {
  return p.pmIds.map(id => memberById(id).name).join('、') || '未填写';
}
const memberById = id =>""")
    html = html.replace("esc(memberById(p.pmId).name)", "esc(projectManagerNames(p))")
    replace("p=>p.pmId===viewPM", "p=>p.pmIds.includes(viewPM)", 2)
    replace("projectById(option.value)?.pmId===viewPM", "projectById(option.value)?.pmIds.includes(viewPM)")
    html = html.replace("p.pmId===m.id &&", "p.pmIds.includes(m.id) &&").replace("pp.pmId===m.id&&", "pp.pmIds.includes(m.id)&&")
    replace('class="project-reader-toolbar"><button', 'class="project-reader-toolbar"><a class="btn btn-sm" href="/source/#projects-row-${selected.sourceRow}">查看原表该行</a><button')
    replace('@media(min-width:901px){.project-reader-toolbar:not(:has(.project-source-back)){display:none}}', '')
    replace('<div class="kb-card" data-open-project="${o.projectId}"><div class="kt">${esc(o.client)}</div>',
            '<div class="kb-card" data-open-project="${esc(o.projectId)}"><div class="kt">${esc(o.client)}</div>'
            '<a class="btn btn-sm" href="/source/#ops-row-${o.sourceRow}">原表与附件</a>')
    replace("点击卡片进项目", "按到期日分组")
    replace("${esc(p?p.name:'')}</div>\n        <div class=\"km\">",
            "${esc(p?p.name:o.name||'尚未填写项目名称')}</div>\n        <div class=\"km\">")
    return adapt_business(html)


def prepare_workbench(template, workbook, as_of, version, stats):
    before, marker, rest = template.partition(DATA_TAG)
    raw, end, after = rest.partition("</script>")
    if not marker or not end or marker in after:
        raise ValueError("无法识别离线页面中的数据块")
    snapshot = build_snapshot(workbook, json.loads(raw), as_of)
    for key in ("projects", "ops"):
        if snapshot["counts"][key] != stats[key]:
            raise ValueError("业务台账与原表行数不一致，已取消切换")
    # Keep the original demo file independent. The imported workbench reads the actual
    # SQLite-backed API and pins its requests to the version shown on this page.
    runtime = '<script data-source="offline-demo-runtime.js">'
    _, adapter, tail = after.lstrip().partition(runtime)
    _, close, scripts = tail.partition("</script>")
    if not after.lstrip().startswith(runtime) or not adapter or not close:
        raise ValueError("无法识别模板中的演示数据适配器")
    html = adapt_workbench(before + scripts, as_of, stats)
    helper = f"""function databaseRoute(route) {{
  if (!route.startsWith('/api/')) throw new Error('无法识别本地数据接口');
  return '/api/imported/{version}/' + route.slice(5);
}}"""
    edits = {
        "connect-src 'none';": "connect-src 'self';",
        "const API_BASE='';": helper,
        "fetch(url,{...opts,headers})": "fetch(databaseRoute(url),{...opts,headers})",
        "fetch(workloadEndpoint(id)+'/attachments/'+encodeURIComponent(fileId),":
            "fetch(databaseRoute(workloadEndpoint(id)+'/attachments/'+encodeURIComponent(fileId)),",
    }
    for original, replacement in edits.items():
        if html.count(original) != 1:
            raise ValueError("工作台的数据接口已变更，请核对导入器")
        html = html.replace(original, replacement)
    return html, snapshot


def workbook_counts(workbook, files):
    def row_count(sheet):
        return sum(any(cell.value is not None or cell.hyperlink for cell in row)
                   for row in sheet.iter_rows(min_row=2))

    if len(workbook.worksheets) != 2:
        raise ValueError("预期工作簿包含项目和运维两张表，请核对导出范围")
    projects, ops = workbook.worksheets
    if projects.cell(1, 3).value != "项目名称" or ops.cell(1, 9).value != "到期日期":
        raise ValueError("工作簿的项目表或运维表标题不符")
    # DingTalk can link either a single attachment or a folder containing several.
    known = set(files)
    directories = {p.as_posix() for name in known for p in PurePosixPath(name).parents}
    for sheet in workbook:
        for row in sheet:
            for cell in row:
                link = cell.hyperlink
                if link and link.target:
                    name = PurePosixPath(unquote(link.target.replace("\\", "/"))).as_posix()
                    if name.startswith(ATTACHMENT_DIR + "/") and name not in known and name not in directories:
                        raise ValueError(f"{sheet.title} {cell.coordinate} 引用的附件缺失，请检查完整导出包")
    return {"projects": row_count(projects), "projectColumns": projects.max_column,
            "ops": row_count(ops), "opsColumns": ops.max_column, "attachments": len(files) - 1}


def finalize_files(stage, target):
    try:
        stage.rename(target)
    except OSError:
        if not target.is_dir():
            raise
        for item in stage.rglob("*"):
            if item.is_file() and digest(target / item.relative_to(stage)) != digest(item):
                raise ValueError("已有同版本文件与本次导出不一致")


def import_export(source, as_of):
    source = source.resolve(strict=True)
    as_of = date.fromisoformat(as_of).isoformat()
    entries = export_files(source)
    base = ROOT / ".private" / "imported"
    versions = base / "versions"
    versions.mkdir(parents=True, exist_ok=True)
    preview = ROOT / "preview" / "index.html"
    local = ROOT / "local"
    generators = [preview, *sorted(local.glob("import_*.py")), *sorted(local.glob("import_*.js"))]
    with tempfile.TemporaryDirectory(prefix=".import-", dir=base) as tmp:
        stage = Path(tmp) / "snapshot"
        files = stage / "files"
        checksums = {}
        for original in entries:
            name = original.relative_to(source).as_posix()
            target = files / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, target)
            checksums[name] = digest(target)
        versions_input = {"asOf": as_of, "files": checksums, "renderers": {p.name: digest(p) for p in generators}}
        version = hashlib.sha256(json.dumps(versions_input, sort_keys=True).encode()).hexdigest()
        target = versions / version
        with closing(load_workbook(files / BOOK_NAME, data_only=True)) as workbook:
            stats = workbook_counts(workbook, checksums)
            main, snapshot = prepare_workbench(preview.read_text(encoding="utf-8"), workbook, as_of, version, stats)
            ledger = render_source(workbook, files, version)
            (stage / "index.html").write_text(main, encoding="utf-8")
            (stage / "source.html").write_text(ledger, encoding="utf-8")
            write_json(stage / "files.json", list(checksums))
            write_json(stage / "metadata.json", {"storage": "sqlite", "asOf": as_of, **stats, "sha256": checksums})
            # Activate the DB version only after its source ledger and all its files exist.
            finalize_files(stage, target)
            publish_database(ROOT / ".private" / "data" / "delivery.sqlite3", version, as_of,
                             workbook, snapshot, checksums)
    return {"version": version, "asOf": as_of, **stats}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="将钉钉交付项目导出包导入本机只读工作台")
    parser.add_argument("source", type=Path, help="含 Excel 原件与同级附件目录的解压目录")
    parser.add_argument("--as-of", default=date.today().isoformat(), help="台账统计日期 YYYY-MM-DD")
    args = parser.parse_args()
    print(json.dumps(import_export(args.source, args.as_of), ensure_ascii=False, indent=2))
