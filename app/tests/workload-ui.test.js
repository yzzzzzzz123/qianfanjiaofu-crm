'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const WorkloadExcel = require('../public/workload-excel.js');
const FormGuard = require('../public/form-guard.js');

const source = fs.readFileSync(path.join(__dirname, '../public/workload.js'), 'utf8');
const appSource = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const escapeSource = appSource.split('\n').find(line => line.startsWith('const esc = '));
const closeSource = appSource.split('\n').find(line => line.startsWith('function closeModal('));
const plain = value => JSON.parse(JSON.stringify(value));
const item = (overrides = {}) => ({ id: 'i1', module: '交付准备', name: '需求确认', description: '范围记录', days: 1.25, role: 'PM', note: '一次确认', ...overrides });
const workload = (overrides = {}) => ({ version: 'w1', items: [item()], attachments: [], baseline: null, history: [], updatedAt: null, ...overrides });
const project = () => ({ id: 'p1', name: '虚构项目', estDays: 10, _version: 'p-v1', closed: null });

function harness({ request = async () => workload(), p = project(), refresh = async () => {}, excel = WorkloadExcel } = {}) {
  const nodes = new Map(), queued = [], requests = [], notices = [], toasts = [], modals = [], formEvents = new Map(), confirmations = [];
  let fields = [], renders = 0, nextId = 0;
  function node() {
    return { innerHTML: '', textContent: '', className: '', value: '', hidden: false, disabled: false, isConnected: true,
      style: {}, dataset: {}, classList: { add() {} }, focus() { this.focusCount = (this.focusCount || 0) + 1; },
      click() { this.clickCount = (this.clickCount || 0) + 1; }, scrollIntoView() { this.scrollCount = (this.scrollCount || 0) + 1; },
      querySelector() { return { focus() {} }; }, prepend() {}, addEventListener() {} };
  }
  const modalNode = node(), form = { ...node(), children: [], closest: () => modalNode,
    prepend(child) { this.children.unshift(child); }, querySelectorAll: () => fields,
    requestSubmit() { this.submitRequested = (this.submitRequested || 0) + 1; },
    addEventListener(type, callback) { formEvents.set(type, callback); } };
  nodes.set('mform', form);
  const document = { getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); }, createElement: node };
  class MockFileReader {
    readAsDataURL(file) {
      queueMicrotask(async () => {
        if (file.readGate) await file.readGate;
        if (file.readAbort) return this.onabort?.();
        if (file.readError) return this.onerror?.(new Error('模拟文件读取失败'));
        this.result = 'data:' + (file.type || 'application/octet-stream') + ';base64,' + Buffer.from(file.bytes || 'test-file').toString('base64');
        this.onload?.();
      });
    }
  }
  const context = { console, document, window: { WorkloadExcel: excel }, FileReader: MockFileReader, Blob, URL, setTimeout, clearTimeout, saving: false,
    projectSection: 'delivery', projectHistory: {}, authToken: 'test-token',
    projectById: id => id === p.id ? p : null,
    apiJSON: async (url, options = {}) => { requests.push({ url, ...options }); return request(url, options); },
    refreshFromAPI: refresh, render: () => { renders++; }, setNotice: (kind, text) => notices.push({ kind, text }),
    toast: message => toasts.push(message), uid: () => 'new-item-' + (++nextId),
    confirm: () => { throw new Error('工作量关闭不能使用原生确认弹窗'); },
    queueMicrotask: callback => queued.push(callback),
    field: (key, label, type, options) => ({ key, label, type, ...options }),
    openModal: spec => {
      modals.push(spec); const root=document.getElementById('modalRoot');root.innerHTML = 'test-modal-open';spec.onReady?.(form);
      form._closeGuard=FormGuard.attach(form,{root,onDiscard:()=>{root.innerHTML='';},canClose:()=>!context.saving,requestConfirmation:options=>{confirmations.push(options);}});
    }
  };
  vm.createContext(context);
  assert.ok(escapeSource, '使用应用本身的转义函数，避免在测试中复制实现');
  assert.ok(closeSource, '使用应用真实关闭函数验证未保存保护');
  vm.runInContext(escapeSource + '\n' + source + '\n' + closeSource, context);
  return { context, p, form, requests, notices, toasts, modals, confirmations,
    node: id => document.getElementById(id), renders: () => renders,
    setFields(items) { fields = items.flatMap(value => Object.keys(value).filter(key => key !== 'id').map(key => ({ dataset: { rowId: value.id, workloadField: key }, value: value[key] == null ? '' : String(value[key]) }))); },
    change(id, key, value) { const control = fields.find(field => field.dataset.rowId === id && field.dataset.workloadField === key); assert.ok(control); control.value = value; formEvents.get('input')?.({ target: control }); },
    async selectFile(type, file) { const target = document.getElementById('workload' + type + 'File'); target.files = [file]; target.value = file?.name || ''; assert.equal(typeof target.onchange, 'function'); await target.onchange({ target }); },
    async clickTool(action) { const button = { dataset: { wlTool: action } }; const target = { closest: selector => selector === '[data-wl-tool]' ? button : null }; assert.equal(typeof formEvents.get('click'), 'function'); await formEvents.get('click')({ target, preventDefault() {} }); },
    async flushQueued() { while (queued.length) await queued.shift()(); }
  };
}

