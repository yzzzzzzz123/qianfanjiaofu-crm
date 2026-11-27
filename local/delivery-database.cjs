'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const tableNames = new Map([
  ['2ASLK5x', 'projects'], ['7J0YpoB', 'members'], ['3gyg3gU', 'milestones'],
  ['GRDp5qg', 'timesheets'], ['5DkMB2f', 'risks'], ['Pz0j9IK', 'comms'],
  ['5Zs3cL0', 'payments'], ['l5vs7A8', 'ops']
]);

// Short-lived read connections see newly committed imports and never hold a
// Windows file handle between requests. Missing databases are never created.
function readDatabase(file, query) {
  let real;
  try { real = fs.realpathSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (path.relative(file, real) !== '' || !fs.statSync(real).isFile()) {
    throw new Error('业务数据库路径异常');
  }
  const db = new DatabaseSync(real, { readOnly: true, allowExtension: false, timeout: 3000 });
  try {
    db.exec('PRAGMA query_only = ON');
    return query(db);
  } finally {
    db.close();
  }
}

function currentImport(file) {
  return readDatabase(file, db => db.prepare('SELECT version FROM current_import WHERE singleton = 1').get()?.version);
}

function versionExists(db, version) {
  return Boolean(db.prepare('SELECT 1 FROM import_versions WHERE version = ?').get(version));
}

function attachmentAllowed(file, version, relativePath) {
  return readDatabase(file, db => {
    if (!versionExists(db, version)) return undefined;
    return Boolean(db.prepare('SELECT 1 FROM source_files WHERE version = ? AND path = ?').get(version, relativePath));
  });
}

function pageNumber(params, key, fallback, minimum) {
  const values = params.getAll(key);
  if (!values.length) return fallback;
  const number = Number(values[0]);
  if (values.length !== 1 || !/^\d+$/.test(values[0]) || !Number.isSafeInteger(number) || number < minimum) {
    throw Object.assign(new Error('分页参数无效'), { status: 400 });
  }
  return number;
}

function apiResult(file, version, route, params) {
  return readDatabase(file, db => {
    if (!versionExists(db, version)) return null;
    const tableMatch = /^\/tables\/([^/]+)\/records$/.exec(route);
    if (tableMatch) {
      const table = tableNames.get(tableMatch[1]);
      if (!table) return null;
      const size = pageNumber(params, 'maxResults', null, 1);
      const after = pageNumber(params, 'nextCursor', -1, 0);
      // The identifier comes exclusively from the fixed table registry above.
      const rows = db.prepare(`SELECT position, record_json FROM ${table}
        WHERE version = ? AND position > ? ORDER BY position LIMIT ?`).all(
        version, after, size === null ? -1 : Math.min(Number.MAX_SAFE_INTEGER, size + 1)
      );
      const hasMore = size !== null && rows.length > size;
      if (hasMore) rows.pop();
      const result = { records: rows.map(row => JSON.parse(row.record_json)), hasMore };
      if (hasMore) result.nextCursor = String(rows.at(-1).position);
      return result;
    }
    let key = '/api' + route;
    if (route === '/audit') {
      const projectIds = params.getAll('projectId');
      if (projectIds.length !== 1 || !projectIds[0]) return null;
      key += '?projectId=' + encodeURIComponent(projectIds[0]);
    }
    const row = db.prepare('SELECT response_json FROM api_responses WHERE version = ? AND route = ?').get(version, key);
    return row ? JSON.parse(row.response_json) : null;
  });
}

module.exports = { currentImport, attachmentAllowed, apiResult };
