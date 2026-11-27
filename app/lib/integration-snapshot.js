'use strict';

const {execFile} = require('node:child_process');

const DEFAULT_DWS = process.env.DWS_BIN || 'dws';
const DEFAULT_PROFILE = process.env.DWS_PROFILE || '';
const SUCCESS = new Set(['ok', 'success', 'succeeded', 'complete', 'completed', '0', '200']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

// Errors intentionally omit upstream output: CLI responses can contain temporary credentials.
function assertEnvelope(envelope) {
  if (!object(envelope)) fail('INVALID_RESPONSE', 'AI 表格查询响应不是对象');
  if (envelope.complete === false || envelope.hasMore === true) fail('INCOMPLETE_QUERY', 'AI 表格查询分页未完整结束，未采用本次数据');
  if (envelope.ok === false || envelope.success === false ||
      envelope.error || (Array.isArray(envelope.errors) && envelope.errors.length)) {
    fail('QUERY_FAILED', 'AI 表格查询未成功，未采用本次数据');
  }
  for (const key of ['status', 'outcome', 'code', 'errorCode', 'errcode']) {
    const value = envelope[key];
    if (value != null && value !== '' && !object(value) && !SUCCESS.has(String(value).toLowerCase())) {
      fail('QUERY_FAILED', 'AI 表格查询未完整成功，未采用本次数据');
    }
  }
  if (object(envelope.outcome)) assertEnvelope(envelope.outcome);
}

function signedUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return [...url.searchParams.keys()].some(key => /(?:signature|token|credential|security|authorization|accesskey|auth_key|expires|x-amz-|x-oss-)/i.test(key));
  } catch (_) { return false; }
}

/** Preserve business values but never persist temporary attachment access credentials. */
function scrubSensitive(value, {attachment = false} = {}) {
  if (Array.isArray(value)) return value.map(item => scrubSensitive(item, {attachment}));
  if (!object(value)) return signedUrl(value) ? null : value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    if (/(?:token|secret|signature|authorization|credential|accesskey)/i.test(key)) continue;
    if (attachment && /(?:url|uri)$/i.test(key)) continue;
    if (signedUrl(item)) continue;
    out[key] = scrubSensitive(item, {attachment});
  }
  return out;
}

function fieldIndex(tableSchema) {
  if (!object(tableSchema) || !object(tableSchema.fields)) fail('INVALID_SCHEMA', '缺少数据表字段配置');
  const byId = new Map();
  for (const [name, definition] of Object.entries(tableSchema.fields)) {
    if (!name || !object(definition) || typeof definition.fieldId !== 'string' || !definition.fieldId || byId.has(definition.fieldId)) {
      fail('INVALID_SCHEMA', '数据表字段配置缺失或重复');
    }
    byId.set(definition.fieldId, {name, ...definition});
  }
  if (!byId.size || byId.size > 100) fail('INVALID_SCHEMA', '数据表字段数量超出查询范围');
  return byId;
}

function normalizeRecord(record, tableSchema) {
  if (!object(record)) fail('INVALID_RECORD', 'AI 表格记录格式异常');
  const id = record.recordId ?? record.id;
  if (typeof id !== 'string' || !id.trim() || (record.id != null && record.recordId != null && record.id !== record.recordId)) {
    fail('INVALID_RECORD', 'AI 表格记录缺少唯一标识或标识冲突');
  }
  const cells = record.cells ?? record.fields;
  if (!object(cells)) fail('INVALID_RECORD', 'AI 表格记录缺少字段对象');
  const index = fieldIndex(tableSchema);
  const fields = {};
  for (const [key, value] of Object.entries(cells)) {
    const definition = index.get(key) || (Object.hasOwn(tableSchema.fields, key) ? {name:key, ...tableSchema.fields[key]} : null);
    if (!definition) fail('UNKNOWN_FIELD', 'AI 表格返回未配置字段，请更新字段映射后重试');
    if (Object.hasOwn(fields, definition.name)) fail('INVALID_RECORD', 'AI 表格记录含重复字段映射');
    Object.defineProperty(fields, definition.name, {value:scrubSensitive(value, {attachment:definition.type === 'attachment'}), enumerable:true, writable:true, configurable:true});
  }
  return {id, fields};
}