function localFile(name, bytes, type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const copy = Uint8Array.from(bytes);
  return { name, type, size: copy.length, bytes: copy, arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) };
}

test('清单无明细与未知人天不当作零，明确零及四位小数按真实值汇总', () => {
  const { context: h } = harness();
  assert.deepEqual(plain(h.workloadTotals([])), { total: null, known: 0, missing: 0 });
  assert.deepEqual(plain(h.workloadTotals([item({ days: null })])), { total: null, known: 0, missing: 1 });
  assert.deepEqual(plain(h.workloadTotals([item({ days: 0 })])), { total: 0, known: 0, missing: 0 });
  assert.deepEqual(plain(h.workloadTotals([item({ days: 0.0001 }), item({ id: 'i2', days: 0.3333 })])), { total: 0.3334, known: 0.3334, missing: 0 });
  assert.deepEqual(plain(h.workloadTotals([item({ days: 1.2345 }), item({ id: 'i2', days: null })])), { total: null, known: 1.2345, missing: 1 });
});

test('草稿校验阻断空工作项、重复编号、非法人天、销售角色及超过 200 项', () => {
  const { context: h } = harness();
  for (const days of [null, 0, 0.0001, 1.2345]) assert.doesNotThrow(() => h.validateWorkloadDraft([item({ days })]));
  for (const patch of [{ name: ' ' }, { id: '' }, { id: '含中文' }, { id: 'id/1' }, { id: 'id 1' }, { id: 'x'.repeat(121) }, { days: -1 }, { days: true }, { days: NaN }, { days: Infinity }, { days: '1' }, { days: 0.00001 }, { role: '销售' }]) {
    assert.throws(() => h.validateWorkloadDraft([item(patch)]), /第 1 项/);
  }
  assert.throws(() => h.validateWorkloadDraft([item(), item()]), /编号重复/);
  assert.throws(() => h.validateWorkloadDraft(Array.from({ length: 201 }, (_, index) => item({ id: 'i' + index }))), /最多 200 项/);
});

test('空清单与部分未知显示待补充或待评估，完整明确零允许核对项目预计', async () => {
  for (const [items, expected, reconcile] of [
    [[], /工作量清单待补充/, false],
    [[item({ days: null })], /1 项人天待评估，已填 0 人天/, false],
    [[item({ days: 0 })], /当前清单合计<\/dt><dd>0 人天/, true]
  ]) {
    const h = harness({ request: async () => workload({ items }) });
    await h.context.loadWorkload('p1');
    const html = h.context.viewWorkload(h.p);
    assert.match(html, expected);
    assert.equal(html.includes('data-action="edit-workload-estimate"'), reconcile);
    assert.equal(h.p.estDays, 10);
  }
});

