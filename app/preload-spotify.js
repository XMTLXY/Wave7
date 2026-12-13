'use strict';

// Runs in the hidden Spotify web player window. It watches the web player's own requests
// and notes what spotify-bridge.js needs to talk to Spotify the way the page does:
//   window.__wave7Token    the access token
//   window.__wave7Headers  the other identifying headers (client-token, app version)
//   window.__wave7Ops      the page's GraphQL ("pathfinder") queries: name -> hash + variables
//   window.__wave7Device   this player's device id, and window.__wave7Spclient its server
//   window.__wave7Anon     whether the session is logged out (from the page's token answer)
// It also forwards the bridge's events to the main process, like preload-player.js does.
const { ipcRenderer, webFrame } = require('electron');

// Installed in the page itself before Spotify's scripts start making requests.
webFrame.executeJavaScript(`(() => {
  const KEEP = ['client-token', 'app-platform', 'spotify-app-version'];
  window.__wave7Headers = window.__wave7Headers || {};
  window.__wave7Ops = window.__wave7Ops || {};
  const keep = (name, value) => {
    if (typeof value !== 'string') return;
    name = name.toLowerCase();
    if (name === 'authorization' && /^Bearer /i.test(value)) window.__wave7Token = value.slice(7);
    else if (KEEP.includes(name)) window.__wave7Headers[name] = value;
  };
  const keepAll = (headers) => {
    if (!headers) return;
    if (headers instanceof Headers) headers.forEach((v, k) => keep(k, v));
    else if (Array.isArray(headers)) headers.forEach(([k, v]) => keep(k, v));
    else Object.keys(headers).forEach((k) => keep(k, headers[k]));
  };
  const keepOp = (q, v2) => {
    const hash = q && q.extensions && q.extensions.persistedQuery && q.extensions.persistedQuery.sha256Hash;
    if (!q.operationName || !hash) return;
    // The page's first variables serve as a template (later calls, including ours, would
    // narrow it to one album or offset).
    const old = window.__wave7Ops[q.operationName];
    window.__wave7Ops[q.operationName] = { hash, v2, variables: old && old.hash === hash ? old.variables : (q.variables || {}) };
  };
  window.__wave7Seen = [];
  const note = (url, body) => {
    const u = new URL(url, location.href);
    if (window.__wave7Seen.length < 400) window.__wave7Seen.push(u.host + u.pathname + (/pathfinder/.test(u.pathname) && typeof body === 'string' ? ' ' + body.slice(0, 60) : ''));
    if (/pathfinder\\/v2\\/query/.test(u.pathname) && typeof body === 'string') keepOp(JSON.parse(body), true);
    else if (/pathfinder\\/v1\\/query/.test(u.pathname)) {
      const p = u.searchParams;
      keepOp({ operationName: p.get('operationName'), variables: JSON.parse(p.get('variables') || '{}'), extensions: JSON.parse(p.get('extensions') || '{}') }, false);
    }
    const dev = u.pathname.match(/\\/track-playback\\/v1\\/devices\\/([0-9a-f]+)/i);
    if (dev) { window.__wave7Device = dev[1]; window.__wave7Spclient = u.origin; }
  };
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    let url = '';
    try {
      url = input instanceof Request ? input.url : String(input);
      if (input instanceof Request) keepAll(input.headers);
      keepAll(init && init.headers);
      note(url, init && init.body);
    } catch (_) { /* never break the page's own request */ }
    const result = realFetch.apply(this, arguments);
    if (/open\\.spotify\\.com\\/api\\/token|get_access_token/.test(url)) {
      result.then((r) => r.clone().json()).then((j) => {
        if (j && typeof j.isAnonymous === 'boolean') window.__wave7Anon = j.isAnonymous;
        if (j && j.accessToken) window.__wave7Token = j.accessToken;
      }).catch(() => {});
    }
    return result;
  };
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { note(String(url)); } catch (_) {}
    return realOpen.apply(this, arguments);
  };
  const realSet = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    keep(name, value);
    return realSet.apply(this, arguments);
  };
})()`);

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (event.source !== window || !msg || msg.__wave7 !== true) return;
  ipcRenderer.send('player-event', { type: msg.type, data: msg.data });
});
