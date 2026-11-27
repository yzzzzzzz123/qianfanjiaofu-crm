"""Render a private Excel export as a self-contained, read-only source browser."""
import base64
from collections import defaultdict
from datetime import date, datetime, time
from html import escape
from pathlib import Path, PurePosixPath
import posixpath
import re
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl.cell.cell import MergedCell
from openpyxl.utils.cell import column_index_from_string, get_column_letter


def _value(cell):
    value = cell.value
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.isoformat(sep=" ")
    if isinstance(value, (date, time)):
        return value.isoformat()
    return str(value)


def _related(archive, part):
    folder, name = posixpath.split(part)
    rels = posixpath.join(folder, "_rels", name + ".rels")
    if rels not in archive.namelist():
        return {}
    return {
        rel.get("Id"): posixpath.normpath(posixpath.join(folder, rel.get("Target"))).lstrip("/")
        for rel in ET.fromstring(archive.read(rels))
        if rel.get("Target") and rel.get("TargetMode") != "External"
    }


def _images(workbook_path):
    # Read the original drawing parts: exported thumbnails can differ from downloadable files.
    result = defaultdict(list)
    rns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    with ZipFile(workbook_path) as archive:
        book = "xl/workbook.xml"
        sheets = _related(archive, book)
        for sheet in ET.fromstring(archive.read(book)).findall(".//{*}sheet"):
            worksheet = sheets[sheet.get(rns + "id")]
            sheet_rels = _related(archive, worksheet)
            for ref in ET.fromstring(archive.read(worksheet)).findall("{*}drawing"):
                drawing = sheet_rels.get(ref.get(rns + "id"))
                if not drawing:
                    continue
                parts = _related(archive, drawing)
                for anchor in ET.fromstring(archive.read(drawing)):
                    start = anchor.find("{*}from")
                    if start is None:
                        continue
                    coord = (sheet.get("name"), int(start.findtext("{*}row")) + 1,
                             int(start.findtext("{*}col")) + 1)
                    for blip in anchor.findall(".//{*}blip"):
                        part = parts.get(blip.get(rns + "embed"))
                        if not part:
                            continue
                        ext = PurePosixPath(part).suffix.lower()
                        mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                                ".gif": "image/gif", ".webp": "image/webp"}.get(ext)
                        if mime:
                            content = base64.b64encode(archive.read(part)).decode("ascii")
                            result[coord].append(f"data:{mime};base64,{content}")
    return result


def _cell_html(cell, relative_book, urls, directories, images):
    text = _value(cell)
    content = escape(text)
    link = cell.hyperlink
    if link:
        raw = link.target or ""
        location = link.location or ""
        info = raw + ("#" + location if location else "")
        candidate = ""
        if raw:
            source = raw.replace("\\", "/")
            try:
                parsed = urlsplit(source)
            except ValueError:
                parsed = None
            if parsed and not parsed.scheme and not parsed.netloc and not parsed.path.startswith("/"):
                # Prefer literal paths. Percent-encoded names are a second, exact match.
                for value in (source, unquote(parsed.path)):
                    name = posixpath.normpath(posixpath.join(posixpath.dirname(relative_book), value))
                    if name in urls or name in directories:
                        candidate = name
                        break
        if candidate in urls:
            content = f'<a download href="{urls[candidate]}">{escape(text or candidate)}</a>'
        elif candidate in directories:
            directory_id = directories[candidate]
            content += f'<div><a href="#{directory_id}">查看原链接的附件目录</a></div>'
            # Some exports link to a folder but explicitly name several files in the cell.
            # Only resolve complete filenames actually present in that exact directory.
            names = [text] if posixpath.join(candidate, text) in urls else re.split(r"[,，;；\n]", text)
            for part in names:
                filename = part.strip()
                if not filename or "/" in filename or "\\" in filename:
                    continue
                actual = posixpath.join(candidate, filename)
                if actual in urls:
                    content += f'<div><a download href="{urls[actual]}">{escape(filename)}</a></div>'
        if info:
            content += '<details class="link-info"><summary>原链接</summary><span>' + escape(info) + '</span></details>'
    if images:
        coord = cell.coordinate
        for i, src in enumerate(images, 1):
            content += (f'<img loading="lazy" data-sheet-image alt="原表单元格 {coord} 的嵌入图片 {i}" '
                        f'src="{src}">')
    return content