test('工作项、文件名、历史原因和人员名称均使用文本转义，编辑 textarea 不可被闭合', async () => {
  const payload = '</textarea><img src=x onerror="alert(1)"><script>alert(1)</script>';
  const malicious = item({ module: payload, name: payload, description: payload, note: payload });
  const data = workload({ items: [malicious], attachments: [{ id: 'file-1', name: payload, size: 1 }],
    baseline: { at: '2026-10-17', actor: { name: payload }, items: [malicious] },
    history: [{ at: '2026-10-17', actor: { name: payload }, reason: payload, items: [malicious] }] });
  const h = harness({ request: async () => data });
  h.setFields(data.items); await h.context.loadWorkload('p1');
  const view = h.context.viewWorkload(h.p);
  assert.doesNotMatch(view, /<img|<script|<\/textarea>/);
  assert.match(view, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  await h.context.openWorkloadEditor('p1');
  const editor = h.node('workloadEditorRows').innerHTML;
  assert.doesNotMatch(editor, /<img|<script/);
  assert.match(editor, /&lt;\/textarea&gt;/);
});

test('保存清单只更新清单并独立回读，不自动核定预计或覆盖原始基线', async () => {
  const original = workload({ baseline: { at: '2026-10-16', items: [item({ days: 0.5 })] }, updatedAt: '2026-10-16' });
  let current = plain(original), submitted;
  const h = harness({ request: async (url, options) => {
    assert.equal(url, '/api/projects/p1/workload');
    if (options.method === 'PUT') { submitted = JSON.parse(options.body); current = { ...current, items: submitted.items, version: 'w2' }; return { version: 'w2' }; }
    return plain(current);
  } });
  h.setFields(original.items); await h.context.openWorkloadEditor('p1');
  h.change('i1', 'days', '2.125');
  assert.equal(await h.modals[0].onSubmit({ reason: '确认新增交付范围' }), true);
  assert.deepEqual(h.requests.map(call => call.method || 'GET'), ['GET', 'PUT', 'GET']);
  assert.equal(submitted.version, 'w1'); assert.equal(submitted.items[0].days, 2.125);
  assert.equal(Object.hasOwn(submitted, 'estDays'), false); assert.equal(Object.hasOwn(submitted, 'baseline'), false);
  assert.equal(h.p.estDays, 10); assert.equal(current.baseline.items[0].days, 0.5);
  assert.deepEqual(original.items, [item()], '保存过程不得修改读取来源对象');
  assert.match(h.notices.at(-1).text, /预计人天保持原值/);
  assert.equal(h.context.projectSection, 'workload');
});

test('已保存清单修改须填原因，回读不一致保留草稿并阻止盲目重发', async () => {
  const original = workload({ updatedAt: '2026-10-16' });
  const h = harness({ request: async (_url, options) => options.method === 'PUT' ? { version: 'w2' } : plain(original) });
  h.setFields(original.items); await h.context.openWorkloadEditor('p1'); h.change('i1', 'days', '3');
  await assert.rejects(h.modals[0].onSubmit({ reason: '' }), /变更原因/);
  assert.equal(h.requests.length, 1, '未填原因时不得发出写入');
  await assert.rejects(h.modals[0].onSubmit({ reason: '补充范围' }), /保存后回读结果已变化/);
  assert.match(h.node('workloadEditorStatus').textContent, /当前草稿保留/);
  assert.equal(h.node('msave').disabled, true);
  const requestsBeforeRetry = h.requests.length;
  await assert.rejects(h.modals[0].onSubmit({ reason: '再次点击' }), /不要重复提交/);
  assert.equal(h.requests.length, requestsBeforeRetry); assert.equal(h.notices.length, 0); assert.equal(h.p.estDays, 10);
});

test('原始清单与当前清单及变更分开展示，历史倒序不修改来源', async () => {
  const data = workload({ items: [item({ name: '当前工作项', days: 3 })],
    baseline: { at: '2026-10-15', actor: { name: '登记人' }, items: [item({ name: '原始工作项', days: 1 })] },
    history: [
      { at: '2026-10-15', reason: '首次登记原因', items: [item({ days: 1 })] },
      { at: '2026-10-17', reason: '后续变更原因', items: [item({ days: 3 })] }
    ] });
  const before = JSON.stringify(data), h = harness({ request: async () => data }); await h.context.loadWorkload('p1');
  const html = h.context.viewWorkload(h.p);
  assert.match(html, /原始清单（首次登记）<\/dt><dd>1 人天/);
  assert.match(html, /当前清单合计<\/dt><dd>3 人天/);
  assert.match(html, /原始工作项/); assert.match(html, /当前工作项/);
  assert.ok(html.indexOf('后续变更原因') < html.indexOf('首次登记原因'));
  assert.equal(JSON.stringify(data), before);
});

test('清缓存后旧账号迟到 GET 成功或失败均不能覆盖新账号结果', async () => {
  for (const lateFailure of [false, true]) {
    let resolveOld, rejectOld, call = 0;
    const fresh = workload({ version: 'new-account', items: [item({ name: '新账号项目明细' })] });
    const h = harness({ request: async () => ++call === 1 ? new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; }) : fresh });
    const old = h.context.loadWorkload('p1', true);
    h.context.invalidateWorkloads();
    await h.context.loadWorkload('p1', true);
    const rendersBeforeOld = h.renders();
    if (lateFailure) rejectOld(new Error('旧账号读取失败'));
    else resolveOld(workload({ version: 'old-account', items: [item({ name: '旧账号保密明细' })] }));
    assert.equal(await old, undefined);
    assert.equal(h.renders(), rendersBeforeOld, '旧请求不得触发新账号界面重绘');
    const html = h.context.viewWorkload(h.p);
    assert.match(html, /新账号项目明细/); assert.doesNotMatch(html, /旧账号保密明细|旧账号读取失败/);
    await h.context.loadWorkload('p1'); assert.equal(call, 2, '已加载的新账号缓存仍有效');
  }
});

