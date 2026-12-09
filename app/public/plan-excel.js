/* Local XLSX plan interchange. Parsing is pure: no app state, storage, or network. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/xlsx.mini.min.js'));
  else if (typeof define === 'function' && define.amd) define(['xlsx'], factory);
  else root.PlanExcel = factory(root.XLSX);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (XLSX) {
  'use strict';

  const LIMITS = Object.freeze({ fileBytes: 5 * 1024 * 1024, expandedBytes: 20 * 1024 * 1024, stages: 100, zipEntries: 256, rows: 5000, columns: 32, cells: 20000, textLength: 32767 });
  const PROJECT = Object.freeze([
    ['name', '项目名称', 'text'], ['client', '客户名称', 'text'], ['startDate', '开始日期', 'date'],
    ['planEnd', '计划完成', 'date'], ['estDays', '预计总投入人天', 'number'], ['desc', '项目说明', 'text']
  ]);
  const STAGES = Object.freeze([
    ['id', '阶段ID', 'id'], ['name', '阶段名称', 'text'], ['planStart', '计划开始', 'date'],
    ['planDate', '计划完成', 'date'], ['ownerName', '负责人', 'text'], ['status', '状态', 'status'],
    ['actualDate', '实际完成', 'date'], ['deliverable', '交付物', 'text'], ['launchDate', '上线日期', 'date']
  ]);
  const OPTIONAL_STAGE_COLUMNS = ['阶段ID', '上线日期'];
  const STATUSES = ['未开始', '进行中', '已完成', '延期'];

  class PlanExcelError extends Error {
    constructor(code, issues) {
      super(issues.map(issue => [issue.sheet, issue.row ? '第 ' + issue.row + ' 行' : '', issue.column ? '「' + issue.column + '」' : '', issue.message].filter(Boolean).join('：')).join('\n'));
      this.name = 'PlanExcelError';
      this.code = code;
      this.issues = issues;
    }
  }
  function fail(code, message, sheet, row, column) {
    throw new PlanExcelError(code, [{ sheet: sheet || null, row: row || null, column: column || null, message }]);
  }
  function requireLibrary() {
    if (!XLSX || typeof XLSX.read !== 'function' || typeof XLSX.write !== 'function') fail('LIBRARY_MISSING', 'Excel 组件尚未加载，请刷新页面后重试。');
  }
  function bytesOf(input) {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    fail('INVALID_INPUT', '请传入 Excel 文件的 ArrayBuffer 或 Uint8Array。');
  }

  // Check the ZIP envelope before the spreadsheet parser allocates worksheet data.
  function inspectZip(bytes) {
    if (!bytes.length) fail('EMPTY_FILE', 'Excel 文件为空。');
    if (bytes.length > LIMITS.fileBytes) fail('FILE_TOO_LARGE', 'Excel 文件不能超过 5 MiB。');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 22 || view.getUint32(0, true) !== 0x04034b50) fail('INVALID_FORMAT', '仅支持真正的 .xlsx 文件，请勿使用改名的 CSV、旧版 .xls 或加密文件。');
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break; }
    }
    if (end < 0) fail('INVALID_FORMAT', 'Excel 文件损坏，无法找到工作簿目录。');
    const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true), offset = view.getUint32(end + 16, true);
    if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || count === 65535 || offset === 0xffffffff || offset + size !== end) fail('UNSUPPORTED_ZIP', '不支持分卷、ZIP64 或异常压缩的工作簿。');
    if (count > LIMITS.zipEntries) fail('FILE_TOO_COMPLEX', '工作簿内部文件过多，请只保留项目计划所需工作表。');
    let cursor = offset, expanded = 0;
    const names = new Set(), decoder = new TextDecoder('utf-8');
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) fail('INVALID_FORMAT', 'Excel 工作簿目录损坏。');
      const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true), compressed = view.getUint32(cursor + 20, true), length = view.getUint32(cursor + 24, true);
      const nameLength = view.getUint16(cursor + 28, true), extraLength = view.getUint16(cursor + 30, true), commentLength = view.getUint16(cursor + 32, true), local = view.getUint32(cursor + 42, true);
      const next = cursor + 46 + nameLength + extraLength + commentLength;
      if (next > end || local + 30 > offset || view.getUint32(local, true) !== 0x04034b50) fail('INVALID_FORMAT', 'Excel 压缩条目损坏。');
      if (flags & 1 || ![0, 8].includes(method)) fail('UNSUPPORTED_ZIP', '不支持加密或特殊压缩的工作簿。');
      const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
      if (names.has(name) || /(^|\/)\.\.(\/|$)|^\/|\\/.test(name)) fail('INVALID_FORMAT', '工作簿包含异常或重复的内部文件。');
      names.add(name);
      if (/vbaProject\.bin$/i.test(name)) fail('MACRO_NOT_ALLOWED', '请使用不含宏的 .xlsx 项目计划。');
      const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (dataStart + compressed > offset) fail('INVALID_FORMAT', 'Excel 压缩数据不完整。');
      expanded += length;
      if (expanded > LIMITS.expandedBytes) fail('FILE_TOO_LARGE', '工作簿解压后不能超过 20 MiB，请移除无关数据和图片。');
      cursor = next;
    }
    if (cursor !== end || !names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) fail('INVALID_FORMAT', '文件不是有效的 .xlsx 工作簿。');
  }

  function blank(value) { return value == null || typeof value === 'string' && !value.trim(); }
  function checkedDate(year, month, day, sheet, row, column) {
    const d = new Date(Date.UTC(year, month - 1, day));
    if (year < 1900 || year > 9999 || d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) fail('INVALID_DATE', '日期无效，请填写真实日期（YYYY-MM-DD）。', sheet, row, column);
    return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  }
  function parseValue(cell, spec, date1904, sheet, row) {
    const [, column, type] = spec, value = cell && cell.v;
    if (blank(value)) return null;
    if (cell.t === 'e') fail('CELL_ERROR', '单元格包含 Excel 错误值，请改为实际填写内容。', sheet, row, column);
    if (type === 'date') {
      if (typeof value === 'number') {
        const date = Number.isFinite(value) && XLSX.SSF.parse_date_code(value, { date1904 });
        if (!date) fail('INVALID_DATE', 'Excel 数值日期无效。', sheet, row, column);
        return checkedDate(date.y, date.m, date.d, sheet, row, column);
      }
      if (value instanceof Date && Number.isFinite(value.getTime())) return checkedDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate(), sheet, row, column);
      const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!match) fail('INVALID_DATE', '请填写 Excel 日期或 YYYY-MM-DD 格式的日期。', sheet, row, column);
      return checkedDate(+match[1], +match[2], +match[3], sheet, row, column);
    }
    if (type === 'number') {
      const text = String(value).trim();
      if (typeof value === 'boolean' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) fail('INVALID_NUMBER', '请填写大于或等于 0 的人天数，可含小数。', sheet, row, column);
      return Number(text);
    }
    if (type === 'id' && typeof value !== 'string') fail('INVALID_ID', '阶段 ID 必须为文本，请保留导出时的原值；新增阶段请留空。', sheet, row, column);
    if (typeof value !== 'string' && typeof value !== 'number') fail('INVALID_TEXT', '请填写文本内容。', sheet, row, column);
    const text = String(value).trim();
    if (text.length > LIMITS.textLength) fail('TEXT_TOO_LONG', '单元格文本过长。', sheet, row, column);
    if (type === 'status' && !STATUSES.includes(text)) fail('INVALID_STATUS', '状态只能为：' + STATUSES.join('、') + '；也可留空。', sheet, row, column);
    return text;
  }

  function inspectCells(workbook) {
    let total = 0;
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      for (const address of Object.keys(sheet)) {
        if (address[0] === '!') continue;
        const cell = sheet[address], pos = XLSX.utils.decode_cell(address);
        if (++total > LIMITS.cells) fail('FILE_TOO_COMPLEX', '工作簿单元格过多，请只保留项目计划数据。');
        if (cell.f != null || cell.F != null) fail('FORMULA_NOT_ALLOWED', '计划导入不接受公式，请先粘贴为值。', sheetName, pos.r + 1, XLSX.utils.encode_col(pos.c));
        if (pos.r >= LIMITS.rows || pos.c >= LIMITS.columns) fail('SHEET_TOO_LARGE', '数据超出允许范围（最多 5000 行、32 列）。', sheetName, pos.r + 1, XLSX.utils.encode_col(pos.c));
      }
    }
  }
  function readTable(workbook, sheetName, specs, optionalColumns) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) fail('MISSING_SHEET', '缺少工作表，请使用项目计划模板。', sheetName);
    if (sheet['!merges'] && sheet['!merges'].length) fail('MERGED_CELLS', '计划数据区域不支持合并单元格，请先取消合并。', sheetName);
    const headers = new Map(), rows = new Map();
    for (const address of Object.keys(sheet)) {
      if (address[0] === '!') continue;
      const cell = sheet[address], pos = XLSX.utils.decode_cell(address);
      if (pos.r === 0) {
        if (blank(cell.v)) continue;
        const name = String(cell.v).replace(/^\uFEFF/, '').trim();
        if (headers.has(name)) fail('DUPLICATE_HEADER', '表头重复：' + name, sheetName, 1, XLSX.utils.encode_col(pos.c));
        headers.set(name, pos.c);
      } else if (!blank(cell.v)) {
        if (!rows.has(pos.r)) rows.set(pos.r, new Map());
        rows.get(pos.r).set(pos.c, cell);
      }
    }
    for (const [, title] of specs) if (!headers.has(title) && !optionalColumns.includes(title)) fail('MISSING_HEADER', '缺少必需列「' + title + '」，请保留模板表头。', sheetName, 1, title);
    const known = new Set(specs.map(spec => spec[1]));
    for (const [title, col] of headers) if (!known.has(title)) fail('UNKNOWN_HEADER', '不识别的列「' + title + '」，请使用模板表头。', sheetName, 1, XLSX.utils.encode_col(col));
    const knownColumns = new Set(headers.values()), data = [];
    for (const [index, cells] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
      for (const col of cells.keys()) if (!knownColumns.has(col)) fail('MISSING_HEADER', '这一列有数据但没有表头。', sheetName, index + 1, XLSX.utils.encode_col(col));
      const value = {};
      for (const spec of specs) {
        const parsed = parseValue(cells.get(headers.get(spec[1])), spec, !!workbook.Workbook?.WBProps?.date1904, sheetName, index + 1);
        if (spec[0] !== 'launchDate' || parsed) value[spec[0]] = parsed;
      }
      if (!value.name) fail('REQUIRED_VALUE', '名称不能为空。', sheetName, index + 1, specs.find(spec => spec[0] === 'name')[1]);
      const from = value.startDate || value.planStart, to = value.planEnd || value.planDate;
      if (from && to && from > to) fail('DATE_ORDER', '计划完成日期不能早于开始日期。', sheetName, index + 1, '计划完成');
      data.push({ value, row: index + 1 });
    }
    return data;
  }

  function validateStageIds(stages) {
    const ids = new Set();
    for (const stage of stages) if (stage.value.id) {
      if (ids.has(stage.value.id)) fail('DUPLICATE_STAGE_ID', '阶段 ID 重复，无法确定更新目标。', '阶段计划', stage.row, '阶段ID');
      ids.add(stage.value.id);
    }
  }
  function readWorkbook(input) {
    requireLibrary();
    const bytes = bytesOf(input);
    inspectZip(bytes);
    let workbook;
    try { workbook = XLSX.read(bytes, { type: 'array', cellFormula: true, cellDates: false, cellHTML: false, cellStyles: false, bookVBA: false }); }
    catch (_) { fail('INVALID_WORKBOOK', '无法解析工作簿，请重新另存为未加密的 .xlsx 文件。'); }
    inspectCells(workbook);
    return workbook;
  }
  async function read(input) {
    const workbook = readWorkbook(input);
    const projects = readTable(workbook, '项目信息', PROJECT, []);
    if (!projects.length) fail('REQUIRED_VALUE', '请先填写项目名称；空白模板不能直接导入。', '项目信息', 2, '项目名称');
    if (projects.length > 1) fail('MULTIPLE_PROJECTS', '一次只能导入一个项目，请只保留一行项目信息。', '项目信息', projects[1].row, '项目名称');
    const stages = readTable(workbook, '阶段计划', STAGES, OPTIONAL_STAGE_COLUMNS);
    if (stages.length > LIMITS.stages) fail('TOO_MANY_STAGES', '一个项目最多导入 100 个阶段。', '阶段计划', stages[LIMITS.stages].row, '阶段名称');
    validateStageIds(stages);
    return { project: projects[0].value, stages: stages.map(stage => stage.value) };
  }

  function makeSheet(specs, rows) {
    const sheet = {}, end = Math.max(rows.length, 1);
    specs.forEach((spec, c) => { sheet[XLSX.utils.encode_cell({ r: 0, c })] = { t: 's', v: spec[1] }; });
    rows.forEach((row, index) => specs.forEach((spec, c) => {
      const value = row[spec[0]];
      if (blank(value)) return;
      // Explicit string cells prevent =, +, -, @ text from becoming formulas.
      sheet[XLSX.utils.encode_cell({ r: index + 1, c })] = spec[2] === 'number' ? { t: 'n', v: parseValue({ v: value }, spec, false, '项目信息', index + 2) } : { t: 's', v: String(value) };
    }));
    sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: end, c: specs.length - 1 } });
    sheet['!cols'] = specs.map(spec => ({ wch: ['desc', 'deliverable'].includes(spec[0]) ? 44 : ['name', 'client', 'id'].includes(spec[0]) ? 26 : 18 }));
    return sheet;
  }
  function write(data, options) {
    requireLibrary();
    const template = !!options?.template, project = data?.project || {}, stages = Array.isArray(data?.stages) ? data.stages : [];
    if (!template && stages.length > LIMITS.stages) fail('TOO_MANY_STAGES', '一个项目最多导出 100 个阶段。', '阶段计划', 102, '阶段名称');
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, makeSheet(PROJECT, template ? [{}] : [project]), '项目信息');
    XLSX.utils.book_append_sheet(workbook, makeSheet(STAGES, template ? [{}] : stages), '阶段计划');
    if (!template) {
      inspectCells(workbook);
      const rows = readTable(workbook, '项目信息', PROJECT, []);
      if (!rows.length) fail('REQUIRED_VALUE', '请填写项目名称后再导出。', '项目信息', 2, '项目名称');
      validateStageIds(readTable(workbook, '阶段计划', STAGES, OPTIONAL_STAGE_COLUMNS));
    }
    const result = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true, bookSST: false }));
    if (result.length > LIMITS.fileBytes) fail('FILE_TOO_LARGE', '导出的项目计划超过 5 MiB，请减少超长说明。');
    return result;
  }
  return Object.freeze({ read, write, readWorkbook, PlanExcelError, LIMITS, headers: Object.freeze({ project: PROJECT.map(spec => spec[1]), stages: STAGES.map(spec => spec[1]) }), version: '1.0.0' });
});
