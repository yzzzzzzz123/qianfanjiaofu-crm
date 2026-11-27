'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const WorkloadExcel = require('../public/workload-excel.js');
const PlanExcel = require('../public/plan-excel.js');
const XLSX = require('../public/vendor/xlsx.mini.min.js');

const HEADERS = [...WorkloadExcel.headers];
const row = ['item-1', '交付准备', '需求梳理', '梳理确认范围并形成记录', 1.2345, 'PM', '含一次确认'];
const sample = () => ({ items: [{ id: 'item-1', module: '交付准备', name: '需求梳理', description: '梳理确认范围并形成记录', days: 1.2345, role: 'PM', note: '含一次确认' }] });
function book(rows = [HEADERS, row], name = '工作量清单') {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  return workbook;
}
function encode(workbook) { return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true })); }
async function rejects(workbook, code, location) {
  await assert.rejects(WorkloadExcel.read(encode(workbook)), error => {
    assert.equal(error.name, 'WorkloadExcelError');
    assert.equal(error.code, code);
    for (const [key, value] of Object.entries(location || {})) assert.equal(error.issues[0][key], value);
    assert.ok(error.message);
    return true;
  });
}

test('工作量清单真实 XLSX 往返且不修改输入，兼容 ArrayBuffer 与偏移视图', async () => {
  const data = sample(), before = JSON.stringify(data), bytes = WorkloadExcel.write(data);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('hex'), '504b0304');
  assert.deepEqual(await WorkloadExcel.read(bytes), data);
  assert.deepEqual(await WorkloadExcel.read(bytes.buffer), data);
  const container = new Uint8Array(bytes.length + 24); container.set(bytes, 11);
  assert.deepEqual(await WorkloadExcel.read(container.subarray(11, 11 + bytes.length)), data);
  assert.equal(JSON.stringify(data), before);
  assert.ok(Object.isFrozen(WorkloadExcel.headers));
});

test('空模板只含中文标题与空数据行，空清单读取不生成业务或清单 ID', async () => {
  const bytes = WorkloadExcel.write(sample(), { template: true }), workbook = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(workbook.SheetNames, ['工作量清单']);
  const sheet = workbook.Sheets['工作量清单'];
  assert.equal(sheet['!ref'], 'A1:G2');
  assert.ok(Object.keys(sheet).filter(key => key[0] !== '!').every(key => XLSX.utils.decode_cell(key).r === 0));
  assert.deepEqual(await WorkloadExcel.read(bytes), { items: [] });
  assert.deepEqual(await WorkloadExcel.read(WorkloadExcel.write({ items: [] })), { items: [] });
});

test('未知人天空白保 null，显式 0 保持 0，清单 ID 列允许省略', async () => {
  const rows = [HEADERS.slice(1), ['模块', '未知项', ' ', '  ', '开发', null], [null, '零投入项', null, 0, '实施', '']];
  const result = await WorkloadExcel.read(encode(book(rows)));
  assert.deepEqual(result.items[0], { id: null, module: '模块', name: '未知项', description: null, days: null, role: '开发', note: null });
  assert.deepEqual(result.items[1], { id: null, module: null, name: '零投入项', description: null, days: 0, role: '实施', note: null });
  assert.deepEqual(await WorkloadExcel.read(WorkloadExcel.write(result)), result);
  const data = sample(); data.items[0].days = '   ';
  assert.equal((await WorkloadExcel.read(WorkloadExcel.write(data))).items[0].days, null);
});