test('同一项目两次读取乱序返回时，只保留后发请求的结果', async () => {
  for (const lateFailure of [false, true]) {
    let resolveOld, rejectOld, calls = 0;
    const latest = workload({ version: 'latest-read', items: [item({ name: '后发请求的明细' })] });
    const h = harness({ request: async () => ++calls === 1 ? new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; }) : latest });
    const old = h.context.loadWorkload('p1', true);
    await h.context.loadWorkload('p1', true);
    const rendersBeforeOld = h.renders();
    if (lateFailure) rejectOld(new Error('旧请求失败'));
    else resolveOld(workload({ items: [item({ name: '旧请求明细' })] }));
    assert.equal(await old, undefined); assert.equal(h.renders(), rendersBeforeOld);
    const cached = await h.context.loadWorkload('p1');
    assert.equal(cached.version, 'latest-read'); assert.equal(cached.items[0].name, '后发请求的明细');
    assert.equal(calls, 2);
  }
});

test('保存并回读完成后，在途旧读取不能覆盖已确认的新清单', async () => {
  for (const lateFailure of [false, true]) {
    const original = workload(); let current = plain(original), reads = 0, resolveOld, rejectOld;
    const h = harness({ request: async (_url, options) => {
      if (options.method === 'PUT') { current = { ...current, items: JSON.parse(options.body).items, version: 'saved-v2' }; return { version: current.version }; }
      if (++reads === 2) return new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
      return plain(current);
    } });
    h.setFields(original.items); await h.context.openWorkloadEditor('p1');
    const pendingOldRead = h.context.loadWorkload('p1', true);
    h.change('i1', 'name', '保存后确认明细'); h.change('i1', 'days', '2.5');
    assert.equal(await h.modals[0].onSubmit({ reason: '确认范围' }), true);
    const rendersBeforeOld = h.renders();
    if (lateFailure) rejectOld(new Error('在途旧读取失败'));
    else resolveOld(original);
    assert.equal(await pendingOldRead, undefined); assert.equal(h.renders(), rendersBeforeOld);
    const cached = await h.context.loadWorkload('p1');
    assert.equal(cached.version, 'saved-v2'); assert.equal(cached.items[0].name, '保存后确认明细');
    assert.equal(cached.items[0].days, 2.5); assert.equal(reads, 3);
    assert.equal(h.p.estDays, 10);
  }
});

