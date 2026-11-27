// This module is served from <mount>/workspace/ on every deployment.
const appRoot = new URL('../', import.meta.url);

export function appUrl(relativePath = '') {
  const url = new URL(relativePath, appRoot);
  if (url.origin !== appRoot.origin || !url.pathname.startsWith(appRoot.pathname)) {
    throw new TypeError('地址必须位于当前工作台内');
  }
  return url.pathname + url.search + url.hash;
}