def _sheet_table(sheet, key, urls, directories, book, images):
    merged = {item.start_cell.coordinate: item for item in sheet.merged_cells.ranges}
    hidden_cols = set()
    for dim in sheet.column_dimensions.values():
        if dim.hidden:
            first = dim.min or column_index_from_string(dim.index)
            hidden_cols.update(range(first, (dim.max or first) + 1))
    labels = []
    for index in range(1, sheet.max_column + 1):
        note = "（原表隐藏）" if index in hidden_cols else ""
        labels.append(f'<th scope="col">{get_column_letter(index)}{note}</th>')
    rows = []
    for number, row in enumerate(sheet.iter_rows(), 1):
        cells = []
        for index, cell in enumerate(row, 1):
            if isinstance(cell, MergedCell):
                continue
            area = merged.get(cell.coordinate)
            span = (f' colspan="{area.max_col-area.min_col+1}" rowspan="{area.max_row-area.min_row+1}"'
                    if area else "")
            tag = "th" if number == 1 else "td"
            body = _cell_html(cell, book, urls, directories, images.get((sheet.title, number, index)))
            cells.append(f'<{tag} data-cell="{cell.coordinate}"{span}>{body}</{tag}>')
        dimension = sheet.row_dimensions.get(number)
        mark = " · 原表隐藏" if dimension and dimension.hidden else ""
        anchor = f'{key}-row-{number}'
        row_html = (f'<tr id="{anchor}" data-excel-row="{number}"><th scope="row">'
                    f'<a href="#{anchor}">{number}{mark}</a></th>{"".join(cells)}</tr>')
        rows.append(row_html)
    return (f'<section data-sheet="{key}" aria-label="{escape(sheet.title)}">'
            f'<div class="scroll" tabindex="0" aria-label="原始数据表，可左右滚动"><table>'
            '<thead><tr class="letters"><th scope="col">Excel 行</th>' + "".join(labels)
            + '</tr>' + (rows[0] if rows else '') + '</thead><tbody>'
            + "".join(rows[1:]) + '</tbody></table></div></section>')