test('核定预计需独立确认，未知人天不能核定，提交带两个版本并回读项目', async () => {
  const incomplete = harness({ request: async () => workload({ items: [item({ days: null })] }) });
  await incomplete.context.reconcileWorkload('p1');
  assert.equal(incomplete.modals.length, 0); assert.match(incomplete.toasts[0], /补齐清单人天/);
  const p = project(); let reconciled;
  const h = harness({ p, request: async (url, options) => {
    if (url.endsWith('/reconcile')) { reconciled = JSON.parse(options.body); return { ok: true }; }
    return workload({ items: [item({ days: 2.5 })] });
  }, refresh: async () => { p.estDays = 2.5; } });
  await h.context.reconcileWorkload('p1');
  assert.equal(h.requests.length, 1); assert.equal(p.estDays, 10, '打开核对对话框本身不修改预计');
  assert.match(h.form.children[0].textContent, /10 人天 → 清单合计 2.5 人天/);
  assert.equal(await h.modals[0].onSubmit({ reason: '按确认范围核定' }), true);
  assert.deepEqual(reconciled, { version: 'w1', projectVersion: 'p-v1', reason: '按确认范围核定' });
  assert.equal(p.estDays, 2.5); assert.equal(h.notices.at(-1).kind, 'success');
});

test('字段字数边界、空字符和人天安全整数在发送前校验', () => {
  const { context: h } = harness();
  for (const [key, limit] of Object.entries({ module: 200, name: 300, description: 4000, note: 2000 })) {
    assert.doesNotThrow(() => h.validateWorkloadDraft([item({ [key]: '字'.repeat(limit) })]));
    assert.throws(() => h.validateWorkloadDraft([item({ [key]: '字'.repeat(limit + 1) })]), new RegExp('最多 ' + limit + ' 字'));
    assert.throws(() => h.validateWorkloadDraft([item({ [key]: '内容\u0000尾部' })]), /空字符/);
    assert.throws(() => h.validateWorkloadDraft([item({ [key]: 123 })]));
  }
  assert.doesNotThrow(() => h.validateWorkloadDraft([item({ days: Math.floor(Number.MAX_SAFE_INTEGER / 10000) })]));
  assert.throws(() => h.validateWorkloadDraft([item({ days: 1e12 })]), /人天须为非负数字/);
});

test('变更原因最多 2000 字；PUT 明确 400 或 413 后可就地修正并重新保存', async () => {
  for (const status of [400, 413]) {
    const original = workload({ updatedAt: '2026-10-16' }); let current = plain(original), writes = 0;
    const h = harness({ request: async (_url, options) => {
      if (options.method !== 'PUT') return plain(current);
      if (++writes === 1) throw Object.assign(new Error('明确拒绝写入'), { status });
      current = { ...current, items: JSON.parse(options.body).items, version: 'w2' }; return { version: current.version };
    } });
    h.setFields(original.items); await h.context.openWorkloadEditor('p1'); h.change('i1', 'days', '2');
    await assert.rejects(h.modals[0].onSubmit({ reason: '字'.repeat(2001) }), /原因最多 2000 字/);
    assert.equal(writes, 0);
    await assert.rejects(h.modals[0].onSubmit({ reason: '字'.repeat(2000) }), /明确拒绝写入/);
    assert.equal(writes, 1); assert.equal(h.node('msave').disabled, false);
    assert.match(h.node('workloadEditorStatus').textContent, /请修改后重新保存/);
    assert.equal(h.notices.length, 0);
    h.change('i1', 'note', '修正后的边界');
    assert.equal(await h.modals[0].onSubmit({ reason: '已修正' }), true);
    assert.equal(writes, 2); assert.equal(current.items[0].note, '修正后的边界');
    assert.equal(current.items[0].days, 2, '首次拒绝不能丢失编辑草稿');
    assert.equal(h.notices.at(-1).kind, 'success'); assert.equal(h.p.estDays, 10);
  }
});

