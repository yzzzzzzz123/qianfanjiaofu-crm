'use strict';

const http = require('node:http');
const {once} = require('node:events');
const {createWorkspaceAuth} = require('./local/workspace-auth.cjs');
const {initializeDatabase} = require('./local/initialize-db.cjs');
const {createPreviewHandler} = require('./local/imported-preview.cjs');

async function startServer({root=__dirname,port=8806}={}) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('监听端口无效');
  process.env.NODE_ENV = 'production';
  process.env.DELIVERY_AUTH_MODE = 'dingtalk';
  // Startup and subsequent requests both require the enterprise configuration.
  createWorkspaceAuth(root).basePath();
  initializeDatabase(root,{existing:true});
  const server = http.createServer(createPreviewHandler(root));
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8806);
  if (port === 0) throw new Error('请配置正式监听端口');
  startServer({port}).then(server => {
    console.log('交付管理服务已启动，监听 127.0.0.1:' + server.address().port);
    const stop = () => {
      server.close();
      setTimeout(() => server.closeAllConnections(),30000).unref();
    };
    process.once('SIGTERM',stop);
    process.once('SIGINT',stop);
  }).catch(err => {
    console.error('交付管理服务启动失败',err.message);
    process.exitCode=1;
  });
}
module.exports = {startServer};
