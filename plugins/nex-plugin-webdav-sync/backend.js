function parseBaseUrl(rawUrl) {
  var trimmed = String(rawUrl || '').trim();
  var m = /^(https?:)\/\/([^/?#]+)(\/[^?#]*)?/i.exec(trimmed);
  if (!m) {
    throw new Error('nex-plugin-webdav-sync: invalid webdav_url: ' + trimmed);
  }
  var origin = m[1].toLowerCase() + '//' + m[2];
  var basePath = m[3] || '/';
  if (basePath.charAt(basePath.length - 1) !== '/') {
    basePath += '/';
  }
  return { origin: origin, basePath: basePath };
}

function buildUrl(base, relPath, isDir) {
  if (!relPath) {
    return base.origin + base.basePath;
  }
  var segs = String(relPath).replace(/^\/+|\/+$/g, '').split('/');
  var encoded = [];
  for (var i = 0; i < segs.length; i++) {
    encoded.push(encodeURIComponent(segs[i]));
  }
  var p = base.basePath + encoded.join('/');
  if (isDir && p.charAt(p.length - 1) !== '/') {
    p += '/';
  }
  return base.origin + p;
}

function extractXmlTag(xmlBlock, localName) {
  var re = new RegExp('<(?:[a-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?' + localName + '>', 'i');
  var m = re.exec(xmlBlock);
  return m ? m[1].trim() : '';
}

function hasCollectionTag(xmlBlock) {
  return /<(?:[a-z0-9_-]+:)?collection(?:\s[^>]*)?\/?>/i.test(xmlBlock);
}

function decodeHrefToRel(href, basePath) {
  var raw = String(href || '').trim();
  var protoMatch = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(raw);
  if (protoMatch) {
    raw = protoMatch[1] || '/';
  }
  try {
    raw = decodeURIComponent(raw);
  } catch (e) {
    // keep raw
  }
  var cleanHref = raw.replace(/\/+$/, '');
  var cleanBase = basePath.replace(/\/+$/, '');
  if (cleanBase) {
    if (cleanHref === cleanBase) return '';
    if (cleanHref.indexOf(cleanBase + '/') !== 0) return null;
    cleanHref = cleanHref.slice(cleanBase.length + 1);
  } else {
    cleanHref = cleanHref.replace(/^\/+/, '');
  }
  return cleanHref;
}

function isIgnoredName(rel) {
  var parts = rel.split('/');
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i] || parts[i].charAt(0) === '.') return true;
  }
  return false;
}

function davRequest(cfg, method, url, headers, body) {
  return nex.http.fetch({
    method: method,
    url: url,
    headers: headers || {},
    body: body || '',
    username: cfg.username,
    password: cfg.password,
  });
}