test('PUT 已确认成功后，即使回读返回 400 或 413 也必须阻止再次写入', async () => {
  for (const status of [400, 413]) {
    let written = false, writes = 0;
    const h = harness({ request: async (_url, options) => {
      if (options.method === 'PUT') { written = true; writes++; return { version: 'w2' }; }
      if (written) throw Object.assign(new Error('回读失败'), { status });
      return workload();
    } });
    h.setFields([item()]); await h.context.openWorkloadEditor('p1'); h.change('i1', 'days', '2');
    await assert.rejects(h.modals[0].onSubmit({ reason: '新增范围' }), /回读失败/);
    assert.equal(h.node('msave').disabled, true); assert.match(h.node('workloadEditorStatus').textContent, /当前草稿保留/);
    await assert.rejects(h.modals[0].onSubmit({ reason: '再次提交' }), /不要重复提交/);
    assert.equal(writes, 1); assert.equal(h.notices.length, 0); assert.equal(h.p.estDays, 10);
  }
});

test('基线与审计时间固定按上海时区显示，UTC 跨日不能显示前一天', async () => {
  const at = '2026-10-16T17:04:00.000Z';
  const h = harness({ request: async () => workload({
    baseline: { at, items: [item()], actor: { name: '登记人' } },
    history: [{ at, reason: '晚间确认', items: [item()] }]
  }) });
  assert.equal(h.context.workloadTime(at), '2026-10-17 01:04');
  assert.equal(h.context.workloadTime(at, true), '2026-10-17');
  assert.equal(h.context.workloadTime('invalid-date'), '—');
  assert.equal(h.context.workloadTime(null), '—');
  await h.context.loadWorkload('p1');
  const html = h.context.viewWorkload(h.p);
  assert.match(html, /原始清单（首次登记） · 2026-10-17 · 登记人/);
  assert.match(html, /2026-10-17 01:04/); assert.doesNotMatch(html, /2026-10-16/);
});

test('原始清单上传按钮触发选择器，标准 XLSX 自动预览，确认后才随明细保存', async () => {
  const original = workload(), imported = item({ id: null, name: '从原文件识别的工作项', days: null });
  let current = plain(original), payload;
  const h = harness({ request: async (_url, options) => {
    if (options.method === 'PUT') { payload = JSON.parse(options.body); current = { ...current, items: payload.items, version: 'w2' }; return { version: 'w2' }; }
    return plain(current);
  } });
  h.setFields(original.items); await h.context.openWorkloadEditor('p1');
  await h.clickTool('attachment'); assert.equal(h.node('workloadSourceFile').clickCount, 1);
  const file = localFile('原始工作量.xlsx', WorkloadExcel.write({ items: [imported] }));
  await h.selectFile('Source', file);
  assert.match(h.node('workloadSelectedFile').innerHTML, /已选择原文件 · 未保存/);
  assert.match(h.node('workloadSelectedFile').innerHTML, /已识别 1 个工作项/);
  assert.equal(h.node('workloadImportPreview').hidden, false);
  assert.match(h.node('workloadImportPreview').innerHTML, /从原文件识别的工作项/);
  assert.match(h.node('workloadEditorRows').innerHTML, /需求确认/);
  assert.doesNotMatch(h.node('workloadEditorRows').innerHTML, /从原文件识别的工作项/);
  assert.equal(h.requests.length, 1, '选文件和识别预览不能隐式写入');
  await assert.rejects(h.modals[0].onSubmit({ reason: '导入原文件' }), /确认或取消导入预览/);
  await h.clickTool('apply-import');
  assert.equal(h.node('workloadImportPreview').hidden, true);
  assert.match(h.node('workloadEditorRows').innerHTML, /从原文件识别的工作项/);
  assert.match(h.node('workloadSelectedFile').innerHTML, /明细已应用到编辑草稿/);
  await h.clickTool('save'); assert.equal(h.form.submitRequested, 1, '文件卡保存入口交给表单验证和提交');
  assert.equal(await h.modals[0].onSubmit({ reason: '导入原文件' }), true);
  assert.equal(payload.items.length, 1); assert.equal(payload.items[0].days, null);
  assert.match(payload.items[0].id, /^new-item-/);
  assert.equal(payload.attachment.name, file.name); assert.equal(payload.attachment.size, file.size);
  assert.equal(Buffer.from(payload.attachment.base64, 'base64').length, file.size);
  assert.match(h.notices.at(-1).text, /原文件.*已保存.*下载/);
  assert.equal(h.p.estDays, 10);
});

