'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PlanExcel = require('../public/plan-excel');
const XLSX = require('../public/vendor/xlsx.mini.min.js');

const PROJECT = [...PlanExcel.headers.project], STAGES = [...PlanExcel.headers.stages];
const projectRow = ['虚构交付项目', '虚构客户', '2026-10-01', '2026-11-30', 12.5, '范围说明'];
const stageRow = ['stage-1', '需求确认', '2026-10-01', '2026-10-12', '演示经理', '进行中', null, '需求确认书'];
const sample = () => ({ project: { name: '虚构交付项目', client: '虚构客户', startDate: '2026-10-01', planEnd: '2026-11-30', estDays: 12.5, desc: '范围说明' }, stages: [{ id: 'stage-1', name: '需求确认', planStart: '2026-10-01', planDate: '2026-10-12', ownerName: '演示经理', status: '进行中', actualDate: null, deliverable: '需求确认书' }] });
function book(projectRows = [PROJECT, projectRow], stageRows = [STAGES, stageRow]) {
  const workbook = XLSX.utils.book_new();
  if (projectRows) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(projectRows), '项目信息');
  if (stageRows) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(stageRows), '阶段计划');
  return workbook;
}
function encode(workbook) { return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true })); }
async function rejects(workbook, code, location) {
  await assert.rejects(PlanExcel.read(encode(workbook)), error => {
    assert.equal(error.code, code);
    assert.equal(error.name, 'PlanExcelError');
    if (location) for (const [key, value] of Object.entries(location)) assert.equal(error.issues[0][key], value);
    assert.ok(error.message.length > 0);
    return true;
  });
}

test('官方固定版本库生成真实 XLSX，并可无损往返项目和阶段', async () => {
  assert.equal(XLSX.version, '0.20.3');
  const original = sample(), before = JSON.stringify(original), bytes = PlanExcel.write(original);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('hex'), '504b0304');
  assert.deepEqual(await PlanExcel.read(bytes), original);
  assert.deepEqual(await PlanExcel.read(bytes.buffer), original);
  assert.equal(JSON.stringify(original), before, '不修改调用方对象');
  const container = new Uint8Array(bytes.length + 20); container.set(bytes, 9);
  assert.deepEqual(await PlanExcel.read(container.subarray(9, 9 + bytes.length)), original, '尊重输入视图偏移');
});

test('空模板只有两张表的标题与一空数据行，不含示例业务', async () => {
  const bytes = PlanExcel.write(sample(), { template: true }), workbook = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(workbook.SheetNames, ['项目信息', '阶段计划']);
  for (const sheet of Object.values(workbook.Sheets)) {
    assert.equal(XLSX.utils.decode_range(sheet['!ref']).e.r, 1);
    assert.ok(Object.keys(sheet).filter(key => key[0] !== '!').every(key => XLSX.utils.decode_cell(key).r === 0));
  }
  await assert.rejects(PlanExcel.read(bytes), error => error.code === 'REQUIRED_VALUE' && error.issues[0].row === 2);
});

test('空白保留 null，0 人天与未知区分，阶段 ID 列可省略', async () => {
  const result = await PlanExcel.read(encode(book([PROJECT, ['项目', '  ', null, '', 0, '']], [STAGES.slice(1), ['阶段', null, null, ' ', null, null, '']])));
  assert.deepEqual(result.project, { name: '项目', client: null, startDate: null, planEnd: null, estDays: 0, desc: null });
  assert.deepEqual(result.stages[0], { id: null, name: '阶段', planStart: null, planDate: null, ownerName: null, status: null, actualDate: null, deliverable: null });
  assert.deepEqual(await PlanExcel.read(PlanExcel.write(result)), result);
  const blankDays = sample(); blankDays.project.estDays = '   ';
  assert.equal((await PlanExcel.read(PlanExcel.write(blankDays))).project.estDays, null, '导出空白人天不能变为 0');
  blankDays.project.estDays = true;
  assert.throws(() => PlanExcel.write(blankDays), { code: 'INVALID_NUMBER' });
});

test('数值日期、1904 日期系统和 ISO 文本日期统一为日历日期', async () => {
  const workbook = book();
  workbook.Sheets['项目信息'].C2 = { t: 'n', v: 46296, z: 'yyyy-mm-dd' }; // 2026-10-01
  workbook.Sheets['阶段计划'].G2 = { t: 'n', v: 46307.5, z: 'yyyy-mm-dd hh:mm' };
  const result = await PlanExcel.read(encode(workbook));
  assert.equal(result.project.startDate, '2026-10-01');
  assert.equal(result.stages[0].actualDate, '2026-10-12');
  const old = book([PROJECT, ['项目', null, 0, 1, null, null]], [STAGES]);
  old.Workbook = { WBProps: { date1904: true } };
  const dates = await PlanExcel.read(encode(old));
  assert.equal(dates.project.startDate, '1904-01-01');
  assert.equal(dates.project.planEnd, '1904-01-02');
});

test('日期、人天和状态校验定位到实际行列', async () => {
  await rejects(book([PROJECT, ['项目', null, '2026-02-30', null, null, null]]), 'INVALID_DATE', { sheet: '项目信息', row: 2, column: '开始日期' });
  await rejects(book([PROJECT, ['项目', null, '2026-12-01', '2026-11-01', null, null]]), 'DATE_ORDER', { row: 2, column: '计划完成' });
  await rejects(book([PROJECT, ['项目', null, null, null, -1, null]]), 'INVALID_NUMBER', { row: 2, column: '预计总投入人天' });
  const row = stageRow.slice(); row[5] = '差不多完成';
  await rejects(book(undefined, [STAGES, [], [], row]), 'INVALID_STATUS', { sheet: '阶段计划', row: 4, column: '状态' });
  const bad1900 = book([PROJECT, ['项目', null, 60, null, null, null]]);
  await rejects(bad1900, 'INVALID_DATE', { column: '开始日期' });
});

