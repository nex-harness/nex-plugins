// Host bridge: postMessage RPC + host init notifications.

let seq = 0;
const pending = new Map();
const initListeners = new Set();

window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'nex.host.init') {
    initListeners.forEach((fn) => {
      try { fn(msg); } catch (err) { console.error('[notes] host init listener failed', err); }
    });
    return;
  }
  if (msg.type === 'nex.rpc.result' && msg.reqId && pending.has(msg.reqId)) {
    const handler = pending.get(msg.reqId);
    pending.delete(msg.reqId);
    clearTimeout(handler.timer);
    if (msg.ok) handler.resolve(msg.data);
    else handler.reject(new Error(msg.error || 'RPC error'));
  }
});

export function onHostInit(fn) {
  initListeners.add(fn);
  return () => initListeners.delete(fn);
}

export function rpc(method, params, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const reqId = 'rpc_' + (++seq);
    const timer = setTimeout(() => {
      if (pending.has(reqId)) {
        pending.delete(reqId);
        reject(new Error(`RPC timeout: ${method}`));
      }
    }, timeoutMs);
    pending.set(reqId, { resolve, reject, timer });
    try {
      window.parent.postMessage({ type: 'nex.rpc', reqId, method, params: params || {} }, '*');
    } catch (err) {
      pending.delete(reqId);
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function fetchHostContext() {
  return rpc('host.context', {}).catch(() => ({}));
}

export function applyTheme(theme) {
  const dark = theme === 'dark';
  document.body.classList.toggle('theme-dark', dark);
  document.documentElement.classList.toggle('theme-dark', dark);
}