test('非标准 XLSX 与非 Excel 原文件明确保留附件，不产生或替换明细', async () => {
  const nonstandard = require('../public/plan-excel.js').write({}, { template: true });
  for (const [type, file, parses] of [
    ['Source', localFile('原始范围.pdf', Buffer.from('%PDF-test'), 'application/pdf'), 0],
    ['Source', localFile('旧工作量.xls', Buffer.from('legacy-xls'), 'application/vnd.ms-excel'), 0],
    ['Source', localFile('原有其他表.xlsx', nonstandard), 1],
    ['Excel', localFile('非模板明细.xlsx', nonstandard), 1]
  ]) {
    const original = workload({ updatedAt: '2026-10-16' }); let current = plain(original), calls = 0, payload;
    const h = harness({ excel: { read: async bytes => { calls++; return WorkloadExcel.read(bytes); } }, request: async (_url, options) => {
      if (options.method === 'PUT') { payload = JSON.parse(options.body); current = { ...current, version: 'w2', items: payload.items }; return { version: 'w2' }; }
      return plain(current);
    } });
    h.setFields(original.items); await h.context.openWorkloadEditor('p1'); await h.selectFile(type, file);
    assert.equal(calls, parses); assert.equal(h.node('workloadSelectedFile').hidden, false);
    assert.match(h.node('workloadSelectedFile').innerHTML, /未保存/);
    assert.match(h.node('workloadSelectedFile').innerHTML, /尚未生成清单明细|不会自动生成工作项|旧版 \.xls/);
    assert.match(h.node('workloadSelectedFile').innerHTML, /data-wl-tool="save"/);
    assert.equal(h.node('workloadImportPreview').hidden, true);
    assert.ok(h.node('workloadSelectedFile').focusCount > 0); assert.ok(h.toasts.length > 0);
    assert.equal(h.requests.length, 1);
    await assert.rejects(h.modals[0].onSubmit({ reason: '' }), /变更原因/);
    assert.equal(await h.modals[0].onSubmit({ reason: '保留售前原文件' }), true);
    assert.deepEqual(payload.items, original.items); assert.equal(payload.attachment.name, file.name);
  }
});

test('独立 Excel 导入可仅保留原文件或移除本次文件，已有明细不变', async () => {
  const file = localFile('待核对.xlsx', WorkloadExcel.write({ items: [item({ id: null, name: '未应用的导入项', days: 3 })] }));
  for (const action of ['file-only', 'remove-file']) {
    const original = workload(); let current = plain(original), payload;
    const h = harness({ request: async (_url, options) => {
      if (options.method === 'PUT') { payload = JSON.parse(options.body); current = { ...current, version: 'w2', items: payload.items }; return { version: 'w2' }; }
      return plain(current);
    } });
    h.setFields(original.items); await h.context.openWorkloadEditor('p1');
    await h.clickTool('import'); assert.equal(h.node('workloadExcelFile').clickCount, 1);
    await h.selectFile('Excel', file); assert.equal(h.node('workloadImportPreview').hidden, false);
    await h.clickTool(action); assert.equal(h.node('workloadImportPreview').hidden, true);
    assert.doesNotMatch(h.node('workloadEditorRows').innerHTML, /未应用的导入项/);
    assert.equal(await h.modals[0].onSubmit({ reason: '只保存原始文件' }), true);
    if (action === 'file-only') {
      assert.match(h.node('workloadSelectedFile').innerHTML, /清单明细保持原样/);
      assert.deepEqual(payload.items, original.items); assert.equal(payload.attachment.name, file.name);
    } else {
      assert.equal(h.node('workloadSelectedFile').hidden, true); assert.equal(payload, undefined);
      assert.equal(h.requests.length, 1, '移除未保存文件后无其他改动，不得写入');
    }
  }
});

