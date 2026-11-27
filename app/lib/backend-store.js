'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class AppError extends Error {
  constructor(status, code, message, details = {}) { super(message); this.status = status; this.code = code; this.details = details; }
}
const clone = value => structuredClone(value);
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function version(fields) { return crypto.createHash('sha256').update(stable(fields || {})).digest('hex'); }
function createStore(directory, initial) {
  fs.mkdirSync(directory, {recursive:true, mode:0o700});
  const filename = path.join(directory, 'backend-state.json');
  let state;
  if (fs.existsSync(filename)) {
    try { state = JSON.parse(fs.readFileSync(filename, 'utf8')); }
    catch (_) { throw new AppError(500, 'STORAGE_CORRUPT', '本地数据文件损坏，已停止运行，请恢复备份后重试'); }
    if (!state || state.format !== 1 || !Array.isArray(state.audit) || !state.history || !state.settings || !state.records) {
      throw new AppError(500, 'STORAGE_CORRUPT', '本地数据结构不完整，已停止运行');
    }
  } else { state = {...clone(initial), format:1}; persist(state); }
  function persist(next) {
    const temp = filename + '.' + crypto.randomUUID() + '.tmp';
    let fd;
    try {
      fd = fs.openSync(temp, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(next, null, 2) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temp, filename);
    } catch (err) {
      if (fd !== undefined) fs.closeSync(fd);
      try { fs.unlinkSync(temp); } catch (_) {}
      throw new AppError(500, 'STORAGE_WRITE_FAILED', '本地记录保存失败，请检查磁盘与目录权限');
    }
  }
  return {
    filename,
    get: () => clone(state),
    mutate(fn) { const next = clone(state); const result = fn(next); persist(next); state = next; return result; }
  };
}
function createLock() {
  let tail = Promise.resolve();
  return fn => { const run = tail.then(fn); tail = run.catch(() => {}); return run; };
}
module.exports = {AppError, clone, stable, version, createStore, createLock};
