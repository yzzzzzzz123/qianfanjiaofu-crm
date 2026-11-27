/* Local workload-list XLSX interchange. No app state, storage, or network access. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/xlsx.mini.min.js'), require('./plan-excel.js'));
  else if (typeof define === 'function' && define.amd) define(['xlsx', './plan-excel'], factory);
  else root.WorkloadExcel = factory(root.XLSX, root.PlanExcel);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (XLSX, PlanExcel) {
  'use strict';

  const SHEET = '工作量清单';
  const FIELDS = Object.freeze([
    ['id', '清单ID'], ['module', '模块'], ['name', '工作项'], ['description', '工作内容与交付物'],
    ['days', '预计人天'], ['role', '投入角色'], ['note', '备注与边界']
  ]);
  const headers = Object.freeze(FIELDS.map(field => field[1]));
  const roles = Object.freeze(['PM', '开发', '实施', '其他']);
  const LIMITS = Object.freeze({ fileBytes: 5 * 1024 * 1024, expandedBytes: 20 * 1024 * 1024, items: 200, decimals: 4, textLength: 32767 });

  class WorkloadExcelError extends Error {
    constructor(code, issues) {
      super(issues.map(issue => [issue.sheet, issue.row ? '第 ' + issue.row + ' 行' : '', issue.column ? '「' + issue.column + '」' : '', issue.message].filter(Boolean).join('：')).join('\n'));
      this.name = 'WorkloadExcelError'; this.code = code; this.issues = issues;
    }
  }
  function fail(code, message, sheet, row, column) {
    throw new WorkloadExcelError(code, [{ sheet: sheet || null, row: row || null, column: column || null, message }]);
  }
  function requireLibrary() {
    if (!XLSX || typeof XLSX.write !== 'function' || !PlanExcel || typeof PlanExcel.readWorkbook !== 'function') fail('LIBRARY_MISSING', 'Excel 组件尚未加载，请刷新页面后重试。');
  }
  function blank(value) { return value == null || typeof value === 'string' && !value.trim(); }
  function parseDays(value, sheet, row) {
    if (blank(value)) return null;
    const text = typeof value === 'string' ? value.trim() : null;
    if (typeof value !== 'number' && (text === null || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text))) fail('INVALID_NUMBER', '预计人天须为大于或等于 0 的数字；未知请留空。', sheet, row, '预计人天');
    const number = Number(value), scaled = number * 10000, rounded = Math.round(scaled);
    if (!Number.isFinite(number) || number < 0 || !Number.isSafeInteger(rounded)) fail('INVALID_NUMBER', '预计人天无效或数值过大。', sheet, row, '预计人天');
    const decimals = text && text.includes('.') ? text.split('.')[1].replace(/0+$/, '').length : 0;
    if (decimals > LIMITS.decimals || Math.abs(scaled - rounded) > Number.EPSILON * Math.max(1, Math.abs(scaled)) * 8) fail('NUMBER_PRECISION', '预计人天最多保留 4 位小数，请核对后再导入。', sheet, row, '预计人天');
    return rounded / 10000;
  }
  function parseValue(cell, field, sheet, row) {
    const [key, title] = field, value = cell && cell.v;
    if (cell && cell.t === 'e') fail('CELL_ERROR', '单元格包含 Excel 错误值，请改为实际填写内容。', sheet, row, title);
    if (key === 'days') return parseDays(value, sheet, row);
    if (blank(value)) return null;
    if (key === 'id' && typeof value !== 'string') fail('INVALID_ID', '清单 ID 必须为文本，请保留导出时的原值；新增工作项请留空。', sheet, row, title);
    if (typeof value !== 'string' && typeof value !== 'number') fail('INVALID_TEXT', '请填写文本内容。', sheet, row, title);
    const text = String(value).trim();
    if (text.length > LIMITS.textLength) fail('TEXT_TOO_LONG', '单元格文本过长。', sheet, row, title);
    if (key === 'role' && !roles.includes(text)) fail('INVALID_ROLE', '投入角色只能为 PM、开发、实施、其他；销售不计入投入。', sheet, row, title);
    return text;
  }
  function parseTable(workbook) {
    const sheetName = workbook.Sheets[SHEET] ? SHEET : workbook.SheetNames[0], sheet = workbook.Sheets[sheetName];
    if (!sheet) fail('MISSING_SHEET', '缺少工作量清单工作表，请使用模板。', SHEET);
    if (sheet['!merges'] && sheet['!merges'].length) fail('MERGED_CELLS', '工作量清单不支持合并单元格，请先取消合并。', sheetName);
    const titles = new Map(), rows = new Map();
    for (const address of Object.keys(sheet)) {
      if (address[0] === '!') continue;
      const cell = sheet[address], position = XLSX.utils.decode_cell(address);
      if (position.r === 0) {
        if (blank(cell.v)) continue;
        const title = String(cell.v).replace(/^\uFEFF/, '').trim();
        if (titles.has(title)) fail('DUPLICATE_HEADER', '表头重复：' + title, sheetName, 1, XLSX.utils.encode_col(position.c));
        titles.set(title, position.c);
      } else if (!blank(cell.v)) {
        if (!rows.has(position.r)) rows.set(position.r, new Map());
        rows.get(position.r).set(position.c, cell);
      }
    }
    for (const [key, title] of FIELDS) if (key !== 'id' && !titles.has(title)) fail('MISSING_HEADER', '缺少必需列「' + title + '」，请保留模板表头。', sheetName, 1, title);
    for (const [title, column] of titles) if (!headers.includes(title)) fail('UNKNOWN_HEADER', '不识别的列「' + title + '」，请使用模板表头。', sheetName, 1, XLSX.utils.encode_col(column));
    const allowed = new Set(titles.values()), ids = new Set(), items = [];
    for (const [index, cells] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
      const row = index + 1;
      if (items.length >= LIMITS.items) fail('TOO_MANY_ITEMS', '一份工作量清单最多导入 200 个工作项。', sheetName, row, '工作项');
      for (const column of cells.keys()) if (!allowed.has(column)) fail('MISSING_HEADER', '这一列有数据但没有表头。', sheetName, row, XLSX.utils.encode_col(column));
      const item = {};
      for (const field of FIELDS) item[field[0]] = parseValue(cells.get(titles.get(field[1])), field, sheetName, row);
      if (!item.name) fail('REQUIRED_VALUE', '工作项不能为空。', sheetName, row, '工作项');
      if (!item.role) fail('REQUIRED_VALUE', '请选择投入角色：PM、开发、实施、其他。', sheetName, row, '投入角色');
      if (item.id && ids.has(item.id)) fail('DUPLICATE_ITEM_ID', '清单 ID 重复，请核对工作项。', sheetName, row, '清单ID');
      if (item.id) ids.add(item.id);
      items.push(item);
    }
    return { items };
  }
  async function read(input) {
    requireLibrary();
    let workbook;
    try { workbook = PlanExcel.readWorkbook(input); }
    catch (error) {
      if (error.issues) throw new WorkloadExcelError(error.code, error.issues.map(issue => ({ ...issue, message: issue.message.replace(/项目计划/g, '工作量清单').replace(/计划导入/g, '工作量清单导入') })));
      throw error;
    }
    return parseTable(workbook);
  }
  function write(data, options) {
    requireLibrary();
    const template = !!options?.template;
    if (!template && !Array.isArray(data?.items)) fail('INVALID_INPUT', '请传入工作量清单 items 数组。');
    const items = template ? [] : data.items;
    if (items.length > LIMITS.items) fail('TOO_MANY_ITEMS', '一份工作量清单最多导出 200 个工作项。', SHEET, 202, '工作项');
    const sheet = {};
    headers.forEach((title, c) => { sheet[XLSX.utils.encode_cell({ r: 0, c })] = { t: 's', v: title }; });
    items.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('INVALID_INPUT', '工作项必须为对象。', SHEET, index + 2, '工作项');
      if (blank(item.name)) fail('REQUIRED_VALUE', '工作项不能为空。', SHEET, index + 2, '工作项');
      if (blank(item.role)) fail('REQUIRED_VALUE', '请选择投入角色：PM、开发、实施、其他。', SHEET, index + 2, '投入角色');
      FIELDS.forEach((field, c) => {
        const value = parseValue({ v: item[field[0]] }, field, SHEET, index + 2);
        if (value === null) return;
        // Explicit string cells preserve =, +, -, @ as text rather than formulas.
        sheet[XLSX.utils.encode_cell({ r: index + 1, c })] = field[0] === 'days' ? { t: 'n', v: value, z: '0.####' } : { t: 's', v: value };
      });
    });
    sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, items.length), c: headers.length - 1 } });
    sheet['!cols'] = FIELDS.map(([key]) => ({ wch: ['description', 'note'].includes(key) ? 48 : ['name', 'module', 'id'].includes(key) ? 26 : 18 }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, SHEET);
    if (!template) parseTable(workbook);
    const result = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true, bookSST: false }));
    if (result.length > LIMITS.fileBytes) fail('FILE_TOO_LARGE', '导出的工作量清单超过 5 MiB，请减少超长说明。');
    return result;
  }
  return Object.freeze({ read, write, headers, roles, LIMITS, WorkloadExcelError, version: '1.0.0' });
});
