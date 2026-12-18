/* Mock Nex host implementing the app-plugin iframe RPC protocol against a
 * localStorage-backed fake filesystem. Used for browser E2E checks of the
 * Notes plugin without needing a running Nex server.
 */
(function () {
  const FS_KEY = 'nex-harness-fs.v1';
  const DIRS_KEY = 'nex-harness-dirs.v1';
  const KV_KEY = 'nex-harness-kv.v1';
  const frame = document.getElementById('plugin-frame');
  const slotSelect = document.getElementById('slot-select');
  const themeSelect = document.getElementById('theme-select');
  const statusEl = document.getElementById('status');
  const log = [];
  let kv = loadJSON(KV_KEY, {});
  const params = new URLSearchParams(location.search);
  const debugMode = params.get('debug') === '1';
  const pluginEntry = params.get('entry') || '../../plugins/nex-plugin-notes/ui/index.html';

  // Same sandbox flags as the real Nex host; ?debug=1 adds allow-same-origin so
  // automated tests can introspect the iframe DOM (RPC protocol is unchanged).
  frame.setAttribute(
    'sandbox',
    debugMode
      ? 'allow-scripts allow-forms allow-popups allow-same-origin'
      : 'allow-scripts allow-forms allow-popups',
  );
  frame.src = pluginEntry;

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function loadFs() {
    return loadJSON(FS_KEY, {});
  }

  function saveFs(fs) {
    saveJSON(FS_KEY, fs);
  }

  function loadDirs() {
    return new Set(loadJSON(DIRS_KEY, []));
  }

  function saveDirs(dirs) {
    saveJSON(DIRS_KEY, Array.from(dirs));
  }

  function hash(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = (h1 ^ c) * 0x01000193 >>> 0;
      h2 = (h2 + c * (i + 1)) >>> 0;
    }
    return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
  }

  function norm(p) {
    return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/\/$/, '');
  }

  function isHidden(name) {
    return !name || name.startsWith('.') || name === 'Thumbs.db' || name.endsWith('.tmp');
  }

  function parentOf(p) {
    const i = p.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  }

  function baseName(p) {
    const i = p.lastIndexOf('/');
    return i < 0 ? p : p.slice(i + 1);
  }

  function allDirs(fs, extraDirs) {
    const dirs = new Set(extraDirs);
    Object.keys(fs).forEach((p) => {
      let cur = parentOf(p);
      while (cur) {
        dirs.add(cur);
        cur = parentOf(cur);
      }
    });
    return dirs;
  }

  function pathExists(fs, dirs, p) {
    return Object.prototype.hasOwnProperty.call(fs, p) || dirs.has(p);
  }

  function listTree() {
    const fs = loadFs();
    const dirs = allDirs(fs, loadDirs());
    const build = (prefix) => {
      const entries = [];
      const seen = new Set();
      const add = (name, isDir) => {
        if (seen.has(name)) return;
        seen.add(name);
        const rel = prefix ? prefix + '/' + name : name;
        if (isDir) {
          entries.push({
            path: rel,
            name,
            is_dir: true,
            updated_at: Date.now(),
            children: build(rel),
          });
        } else {
          const file = fs[rel];
          entries.push({
            path: rel,
            name,
            is_dir: false,
            size: file.content.length,
            updated_at: file.updatedAt,
          });
        }
      };
      Object.keys(fs).forEach((p) => {
        if (parentOf(p) !== prefix) return;
        const name = baseName(p);
        if (isHidden(name)) return;
        add(name, false);
      });
      dirs.forEach((d) => {
        if (!d || parentOf(d) !== prefix) return;
        const name = baseName(d);
        if (isHidden(name)) return;
        add(name, true);
      });
      entries.sort((a, b) => (a.is_dir === b.is_dir ? a.name.localeCompare(b.name) : a.is_dir ? -1 : 1));
      return entries;
    };
    return build('');
  }

  function scanFiles() {
    const fs = loadFs();
    const out = [];
    Object.keys(fs).forEach((p) => {
      const parts = p.split('/');
      if (parts.some(isHidden)) return;
      const file = fs[p];
      out.push({
        path: p,
        name: baseName(p),
        size: file.content.length,
        hash: hash(file.content),
        updated_at: file.updatedAt,
      });
    });
    return out;
  }

  function fsError(message) {
    const err = new Error(message);
    err.rpcError = message;
    return err;
  }

  const handlers = {
    'host.context': () => ({
      pluginId: 'nex-plugin-notes',
      slot: slotSelect.value,
      theme: themeSelect.value,
      locale: 'zh-CN',
    }),
    'plugin.info': () => ({ id: 'nex-plugin-notes', name: 'Notes', manifest: {} }),
    'fs.listTree': () => listTree(),
    'fs.scanFiles': () => scanFiles(),
    'fs.readFile': (params) => {
      const p = norm(params.path);
      const fs = loadFs();
      const file = fs[p];
      if (!file) throw fsError('file not found: ' + p);
      return {
        path: p,
        name: baseName(p),
        content: file.content,
        hash: hash(file.content),
        size: file.content.length,
        updated_at: file.updatedAt,
      };
    },
    'fs.writeFile': (params) => {
      const p = norm(params.path);
      const fs = loadFs();
      const content = String(params.content === undefined ? '' : params.content);
      const dirs = loadDirs();
      let cur = parentOf(p);
      while (cur) { dirs.add(cur); cur = parentOf(cur); }
      saveDirs(dirs);
      fs[p] = { content, updatedAt: Date.now() };
      saveFs(fs);
      return {
        path: p,
        name: baseName(p),
        size: content.length,
        hash: hash(content),
        updated_at: fs[p].updatedAt,
      };
    },
    'fs.createFolder': (params) => {
      const p = norm(params.path);
      const dirs = loadDirs();
      let cur = p;
      while (cur) { dirs.add(cur); cur = parentOf(cur); }
      saveDirs(dirs);
      return { ok: true };
    },
    'fs.deletePath': (params) => {
      const p = norm(params.path);
      const fs = loadFs();
      Object.keys(fs).forEach((key) => {
        if (key === p || key.startsWith(p + '/')) delete fs[key];
      });
      saveFs(fs);
      const dirs = loadDirs();
      Array.from(dirs).forEach((d) => {
        if (d === p || d.startsWith(p + '/')) dirs.delete(d);
      });
      saveDirs(dirs);
      return { ok: true };
    },
    'fs.renamePath': (params) => {
      const oldPath = norm(params.old_path);
      const newPath = norm(params.new_path);
      const fs = loadFs();
      const dirs = loadDirs();
      const exists = Object.prototype.hasOwnProperty.call(fs, oldPath) || dirs.has(oldPath) ||
        Object.keys(fs).some((k) => k.startsWith(oldPath + '/')) ||
        Array.from(dirs).some((d) => d.startsWith(oldPath + '/'));
      if (!exists) throw fsError('rename source not found: ' + oldPath);
      const moved = {};
      Object.keys(fs).forEach((key) => {
        if (key === oldPath) moved[newPath] = fs[key];
        else if (key.startsWith(oldPath + '/')) moved[newPath + key.slice(oldPath.length)] = fs[key];
        else moved[key] = fs[key];
      });
      saveFs(moved);
      const nextDirs = new Set();
      dirs.forEach((d) => {
        if (d === oldPath) nextDirs.add(newPath);
        else if (d.startsWith(oldPath + '/')) nextDirs.add(newPath + d.slice(oldPath.length));
        else nextDirs.add(d);
      });
      let cur = parentOf(newPath);
      while (cur) { nextDirs.add(cur); cur = parentOf(cur); }
      saveDirs(nextDirs);
      return { path: newPath };
    },
    'fs.search': (params) => {
      const q = String(params.query || '').trim().toLowerCase();
      if (!q) return [];
      const fs = loadFs();
      const hits = [];
      Object.keys(fs).sort().forEach((p) => {
        if (hits.length >= 100) return;
        const parts = p.split('/');
        if (parts.some(isHidden)) return;
        if (p.toLowerCase().includes(q)) {
          hits.push({ path: p, name: baseName(p), line: 0, snippet: p });
        }
        const lines = fs[p].content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            const snippet = lines[i].trim().slice(0, 160);
            hits.push({ path: p, name: baseName(p), line: i + 1, snippet });
            break;
          }
        }
      });
      return hits.slice(0, 100);
    },
    'kv.get': (params) => {
      const key = String(params.key || '');
      if (!Object.prototype.hasOwnProperty.call(kv, key)) return { found: false };
      return { found: true, value: kv[key] };
    },
    'kv.set': (params) => {
      kv[String(params.key || '')] = params.value;
      saveJSON(KV_KEY, kv);
      return { ok: true };
    },
    'kv.delete': (params) => {
      delete kv[String(params.key || '')];
      saveJSON(KV_KEY, kv);
      return { ok: true };
    },
    'kv.list': () => kv,
    'capabilities.list': (params) => {
      if (params.capability === 'sync.provider') {
        return [{ id: 'nex-plugin-webdav-sync', name: 'WebDAV Sync', provides: ['sync.provider'] }];
      }
      return [];
    },
    'capabilities.invoke': (params) => {
      log.push({ type: 'capabilities.invoke', params });
      return { pulled: 0, pushed: 0 };
    },
    'chat.insert': (params) => {
      log.push({ type: 'chat.insert', params });
      return { ok: true };
    },
  };

  window.harness = {
    log,
    fsSnapshot: () => loadFs(),
    kvSnapshot: () => kv,
    // Simulate an external writer (sync provider / other device).
    externalWrite(path, content) {
      const fs = loadFs();
      fs[norm(path)] = { content, updatedAt: Date.now() + 1000 };
      saveFs(fs);
    },
    externalDelete(path) {
      const fs = loadFs();
      delete fs[norm(path)];
      saveFs(fs);
    },
    reset() {
      [FS_KEY, DIRS_KEY, KV_KEY].forEach((k) => localStorage.removeItem(k));
      kv = {};
    },
  };

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'nex.rpc' || !msg.reqId) return;
    if (event.source !== frame.contentWindow) return;
    const reply = (ok, data, error) => {
      frame.contentWindow.postMessage(
        { type: 'nex.rpc.result', reqId: msg.reqId, ok, data, error },
        '*',
      );
    };
    const handler = handlers[msg.method];
    if (!handler) {
      reply(false, undefined, 'unknown rpc method: ' + msg.method);
      return;
    }
    try {
      const data = handler(msg.params || {});
      reply(true, data);
      statusEl.textContent = msg.method + ' ok';
    } catch (err) {
      reply(false, undefined, err && (err.rpcError || err.message) ? (err.rpcError || err.message) : String(err));
      statusEl.textContent = msg.method + ' error';
    }
  });

  function pushInit() {
    statusEl.textContent = 'init sent';
    frame.contentWindow.postMessage({
      type: 'nex.host.init',
      pluginId: 'nex-plugin-notes',
      slot: slotSelect.value,
      theme: themeSelect.value,
      locale: 'zh-CN',
    }, '*');
  }

  frame.addEventListener('load', pushInit);
  slotSelect.addEventListener('change', () => { frame.src = frame.src; });
  themeSelect.addEventListener('change', pushInit);
  document.getElementById('reset-btn').addEventListener('click', () => {
    window.harness.reset();
    frame.src = frame.src;
  });
})();
