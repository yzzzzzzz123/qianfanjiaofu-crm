'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { initializeDatabase } = require('./initialize-db.cjs');
const { once } = require('node:events');
const { createPreviewHandler } = require('./imported-preview.cjs');
const { configFile } = require('./workspace-auth.cjs');

const host = '127.0.0.1';
const port = 8806;
const url = 'http://' + host + ':' + port + '/';
const entry = path.resolve(__dirname, '../workspace/index.html');
const previousEntry = path.resolve(__dirname, '../preview/index.html');
const runtime = 'D:/CodexRuntime/qianfanjiaofu-crm/preview';
const stateFile = path.join(runtime, 'process.json');
const logFile = path.join(runtime, 'preview.log');
const project = 'qianfanjiaofu-crm';
const uuid = /^[a-f0-9-]{36}$/;
const pipe = state => '\\\\.\\pipe\\' + project + '-' + state.control;

function stateOnDisk() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (state.project !== project || ![entry, previousEntry].includes(state.entry) || !uuid.test(state.control) ||
        !uuid.test(state.instance) || !Number.isSafeInteger(state.pid) || state.pid <= 0) {
      throw new Error('预览状态文件与当前项目不符：' + stateFile);
    }
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function healthy(state) {
  if (!state) return Promise.resolve(false);
  const options = { hostname:host, port, path:'/', method:'HEAD', agent:false };
  try {
    const file = configFile(path.resolve(__dirname, '..'));
    const conf = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const origin = new URL(conf.publicOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== conf.publicOrigin) return Promise.resolve(false);
    // Preserve the application's public Host while keeping the TCP destination on loopback.
    options.headers = { Host:origin.host };
    const basePath = conf.basePath;
    if (basePath !== undefined && basePath !== '' && basePath !== '/') {
      if (typeof basePath !== 'string' || !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(basePath)) return Promise.resolve(false);
      options.path = basePath + '/';
    }
  } catch (error) {
    if (error.code !== 'ENOENT') return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const request = http.request(options, response => {
      response.resume();
      resolve(response.statusCode === 200 && Number(response.headers['content-length']) > 0 &&
        response.headers['x-preview-instance'] === state.instance &&
        response.headers['x-preview-pid'] === String(state.pid));
    });
    request.setTimeout(1500, () => request.destroy());
    request.on('error', () => resolve(false));
    request.end();
  });
}

function removeOwnState(state) {
  if (stateOnDisk()?.instance === state.instance) fs.unlinkSync(stateFile);
}

async function serve() {
  const root = path.resolve(__dirname, '..');
  initializeDatabase(root);
  const state = { project, entry, pid: process.pid, instance: randomUUID(), control: randomUUID() };
  const server = http.createServer(createPreviewHandler(path.resolve(__dirname, '..'), state.instance));
  // Management uses a private, per-process Windows named pipe. There is no HTTP stop route.
  const control = net.createServer(socket => {
    socket.on('error', () => {});
    socket.setTimeout(3000, () => socket.destroy());
    let input = '';
    socket.on('data', part => {
      input += part.toString('ascii');
      if (!input.includes('\n') && input.length <= 64) return;
      socket.removeAllListeners('data');
      if (input !== 'stop ' + state.instance + '\n') { socket.end(); return; }
      control.close();
      server.close(() => {
        removeOwnState(state);
        console.log(new Date().toISOString(), 'stopped', state.pid);
        socket.end('stopped ' + state.instance + '\n');
      });
      server.closeAllConnections();
    });
  });
  try {
    control.listen(pipe(state));
    await once(control, 'listening');
    server.listen(port, host);
    await once(server, 'listening');
    const temporary = stateFile + '.' + state.instance;
    fs.writeFileSync(temporary, JSON.stringify(state), { flag: 'wx' });
    fs.renameSync(temporary, stateFile);
    console.log(new Date().toISOString(), 'started', url, state.pid);
    process.send?.({ ok: true });
  } catch (error) {
    control.close();
    server.close();
    throw error;
  }
}

async function start() {
  if (!fs.statSync(entry).isFile()) throw new Error('找不到预览入口：' + entry);
  const state = stateOnDisk();
  if (await healthy(state)) { console.log('已运行', url, 'PID', state.pid); return; }
  fs.mkdirSync(runtime, { recursive: true });
  const log = fs.openSync(logFile, 'a');
  let child;
  try {
    child = spawn(process.execPath, [__filename, 'serve'], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log, 'ipc']
    });
  } finally { fs.closeSync(log); }
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { detach(); reject(new Error('等待预览启动超时，请查看 ' + logFile)); }, 10000);
    function detach() { clearTimeout(timer); if (child.connected) child.disconnect(); child.unref(); }
    child.once('message', message => { detach(); resolve(message); });
    child.once('error', error => { detach(); reject(error); });
    child.once('exit', code => { detach(); resolve({ ok: false, error: '预览进程退出，代码 ' + code }); });
  });
  // Another simultaneous start can win the port. Only accept this project's healthy listener.
  const current = stateOnDisk();
  if (await healthy(current)) { console.log('预览已就绪', url, 'PID', current.pid); return; }
  throw new Error(result.error || '入口健康检查未通过，请查看 ' + logFile);
}

async function stop(state) {
  if (!state) { console.log('本项目预览已停止。'); return; }
  const reply = await new Promise((resolve, reject) => {
    const socket = net.createConnection(pipe(state));
    let data = '';
    socket.setTimeout(3500, () => socket.destroy(new Error('等待预览进程停止超时。')));
    socket.on('connect', () => socket.write('stop ' + state.instance + '\n'));
    socket.on('data', chunk => { data += chunk.toString('ascii'); });
    socket.on('end', () => resolve(data));
    socket.on('error', error => {
      if (error.code === 'ENOENT') resolve(null); else reject(error);
    });
  });
  if (reply === null && !(await healthy(state))) {
    console.log('本项目预览已停止。');
    return;
  }
  if (reply !== 'stopped ' + state.instance + '\n') throw new Error('未收到本项目预览进程的停止确认。');
  console.log('本项目预览已停止。');
}

async function main() {
  const action = process.argv[2];
  if (action === 'serve') return serve();
  if (action === 'start') return start();
  const state = stateOnDisk();
  if (action === 'stop') return stop(state);
  if (action !== 'status') throw new Error('预期 start、status 或 stop。');
  if (await healthy(state)) { console.log('运行中', url, 'PID', state.pid); return; }
  console.log('本项目预览未运行或入口不可用。');
  process.exitCode = 1;
}

main().catch(error => {
  const message = error.code === 'EADDRINUSE' ? '本机 8806 端口已被占用。' : error.message;
  console.error(message);
  if (process.send && process.connected) process.send({ ok: false, error: message });
  process.exitCode = 1;
});