test('公式在任何工作表中均拒绝，包含有缓存值的公式', async () => {
  const workbook = book(); workbook.Sheets['项目信息'].E2 = { t: 'n', v: 5, f: '2+3' };
  await rejects(workbook, 'FORMULA_NOT_ALLOWED', { sheet: '项目信息', row: 2, column: 'E' });
  const notes = book(); XLSX.utils.book_append_sheet(notes, { A1: { t: 'n', v: 7, f: '1+6' }, '!ref': 'A1' }, '说明');
  await rejects(notes, 'FORMULA_NOT_ALLOWED', { sheet: '说明', row: 1, column: 'A' });
});

test('所有导出文本显式为字符串，公式样式的文字不会成为公式', async () => {
  const data = sample(); data.project.name = '=HYPERLINK("https://example.invalid")'; data.project.desc = '+SUM(1,2)';
  data.stages[0].name = '@数据'; data.stages[0].deliverable = '-1+2';
  const bytes = PlanExcel.write(data), workbook = XLSX.read(bytes, { type: 'array', cellFormula: true });
  for (const [sheet, address] of [['项目信息', 'A2'], ['项目信息', 'F2'], ['阶段计划', 'B2'], ['阶段计划', 'H2']]) {
    assert.equal(workbook.Sheets[sheet][address].t, 's');
    assert.equal(workbook.Sheets[sheet][address].f, undefined);
  }
  assert.deepEqual(await PlanExcel.read(bytes), data);
});

test('重复、缺失与无表头数据列明确报错，不猜测列含义', async () => {
  const duplicate = PROJECT.slice(); duplicate[1] = '项目名称';
  await rejects(book([duplicate, projectRow]), 'DUPLICATE_HEADER', { row: 1, column: 'B' });
  await rejects(book([PROJECT.filter(value => value !== '计划完成'), projectRow]), 'MISSING_HEADER', { row: 1, column: '计划完成' });
  await rejects(book([PROJECT.concat('陌生列'), projectRow]), 'UNKNOWN_HEADER', { row: 1, column: 'G' });
  await rejects(book([PROJECT, projectRow.concat('无标题内容')]), 'MISSING_HEADER', { row: 2, column: 'G' });
  await rejects(book(null), 'MISSING_SHEET', { sheet: '项目信息' });
});

test('跳过空行，项目多行与阶段缺名称保持源 Excel 行定位', async () => {
  const result = await PlanExcel.read(encode(book([PROJECT, [], projectRow], [STAGES, [], [], stageRow, []])));
  assert.equal(result.stages.length, 1);
  await rejects(book([PROJECT, projectRow, [], projectRow]), 'MULTIPLE_PROJECTS', { sheet: '项目信息', row: 4 });
  const missing = stageRow.slice(); missing[1] = '';
  await rejects(book(undefined, [STAGES, [], missing]), 'REQUIRED_VALUE', { sheet: '阶段计划', row: 3, column: '阶段名称' });
});

test('允许 100 阶段，超过上限及重复 ID 定位到冲突行', async () => {
  const rows = Array.from({ length: 100 }, (_, index) => [`id-${index}`, `阶段 ${index}`, null, null, null, null, null, null]);
  assert.equal((await PlanExcel.read(encode(book(undefined, [STAGES, ...rows])))).stages.length, 100);
  await rejects(book(undefined, [STAGES, [], ...rows, ['id-101', '第 101 个']]), 'TOO_MANY_STAGES', { row: 103, column: '阶段名称' });
  await rejects(book(undefined, [STAGES, stageRow, [], stageRow]), 'DUPLICATE_STAGE_ID', { row: 4, column: '阶段ID' });
  assert.throws(() => PlanExcel.write({ project: sample().project, stages: Array.from({ length: 101 }, () => sample().stages[0]) }), { code: 'TOO_MANY_STAGES' });
  assert.throws(() => PlanExcel.write({ project: sample().project, stages: [sample().stages[0], sample().stages[0]] }), { code: 'DUPLICATE_STAGE_ID' });
});

test('拒绝过大文件、伪 XLSX、异常 ZIP 与超大解压声明', async () => {
  await assert.rejects(PlanExcel.read(new Uint8Array(PlanExcel.LIMITS.fileBytes + 1)), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(PlanExcel.read(new Uint8Array()), { code: 'EMPTY_FILE' });
  await assert.rejects(PlanExcel.read(new TextEncoder().encode('项目名称,客户名称\n项目,客户')), { code: 'INVALID_FORMAT' });
  const bytes = encode(book()), edited = bytes.slice(), view = new DataView(edited.buffer);
  let central = -1;
  for (let i = 0; i < edited.length - 46; i++) if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
  assert.ok(central > 0); view.setUint32(central + 24, PlanExcel.LIMITS.expandedBytes + 1, true);
  await assert.rejects(PlanExcel.read(edited), { code: 'FILE_TOO_LARGE' });
  await assert.rejects(PlanExcel.read(bytes.slice(0, bytes.length - 12)), { code: 'INVALID_FORMAT' });
});

test('浏览器全局入口与 Node 导入共用本地库，不依赖网络', async () => {
  const context = vm.createContext({ console, TextDecoder, TextEncoder, ArrayBuffer, Uint8Array, DataView });
  for (const file of ['vendor/xlsx.mini.min.js', 'plan-excel.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', file), 'utf8'), context);
  assert.equal(typeof context.PlanExcel.read, 'function');
  assert.equal(typeof context.PlanExcel.write, 'function');
  assert.deepEqual(await PlanExcel.read(context.PlanExcel.write(sample())), sample());
});