test('四位小数人天校验不静默舍入，容忍数值运算的浮点误差', async () => {
  for (const [value, expected] of [[0.0001, 0.0001], ['1.23000', 1.23], ['.5000', 0.5], [0.1 + 0.2, 0.3]]) {
    const copy = row.slice(); copy[4] = value;
    assert.equal((await WorkloadExcel.read(encode(book([HEADERS, copy])))).items[0].days, expected);
  }
  for (const value of [0.00001, '1.23456']) {
    const copy = row.slice(); copy[4] = value;
    await rejects(book([HEADERS, [], copy]), 'NUMBER_PRECISION', { row: 3, column: '预计人天' });
  }
  for (const value of [-1, true, '1e2', '约 2', 'Infinity']) {
    const copy = row.slice(); copy[4] = value;
    await rejects(book([HEADERS, copy]), 'INVALID_NUMBER', { row: 2, column: '预计人天' });
  }
  for (const value of [Infinity, NaN, true]) {
    const data = sample(); data.items[0].days = value;
    assert.throws(() => WorkloadExcel.write(data), { code: 'INVALID_NUMBER' });
  }
});

test('仅允许交付投入角色，空白与销售均拒绝且定位实际源行', async () => {
  for (const role of WorkloadExcel.roles) {
    const data = sample(); data.items[0].role = role;
    assert.equal((await WorkloadExcel.read(WorkloadExcel.write(data))).items[0].role, role);
  }
  for (const role of ['销售', '售前', 'pm']) {
    const copy = row.slice(); copy[5] = role;
    await rejects(book([HEADERS, [], copy]), 'INVALID_ROLE', { sheet: '工作量清单', row: 3, column: '投入角色' });
  }
  const missingRole = row.slice(); missingRole[5] = '';
  await rejects(book([HEADERS, missingRole]), 'REQUIRED_VALUE', { column: '投入角色' });
  const missingName = row.slice(); missingName[2] = null;
  await rejects(book([HEADERS, [], missingName]), 'REQUIRED_VALUE', { row: 3, column: '工作项' });
});

test('优先指定工作量表，无指定表时仅以首张表正确表头兼容', async () => {
  assert.deepEqual(await WorkloadExcel.read(encode(book(undefined, '交付估算'))), sample());
  const workbook = book([['文字说明'], ['仅用于说明']], '说明');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([HEADERS, row]), '工作量清单');
  assert.deepEqual(await WorkloadExcel.read(encode(workbook)), sample());
  const wrongFirst = book([['不匹配表头']], '说明');
  XLSX.utils.book_append_sheet(wrongFirst, XLSX.utils.aoa_to_sheet([HEADERS, row]), '其他清单');
  await rejects(wrongFirst, 'MISSING_HEADER', { sheet: '说明', row: 1 });
  const namedInvalid = book();
  XLSX.utils.book_append_sheet(namedInvalid, XLSX.utils.aoa_to_sheet([['错误表头']]), '其他说明');
  assert.deepEqual(await WorkloadExcel.read(encode(namedInvalid)), sample(), '额外表内容不参与业务解析');
});

test('所有工作表公式均拒绝，包括不参与清单解析的额外表与缓存值', async () => {
  const workbook = book(); workbook.Sheets['工作量清单'].E2 = { t: 'n', v: 3, f: '1+2' };
  await rejects(workbook, 'FORMULA_NOT_ALLOWED', { sheet: '工作量清单', row: 2, column: 'E' });
  const extra = book();
  XLSX.utils.book_append_sheet(extra, { A1: { t: 'n', v: 5, f: '2+3' }, '!ref': 'A1' }, '说明');
  await rejects(extra, 'FORMULA_NOT_ALLOWED', { sheet: '说明', row: 1, column: 'A' });
});

test('导出文本显式字符串，公式样式文字可往返且不能执行', async () => {
  const data = sample();
  data.items[0].module = '=SUM(1,2)'; data.items[0].name = '@工作项'; data.items[0].description = '+内容'; data.items[0].note = '-范围';
  const bytes = WorkloadExcel.write(data), sheet = XLSX.read(bytes, { type: 'array', cellFormula: true }).Sheets['工作量清单'];
  for (const address of ['A2', 'B2', 'C2', 'D2', 'F2', 'G2']) {
    assert.equal(sheet[address].t, 's'); assert.equal(sheet[address].f, undefined);
  }
  assert.equal(sheet.E2.t, 'n');
  assert.deepEqual(await WorkloadExcel.read(bytes), data);
});

