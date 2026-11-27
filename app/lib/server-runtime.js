'use strict';
const fs = require('node:fs');

function isServerRuntime() {
  if (process.platform !== 'linux') return false;
  const marker = '/etc/qianfanjiaofu-crm/server-runtime';
  try {
    const file = fs.lstatSync(marker);
    return file.isFile() && file.uid === 0 && (file.mode & 0o022) === 0 &&
      fs.readFileSync(marker, 'utf8').trim() === 'delivery-background-v1';
  } catch {
    return false;
  }
}

module.exports = {isServerRuntime};
