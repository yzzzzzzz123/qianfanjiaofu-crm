'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {withDb} = require('./workspace-db.cjs');

function initializeDatabase(root,{existing=false}={}) {
  const file = path.join(root,'.private','data','delivery.sqlite3');
  if (existing) {
    // Fail before migrating if the production volume is missing or points at another application.
    withDb(file,false,() => {});
  }
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-B','-X','utf8',path.join(__dirname,'initialize_db.py'),file],
    {encoding:'utf8',windowsHide:true});
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '交付数据库初始化失败');
  if (fs.realpathSync(file) !== file && path.relative(file,fs.realpathSync(file))) throw new Error('交付数据库路径不正确');
  return file;
}

module.exports = {initializeDatabase};
