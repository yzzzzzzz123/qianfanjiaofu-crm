/* Offline distribution adapter. All responses come from the embedded fixture. */
'use strict';
(() => {
  const snapshot = JSON.parse(document.getElementById('offline-demo-data').textContent);
  const reply = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: {'Content-Type': 'application/json; charset=utf-8'}
  });
  window.fetch = async (input, options = {}) => {
    const method = String(options.method || input?.method || 'GET').toUpperCase();
    // No request is forwarded to a server, including unsupported routes or writes.
    if (method !== 'GET') return reply({error:'离线演示仅供查看，不能保存或同步数据。',code:'OFFLINE_READ_ONLY'}, 403);
    const url = new URL(typeof input === 'string' ? input : input.url, 'https://offline.invalid');
    const key = url.pathname + (url.pathname === '/api/audit' ? url.search : '');
    if (Object.hasOwn(snapshot.responses, key)) return reply(snapshot.responses[key]);
    const file = snapshot.attachments[url.pathname];
    if (file) {
      const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0));
      return new Response(bytes, {headers:{'Content-Type':file.mime}});
    }
    return reply({error:'此内容未包含在离线演示中。',code:'OFFLINE_NOT_FOUND'}, 404);
  };
})();