test('文件读取失败、中断、空文件和大小类型错误都有可见聚焦反馈且恢复保存按钮', async () => {
  const valid = () => localFile('清单.pdf', Buffer.from('%PDF-test'), 'application/pdf');
  for (const [file, type, expected] of [
    [{ ...valid(), readError: true }, 'Source', /读取文件失败/],
    [{ ...valid(), readAbort: true }, 'Source', /文件读取已中断/],
    [{ ...valid(), size: 0 }, 'Source', /内容为空/],
    [{ ...valid(), size: 5 * 1024 * 1024 + 1 }, 'Source', /不能超过/],
    [{ ...valid(), name: '原文件.exe' }, 'Source', /请选择 Excel/],
    [valid(), 'Excel', /请选择 \.xlsx/]
  ]) {
    const h = harness(); h.setFields([item()]); await h.context.openWorkloadEditor('p1');
    await h.selectFile(type, file);
    const status = h.node('workloadEditorStatus');
    assert.match(status.textContent, expected); assert.equal(status.hidden, false);
    assert.ok(status.focusCount > 0); assert.ok(status.scrollCount > 0); assert.match(h.toasts.at(-1), expected);
    assert.equal(h.node('msave').disabled, false); assert.equal(h.node('workloadSelectedFile').hidden, true);
    assert.equal(h.requests.length, 1);
  }
});

test('读取中不能关闭；未保存文件和修改明细用页内确认，成功关闭可以绕过丢弃提示', async () => {
  let release;
  const h = harness(); h.setFields([item()]); await h.context.openWorkloadEditor('p1');
  assert.equal(h.form.beforeClose(), true); assert.equal(h.confirmations.length, 0);
  const file = { ...localFile('原始清单.pdf', Buffer.from('%PDF-test'), 'application/pdf'), readGate: new Promise(resolve => { release = resolve; }) };
  const reading = h.selectFile('Source', file);
  assert.equal(h.context.closeModal(), false); assert.match(h.toasts.at(-1), /文件正在读取/);
  assert.equal(h.node('modalRoot').innerHTML, 'test-modal-open'); assert.equal(h.confirmations.length, 0);
  release(); await reading;
  assert.equal(h.form._closeGuard.isDirty(),true,'文件读入后即使文件 input 已清空，也仍然保护待保存附件');
  assert.equal(h.context.closeModal(), false); assert.equal(h.confirmations.length,1);
  assert.equal(h.node('modalRoot').innerHTML, 'test-modal-open');
  h.confirmations.at(-1).onContinue();
  await h.clickTool('remove-file'); assert.equal(h.form.beforeClose(), true);
  assert.equal(h.form._closeGuard.isDirty(),false,'移除本次附件并回到原明细后，不再误报未保存');
  h.change('i1', 'note', '尚未保存的修改'); assert.equal(h.context.closeModal(), false);
  const prompts = h.confirmations.length;
  assert.equal(h.context.closeModal(true), true); assert.equal(h.confirmations.length, prompts);
  assert.equal(h.node('modalRoot').innerHTML, '');
  const accepted = harness(); accepted.setFields([item()]); await accepted.context.openWorkloadEditor('p1');
  accepted.change('i1', 'note', '愿意丢弃的修改');
  assert.equal(accepted.context.closeModal(), false); assert.equal(accepted.confirmations.length, 1);
  accepted.confirmations[0].onDiscard();assert.equal(accepted.node('modalRoot').innerHTML,'');
});