/** Accept a parsed CLI envelope or {stdout, stderr, exitCode}; never expose raw errors. */
function parseQueryResult(result, tableSchema) {
  let envelope = result;
  if (object(result) && ('stdout' in result || 'stderr' in result)) {
    const exitCode = result.exitCode ?? result.code ?? 0;
    if (exitCode !== 0) fail('QUERY_FAILED', 'AI 表格查询执行失败，未采用本次数据');
    envelope = null;
    for (const stream of [result.stdout, result.stderr]) {
      if (typeof stream !== 'string' || !stream.trim()) continue;
      try { envelope = JSON.parse(stream); break; } catch (_) { /* Try the other structured output stream. */ }
    }
    if (!envelope) fail('INVALID_RESPONSE', 'AI 表格查询没有返回有效 JSON');
  }
  let payload = envelope;
  for (let depth = 0; depth < 5; depth++) {
    assertEnvelope(payload);
    if (Object.hasOwn(payload, 'records')) break;
    const nested = ['data', 'result', 'value'].filter(key => object(payload[key]));
    if (nested.length !== 1) fail('INVALID_RESPONSE', 'AI 表格查询未返回明确的记录列表');
    payload = payload[nested[0]];
  }
  // DWS uses null for a confirmed empty table on some query responses.
  const records = payload.records === null && payload.fetchedCount === 0 && payload.complete === true && payload.hasMore === false
    ? [] : payload.records;
  if (!Array.isArray(records)) fail('INVALID_RESPONSE', 'AI 表格查询记录列表格式异常');
  if (payload.complete !== true || payload.hasMore !== false) fail('INCOMPLETE_QUERY', 'AI 表格查询分页未完整结束，未采用本次数据');
  if (payload.fetchedCount != null && (!Number.isSafeInteger(payload.fetchedCount) || payload.fetchedCount !== records.length)) {
    fail('INCOMPLETE_QUERY', 'AI 表格查询数量与返回记录不一致');
  }
  const ids = new Set();
  return records.map(record => {
    const normalized = normalizeRecord(record, tableSchema);
    if (ids.has(normalized.id)) fail('DUPLICATE_RECORD', 'AI 表格查询返回重复记录，未采用本次数据');
    ids.add(normalized.id);
    return normalized;
  });
}

function defaultRun(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        // Do not return error.message/stdout/stderr because execFile includes command output.
        const safe = new Error(error.killed ? 'AI 表格只读查询超时' : 'AI 表格只读查询执行失败');
        safe.code = error.killed ? 'QUERY_TIMEOUT' : 'QUERY_FAILED';
        reject(safe);
      } else resolve({stdout, stderr, exitCode:0});
    });
  });
}

/** Read every configured table using at most three CLI processes. No cloud or disk writes. */
async function collectSnapshot({schema, profile = DEFAULT_PROFILE, dws = DEFAULT_DWS, run = defaultRun} = {}) {
  if (!object(schema) || typeof schema.baseId !== 'string' || !schema.baseId || !object(schema.tables) || !Object.keys(schema.tables).length) {
    fail('INVALID_SCHEMA', '缺少联调 Base 与数据表配置');
  }
  if (typeof profile !== 'string' || !profile || typeof dws !== 'string' || !dws || typeof run !== 'function') {
    fail('INVALID_CONFIG', '缺少联调只读查询配置');
  }
  const entries = Object.entries(schema.tables), tableIds = new Set();
  for (const [key, table] of entries) {
    if (['__proto__','constructor','prototype'].includes(key) || !object(table) || typeof table.id !== 'string' || !table.id || tableIds.has(table.id)) {
      fail('INVALID_SCHEMA', '数据表配置缺失或重复');
    }
    tableIds.add(table.id);
    fieldIndex(table);
  }
  const results = new Map();
  let next = 0, failure = null;
  async function worker() {
    while (!failure && next < entries.length) {
      const [key, table] = entries[next++];
      try {
        const args = ['aitable','record','query','--base-id',schema.baseId,'--table-id',table.id,
          '--field-ids',[...fieldIndex(table).keys()].join(','),'--all','--page-limit','0','--profile',profile,'--format','json'];
        const response = await run(dws, args, {encoding:'utf8', timeout:120000, maxBuffer:64 * 1024 * 1024, windowsHide:true});
        results.set(key, {id:table.id, name:table.name || key, records:parseQueryResult(response, table)});
      } catch (error) {
        if (!failure) {
          failure = new Error(`联调数据读取未完成（${key}），保留上一份完整快照`);
          failure.code = /^[A-Z_]+$/.test(error?.code || '') ? error.code : 'QUERY_FAILED';
          failure.tableKey = key;
        }
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(3, entries.length)}, worker));
  if (failure) throw failure;
  const tables = Object.fromEntries(entries.map(([key]) => [key, results.get(key)]));
  const counts = Object.fromEntries(entries.map(([key]) => [key, tables[key].records.length]));
  return {format:1, baseId:schema.baseId, profile, capturedAt:new Date().toISOString(), tables, counts};
}

module.exports = {collectSnapshot, parseQueryResult, normalizeRecord, scrubSensitive, DEFAULT_DWS, DEFAULT_PROFILE};