def render_source(workbook, source_dir, version):
    """Render the exported source folder; all file links stay within this immutable version."""
    if not re.fullmatch(r"[a-fA-F0-9]{64}", version):
        raise ValueError("缺少有效的导入版本摘要。")
    root = Path(source_dir).resolve(strict=True)
    files = []
    for path in sorted(root.rglob("*")):
        if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root):
            files.append(path.relative_to(root).as_posix())
    books = [f for f in files if "/" not in f and f.lower().endswith(".xlsx")]
    if len(books) != 1:
        raise ValueError("原始导出目录顶层应包含一份工作簿。")
    book = books[0]
    urls = {f: f'/imported/{version}/files/' + "/".join(quote(p, safe="") for p in PurePosixPath(f).parts)
            for f in files}
    folders = sorted({p.as_posix() for name in files for p in PurePosixPath(name).parents})
    directories = {folder: f'files-dir-{i}' for i, folder in enumerate(folders)}
    images = _images(root / book)
    tabs, panels = [], []
    for index, sheet in enumerate(workbook.worksheets):
        key = {"项目数据表": "projects", "运维数据表": "ops"}.get(sheet.title, f"sheet-{index + 1}")
        hidden = "（原表隐藏）" if sheet.sheet_state != "visible" else ""
        tabs.append(f'<button type="button" data-sheet-tab="{key}" aria-pressed="{str(index == 0).lower()}">'
                    f'{escape(sheet.title)}{hidden}</button>')
        panels.append(_sheet_table(sheet, key, urls, directories, book, images))
    file_groups = []
    for folder, anchor in directories.items():
        children = [name for name in files if posixpath.dirname(name) == ("" if folder == "." else folder)]
        items = "".join(f'<li><a download href="{urls[f]}">{escape(posixpath.basename(f))}</a></li>' for f in children)
        file_groups.append(f'<div id="{anchor}"><h3>{escape(folder) if folder != "." else "工作簿"}</h3><ul>{items}</ul></div>'
                           if children else f'<span id="{anchor}"></span>')
    return ('''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>原表明细 · 交付管理</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f7fb;color:#172a40;font:15px/1.55 "Microsoft YaHei",sans-serif}main{max-width:1800px;margin:auto;padding:20px clamp(12px,3vw,42px)}header,.tools,nav{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
header{justify-content:space-between}h1{font-size:26px;margin:8px 0 16px}a{color:#125da3}button,input{font:inherit}button{cursor:pointer;background:white;border:1px solid #b6c8d7;border-radius:6px;padding:5px 12px;color:#18324c}button[aria-pressed=true]{background:#154e78;color:white;border-color:#154e78}
.tools{padding:12px 0}.tools input{padding:5px 10px;border:1px solid #aebecc;border-radius:5px;max-width:100%}.count{color:#485b70}.scroll{background:white;border:1px solid #c8d5e0;border-radius:7px;overflow:auto;max-height:70vh}
table{border-collapse:separate;border-spacing:0;width:max-content;min-width:100%;font-size:14px}th,td{text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;border-right:1px solid #dce4eb;border-bottom:1px solid #dce4eb;padding:7px 10px;max-width:27em;min-width:4em}th{background:#e4edf5}thead{position:sticky;top:0;z-index:3}th:first-child{position:sticky;left:0;z-index:1}thead .letters th{font-size:12px;color:#415970;background:#eff4f8}.link-info{margin:4px 0 0;font-size:12px;color:#4a5e70}.link-info summary{cursor:pointer}td img{display:block;max-width:18em;max-height:12em;margin:5px 0}tr:target td,tr:target th{background:#fff2cf}#source-files{margin:18px 0;padding:12px 16px;background:#fff;border:1px solid #c8d5e0;border-radius:7px}#source-files summary{cursor:pointer;font-weight:bold}#source-files li{overflow-wrap:anywhere}h3{font-size:15px}section[hidden],tr[hidden]{display:none}@media(max-width:600px){.scroll{max-height:64vh}td{max-width:20em}}
</style></head><body><main><header><h1>原表明细</h1><nav><a href="/">返回交付工作台</a>'''
            + f'<a download href="{urls[book]}">下载原工作簿</a><a href="#source-files">全部源文件（{len(files)}）</a>'
            + '</nav></header><nav aria-label="切换工作表">' + "".join(tabs)
            + '</nav><div class="tools"><label for="source-search">搜索当前表</label>'
              '<input id="source-search" type="search" placeholder="输入客户、项目或原表内容">'
              '<span id="source-count" class="count" aria-live="polite"></span></div>' + "".join(panels)
            + f'<details id="source-files"><summary>原工作簿与附件（共 {len(files)} 个文件）</summary>'
            + "".join(file_groups) + '</details></main><script>' + _SCRIPT + '</script></body></html>')


_SCRIPT = """
const tabs = [...document.querySelectorAll('[data-sheet-tab]')];
const panels = [...document.querySelectorAll('[data-sheet]')];
const search = document.querySelector('#source-search');
const catalog = document.querySelector('#source-files');
let active = tabs[0]?.dataset.sheetTab;
function refresh() {
  const query = search.value.trim().toLocaleLowerCase();
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.sheetTab === active));
  for (const panel of panels) {
    panel.hidden = panel.dataset.sheet !== active;
    if (panel.hidden) continue;
    const rows = [...panel.querySelectorAll('tbody tr')];
    let shown = 0;
    for (const row of rows) {
      row.hidden = !!query && !row.textContent.toLocaleLowerCase().includes(query);
      if (!row.hidden) shown++;
    }
    document.querySelector('#source-count').textContent = '显示 ' + shown + ' / ' + rows.length + ' 条';
  }
}
function locationChanged() {
  const id = location.hash.slice(1);
  const el = id && document.getElementById(id);
  if (el && el.matches('tr[data-excel-row]')) {
    active = el.closest('[data-sheet]').dataset.sheet;
    search.value = '';
    refresh();
    el.scrollIntoView({block:'center'});
  } else if (el && (el === catalog || catalog.contains(el))) {
    catalog.open = true;
    el.scrollIntoView();
  }
}
for (const tab of tabs) tab.addEventListener('click', () => {
  active = tab.dataset.sheetTab;
  search.value = '';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  refresh();
});
search.addEventListener('input', refresh);
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && document.activeElement !== search) {
    event.preventDefault();
    search.focus();
  }
});
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (link && (link.hash === '#source-files' || link.hash.startsWith('#files-dir-'))) catalog.open = true;
});
window.addEventListener('hashchange', locationChanged);
refresh();
locationChanged();
"""