function propfindDir(cfg, base, relDir) {
  var propBody = '<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getetag/><D:getlastmodified/></D:prop></D:propfind>';
  var resp = davRequest(
    cfg,
    'PROPFIND',
    buildUrl(base, relDir, true),
    {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    propBody
  );
  if (resp.status === 404) return [];
  if (resp.status >= 400) {
    throw new Error('webdav PROPFIND "' + relDir + '" returned HTTP ' + resp.status);
  }

  var entries = [];
  var respRe = /<(?:[a-z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?response>/gi;
  var curDirNorm = String(relDir || '').replace(/^\/+|\/+$/g, '');
  var match;
  while ((match = respRe.exec(resp.body || '')) !== null) {
    var block = match[1];
    var href = extractXmlTag(block, 'href');
    var rel = decodeHrefToRel(href, base.basePath);
    if (rel === null || rel === '' || rel === curDirNorm) continue;
    if (isIgnoredName(rel)) continue;
    var isDir = hasCollectionTag(block) || href.charAt(href.length - 1) === '/';
    var etag = extractXmlTag(block, 'getetag');
    var mtimeStr = extractXmlTag(block, 'getlastmodified');
    var mtime = mtimeStr ? Date.parse(mtimeStr) || 0 : 0;
    entries.push({
      relPath: rel,
      isDir: isDir,
      etag: etag,
      mtime: mtime,
    });
  }
  return entries;
}

function listAllRemoteFiles(cfg, base) {
  var files = {};
  var queue = [''];
  var visited = {};
  while (queue.length > 0) {
    var dir = queue.shift();
    if (visited[dir]) continue;
    visited[dir] = true;
    var list = propfindDir(cfg, base, dir);
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item.isDir) {
        queue.push(item.relPath);
      } else {
        files[item.relPath] = item;
      }
    }
  }
  return files;
}

function ensureRemoteDirs(cfg, base, relPath) {
  var idx = relPath.lastIndexOf('/');
  if (idx <= 0) return;
  var dir = relPath.slice(0, idx);
  var parts = dir.split('/');
  var cur = '';
  for (var i = 0; i < parts.length; i++) {
    cur = cur ? cur + '/' + parts[i] : parts[i];
    var resp = davRequest(cfg, 'MKCOL', buildUrl(base, cur, true), {}, '');
    if (resp.status >= 400 && resp.status !== 405) {
      throw new Error('webdav MKCOL "' + cur + '" returned HTTP ' + resp.status);
    }
  }
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatConflictStamp() {
  var d = new Date();
  return (
    String(d.getFullYear()) +
    pad2(d.getMonth() + 1) +
    pad2(d.getDate()) +
    '-' +
    pad2(d.getHours()) +
    pad2(d.getMinutes()) +
    pad2(d.getSeconds())
  );
}

function makeConflictPath(relPath) {
  var dot = relPath.lastIndexOf('.');
  var slash = relPath.lastIndexOf('/');
  var stamp = formatConflictStamp();
  if (dot > slash) {
    return relPath.slice(0, dot) + ' (conflict ' + stamp + ')' + relPath.slice(dot);
  }
  return relPath + ' (conflict ' + stamp + ')';
}

function remoteChanged(rem, state) {
  if (rem.etag && state.etag) return rem.etag !== state.etag;
  if (rem.mtime > 0 && state.mtime > 0) return rem.mtime !== state.mtime;
  return rem.etag !== state.etag;
}

function loadConfig(payload) {
  var c = nex.config || {};
  var url = String((payload && payload.webdav_url) || c.webdav_url || '').trim();
  var username = String((payload && payload.webdav_username) || c.webdav_username || '').trim();
  var password = String((payload && payload.webdav_password) || nex.secrets.get('webdav_password') || '');
  var scope = String((payload && payload.scope) || c.scope || 'notes').trim() || 'notes';
  return { url: url, username: username, password: password, scope: scope };
}

function testConnection(payload) {
  var cfg = loadConfig(payload);
  var base = parseBaseUrl(cfg.url);
  var propBody = '<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>';
  var resp = davRequest(
    cfg,
    'PROPFIND',
    buildUrl(base, '', true),
    {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    propBody
  );
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('WebDAV authentication failed (HTTP ' + resp.status + ')');
  }
  if (resp.status >= 400) {
    throw new Error('WebDAV probe returned HTTP ' + resp.status);
  }
  return { ok: true, status: resp.status };
}

function syncScope(payload) {
  var cfg = loadConfig(payload);
  var base = parseBaseUrl(cfg.url);
  var scope = cfg.scope;
  var kvKey = 'sync_state:' + scope;
  var stateMap = nex.kv.get(kvKey) || {};
  var localList = nex.fs.scanFiles(scope) || [];
  var localFiles = {};
  for (var i = 0; i < localList.length; i++) {
    localFiles[localList[i].path] = localList[i];
  }
  var remoteFiles = listAllRemoteFiles(cfg, base);

  var allPaths = {};
  var k;
  for (k in localFiles) allPaths[k] = true;
  for (k in remoteFiles) allPaths[k] = true;
  for (k in stateMap) allPaths[k] = true;

  var result = {
    scope: scope,
    pulled: 0,
    pushed: 0,
    deleted: 0,
    conflicts: 0,
    synced_at: Date.now(),
  };

  var pullRemote = function (p, rem) {
    var dl = nex.http.downloadToFS(scope, p, {
      method: 'GET',
      url: buildUrl(base, p, false),
      username: cfg.username,
      password: cfg.password,
    });
    var etag = (dl.headers && dl.headers.etag) || rem.etag || '';
    stateMap[p] = {
      etag: etag,
      mtime: rem.mtime || 0,
      localHash: dl.hash,
    };
  };

  var pushLocal = function (p, loc) {
    ensureRemoteDirs(cfg, base, p);
    var up = nex.http.uploadFromFS(scope, p, {
      method: 'PUT',
      url: buildUrl(base, p, false),
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      username: cfg.username,
      password: cfg.password,
    });
    if (up.status >= 400) {
      throw new Error('webdav PUT "' + p + '" returned HTTP ' + up.status);
    }
    var etag = (up.headers && up.headers.etag) || '';
    var lm = up.headers && up.headers['last-modified'] ? Date.parse(up.headers['last-modified']) || 0 : 0;
    stateMap[p] = {
      etag: etag,
      mtime: lm,
      localHash: loc.hash,
    };
  };

  for (var p in allPaths) {
    var loc = localFiles[p];
    var rem = remoteFiles[p];
    var st = stateMap[p];

    if (loc && !rem) {
      if (st && loc.hash === st.localHash) {
        nex.fs.deletePath(scope, p);
        delete stateMap[p];
        result.deleted++;
      } else {
        pushLocal(p, loc);
        result.pushed++;
      }
    } else if (!loc && rem) {
      if (st && !remoteChanged(rem, st)) {
        var delResp = davRequest(cfg, 'DELETE', buildUrl(base, p, false), {}, '');
        if (delResp.status >= 400 && delResp.status !== 404) {
          throw new Error('webdav DELETE "' + p + '" returned HTTP ' + delResp.status);
        }
        delete stateMap[p];
        result.deleted++;
      } else {
        pullRemote(p, rem);
        result.pulled++;
      }
    } else if (loc && rem) {
      if (!st) {
        var existingLocal = nex.fs.readFile(scope, p);
        var remoteFetch = davRequest(cfg, 'GET', buildUrl(base, p, false), {}, '');
        if (remoteFetch.status >= 400) {
          throw new Error('webdav GET "' + p + '" returned HTTP ' + remoteFetch.status);
        }
        if (remoteFetch.body !== existingLocal.content) {
          nex.fs.writeFile(scope, makeConflictPath(p), existingLocal.content);
          var wr = nex.fs.writeFile(scope, p, remoteFetch.body);
          stateMap[p] = {
            etag: (remoteFetch.headers && remoteFetch.headers.etag) || rem.etag || '',
            mtime: rem.mtime || 0,
            localHash: wr.hash,
          };
          result.conflicts++;
        } else {
          stateMap[p] = {
            etag: (remoteFetch.headers && remoteFetch.headers.etag) || rem.etag || '',
            mtime: rem.mtime || 0,
            localHash: existingLocal.hash,
          };
        }
      } else {
        var locDirty = loc.hash !== st.localHash;
        var remDirty = remoteChanged(rem, st);
        if (locDirty && !remDirty) {
          pushLocal(p, loc);
          result.pushed++;
        } else if (!locDirty && remDirty) {
          pullRemote(p, rem);
          result.pulled++;
        } else if (locDirty && remDirty) {
          var prevLocal = nex.fs.readFile(scope, p);
          var remGet = davRequest(cfg, 'GET', buildUrl(base, p, false), {}, '');
          if (remGet.status >= 400) {
            throw new Error('webdav GET "' + p + '" returned HTTP ' + remGet.status);
          }
          if (remGet.body !== prevLocal.content) {
            nex.fs.writeFile(scope, makeConflictPath(p), prevLocal.content);
            var wrConflict = nex.fs.writeFile(scope, p, remGet.body);
            stateMap[p] = {
              etag: (remGet.headers && remGet.headers.etag) || rem.etag || '',
              mtime: rem.mtime || 0,
              localHash: wrConflict.hash,
            };
            result.conflicts++;
          } else {
            stateMap[p] = {
              etag: (remGet.headers && remGet.headers.etag) || rem.etag || '',
              mtime: rem.mtime || 0,
              localHash: prevLocal.hash,
            };
          }
        }
      }
    } else if (!loc && !rem && st) {
      delete stateMap[p];
    }
  }

  nex.kv.set(kvKey, stateMap);
  return result;
}

exports.onAction = function (action, payload) {
  if (action === 'test') {
    return testConnection(payload);
  }
  if (action === 'sync') {
    return syncScope(payload);
  }
  throw new Error('nex-plugin-webdav-sync: unknown action ' + action);
};

exports.onSchedule = function () {
  var cfg = nex.config || {};
  if (!cfg.webdav_url) return { skipped: true };
  return syncScope({ scope: cfg.scope || 'notes' });
};