test('缺失重复陌生表头、无标题数据及合并区域明确报错', async () => {
  const duplicate = HEADERS.slice(); duplicate[1] = '工作项';
  await rejects(book([duplicate, row]), 'DUPLICATE_HEADER', { row: 1, column: 'C' });
  await rejects(book([HEADERS.filter(value => value !== '预计人天'), row]), 'MISSING_HEADER', { row: 1, column: '预计人天' });
  await rejects(book([HEADERS.concat('报价'), row]), 'UNKNOWN_HEADER', { row: 1, column: 'H' });
  await rejects(book([HEADERS, row.concat('额外内容')]), 'MISSING_HEADER', { row: 2, column: 'H' });
  const merged = book(); merged.Sheets['工作量清单']['!merges'] = [{ s: { r: 1, c: 1 }, e: { r: 2, c: 1 } }];
  await rejects(merged, 'MERGED_CELLS', { sheet: '工作量清单' });
});

test('跳过空行且上限按 200 工作项计算，重复 ID 与数字 ID 报错', async () => {
  const rows = Array.from({ length: 200 }, (_, index) => [`id-${index}`, null, `工作项 ${index}`, null, null, '其他', null]);
  assert.equal((await WorkloadExcel.read(encode(book([HEADERS, [], ...rows])))).items.length, 200);
  await rejects(book([HEADERS, [], ...rows, row]), 'TOO_MANY_ITEMS', { row: 203, column: '工作项' });
  await rejects(book([HEADERS, row, [], row]), 'DUPLICATE_ITEM_ID', { row: 4, column: '清单ID' });
  const numberId = row.slice(); numberId[0] = 12345;
  await rejects(book([HEADERS, numberId]), 'INVALID_ID', { row: 2, column: '清单ID' });
  assert.throws(() => WorkloadExcel.write({ items: Array.from({ length: 201 }, () => sample().items[0]) }), { code: 'TOO_MANY_ITEMS' });
  assert.throws(() => WorkloadExcel.write({ items: [sample().items[0], sample().items[0]] }), { code: 'DUPLICATE_ITEM_ID' });
  assert.throws(() => WorkloadExcel.write({ items: [{}] }), { code: 'REQUIRED_VALUE' });
});

test('与计划模块共用文件及 ZIP 上限，拒绝损坏、伪装和超大解压声明', async () => {
  assert.equal(typeof PlanExcel.readWorkbook, 'function');
  assert.equal(WorkloadExcel.LIMITS.fileBytes, PlanExcel.LIMITS.fileBytes);
  await assert.rejects(WorkloadExcel.read(new Uint8Array(WorkloadExcel.LIMITS.fileBytes + 1)), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(WorkloadExcel.read(new Uint8Array()), { code: 'EMPTY_FILE' });
  await assert.rejects(WorkloadExcel.read(new TextEncoder().encode('工作项,预计人天\n清单,1')), { code: 'INVALID_FORMAT' });
  const bytes = encode(book()), edited = bytes.slice(), view = new DataView(edited.buffer);
  let central = -1;
  for (let i = 0; i < edited.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
  assert.ok(central > 0); view.setUint32(central + 24, PlanExcel.LIMITS.expandedBytes + 1, true);
  await assert.rejects(WorkloadExcel.read(edited), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(WorkloadExcel.read(bytes.slice(0, bytes.length - 12)), { code: 'INVALID_FORMAT' });
});

test('浏览器全局依赖顺序可离线运行，缺组件给明确错误', async () => {
  const context = vm.createContext({ console, TextDecoder, TextEncoder, ArrayBuffer, Uint8Array, DataView });
  for (const file of ['vendor/xlsx.mini.min.js', 'plan-excel.js', 'workload-excel.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'), context);
  assert.equal(typeof context.WorkloadExcel.read, 'function');
  assert.deepEqual(await WorkloadExcel.read(context.WorkloadExcel.write(sample())), sample());
  const missing = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/workload-excel.js'), 'utf8'), missing);
  assert.throws(() => missing.WorkloadExcel.write({}, { template: true }), { code: 'LIBRARY_MISSING' });
});
