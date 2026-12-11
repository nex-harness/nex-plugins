(function () {
  var SCOPE = 'notes';
  var pending = {};
  var seq = 0;

  var state = {
    tree: [],
    allFiles: [],
    activePath: '',
    content: '',
    savedContent: '',
    mode: 'split',
    creatingKind: null,
    syncProviders: [],
  };

  var el = {
    treePane: document.getElementById('tree-pane'),
    toggleTreeBtn: document.getElementById('toggle-tree-btn'),
    searchInput: document.getElementById('search-input'),
    newNoteBtn: document.getElementById('new-note-btn'),
    newFolderBtn: document.getElementById('new-folder-btn'),
    createBar: document.getElementById('create-bar'),
    createInput: document.getElementById('create-input'),
    createSubmitBtn: document.getElementById('create-submit-btn'),
    treeList: document.getElementById('tree-list'),
    activePath: document.getElementById('active-path'),
    saveStatus: document.getElementById('save-status'),
    wikilinkBar: document.getElementById('wikilink-bar'),
    editor: document.getElementById('editor'),
    preview: document.getElementById('preview'),
    backlinksCount: document.getElementById('backlinks-count'),
    backlinksList: document.getElementById('backlinks-list'),
    insertChatBtn: document.getElementById('insert-chat-btn'),
    syncArea: document.getElementById('sync-area'),
    modeGroup: document.getElementById('mode-group'),
  };

  function rpc(method, params) {
    return new Promise(function (resolve, reject) {
      var reqId = 'rpc_' + (++seq);
      pending[reqId] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ type: 'nex.rpc', reqId: reqId, method: method, params: params || {} }, '*');
    });
  }

  window.addEventListener('message', function (e) {
    var msg = e.data;
    if (!msg) return;
    if (msg.type === 'nex.host.init') {
      document.body.classList.toggle('theme-dark', msg.theme === 'dark');
      if (msg.slot === 'workbench_tab' && state.mode === 'split') {
        setMode('edit');
      }
      return;
    }
    if (msg.type === 'nex.rpc.result' && msg.reqId && pending[msg.reqId]) {
      var h = pending[msg.reqId];
      delete pending[msg.reqId];
      if (msg.ok) h.resolve(msg.data);
      else h.reject(new Error(msg.error || 'RPC error'));
    }
  });

  function flattenFiles(entries) {
    var out = [];
    (entries || []).forEach(function (entry) {
      if (entry.is_dir) {
        out = out.concat(flattenFiles(entry.children || []));
      } else {
        out.push(entry.path);
      }
    });
    return out;
  }

  function escapeHTML(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderMarkdown(md) {
    var lines = String(md || '').split('\n');
    var html = [];
    var inCode = false;
    lines.forEach(function (line) {
      if (line.indexOf('```') === 0) {
        if (!inCode) {
          inCode = true;
          html.push('<pre><code>');
        } else {
          inCode = false;
          html.push('</code></pre>');
        }
        return;
      }
      if (inCode) {
        html.push(escapeHTML(line) + '\n');
        return;
      }
      var safe = escapeHTML(line)
        .replace(/\[\[([^\]\n]+)\]\]/g, function (_, inner) {
          var target = inner.split('|')[0].split('#')[0].trim();
          var label = inner.indexOf('|') >= 0 ? inner.split('|')[1] : inner;
          return '<a href="#" class="wikilink-inline" data-wikilink="' + escapeHTML(target) + '">[[' + label + ']]</a>';
        })
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

      if (/^###\s+/.test(safe)) html.push('<h3>' + safe.replace(/^###\s+/, '') + '</h3>');
      else if (/^##\s+/.test(safe)) html.push('<h2>' + safe.replace(/^##\s+/, '') + '</h2>');
      else if (/^#\s+/.test(safe)) html.push('<h1>' + safe.replace(/^#\s+/, '') + '</h1>');
      else if (/^[-*]\s+/.test(safe)) html.push('<div>• ' + safe.replace(/^[-*]\s+/, '') + '</div>');
      else if (safe.trim() === '') html.push('<br />');
      else html.push('<p>' + safe + '</p>');
    });
    if (inCode) html.push('</code></pre>');
    return html.join('');
  }

  function extractWikilinks(md) {
    var seen = {};
    var out = [];
    var re = /\[\[([^\]\n]+)\]\]/g;
    var m;
    while ((m = re.exec(md || '')) !== null) {
      var target = m[1].split('|')[0].split('#')[0].trim();
      if (target && !seen[target]) {
        seen[target] = true;
        out.push(target);
      }
    }
    return out;
  }

  function setMode(next) {
    state.mode = next;
    el.modeGroup.querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === next);
    });
    el.editor.classList.toggle('hidden', next === 'preview');
    el.preview.classList.toggle('hidden', next === 'edit');
  }

  function renderWikilinkBar() {
    var links = extractWikilinks(state.content);
    el.wikilinkBar.innerHTML = '';
    el.wikilinkBar.classList.toggle('hidden', links.length === 0);
    links.forEach(function (wl) {
      var btn = document.createElement('button');
      btn.className = 'wikilink-chip';
      btn.textContent = '[[' + wl + ']]';
      btn.onclick = function () {
        openWikilink(wl);
      };
      el.wikilinkBar.appendChild(btn);
    });
  }

  function renderPreview() {
    el.preview.innerHTML = renderMarkdown(state.content);
    el.preview.querySelectorAll('[data-wikilink]').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        openWikilink(a.getAttribute('data-wikilink'));
      });
    });
    renderWikilinkBar();
  }

  function renderTreeNodes(entries, depth) {
    (entries || []).forEach(function (entry) {
      var row = document.createElement('div');
      row.className = 'tree-item' + (!entry.is_dir && state.activePath === entry.path ? ' active' : '');
      row.style.paddingLeft = (8 + depth * 12) + 'px';

      var label = document.createElement('span');
      label.className = 'tree-item-label';
      label.textContent = (entry.is_dir ? '📁 ' : '📄 ') + entry.name;
      row.appendChild(label);

      var delBtn = document.createElement('button');
      delBtn.className = 'tree-del';
      delBtn.textContent = '✕';
      delBtn.onclick = function (e) {
        e.stopPropagation();
        rpc('fs.deletePath', { scope: SCOPE, path: entry.path }).then(refreshTree);
      };
      row.appendChild(delBtn);

      if (!entry.is_dir) {
        row.onclick = function () {
          openNote(entry.path);
        };
      }
      el.treeList.appendChild(row);
      if (entry.is_dir && entry.children) {
        renderTreeNodes(entry.children, depth + 1);
      }
    });
  }

  function refreshBacklinks(relPath) {
    if (!relPath) {
      el.backlinksCount.textContent = '0';
      el.backlinksList.innerHTML = '';
      return;
    }
    var targetFull = relPath.replace(/\.md$/i, '').toLowerCase();
    var targetBase = (relPath.split('/').pop() || '').replace(/\.md$/i, '').toLowerCase();
    var mdFiles = state.allFiles.filter(function (p) {
      return p !== relPath && /\.md$/i.test(p);
    });
    Promise.all(
      mdFiles.map(function (p) {
        return rpc('fs.readFile', { scope: SCOPE, path: p }).catch(function () {
          return null;
        });
      })
    ).then(function (files) {
      var hits = [];
      files.forEach(function (f) {
        if (!f || !f.content) return;
        var links = extractWikilinks(f.content);
        for (var i = 0; i < links.length; i++) {
          var norm = links[i].replace(/^\//, '').replace(/\.md$/i, '').toLowerCase();
          if (norm === targetFull || norm === targetBase) {
            hits.push(f.path);
            break;
          }
        }
      });
      el.backlinksCount.textContent = String(hits.length);
      el.backlinksList.innerHTML = '';
      hits.forEach(function (src) {
        var btn = document.createElement('button');
        btn.className = 'backlink-row';
        btn.textContent = src;
        btn.onclick = function () {
          openNote(src);
        };
        el.backlinksList.appendChild(btn);
      });
    });
  }

  function openNote(relPath) {
    rpc('fs.readFile', { scope: SCOPE, path: relPath }).then(function (file) {
      state.activePath = file.path;
      state.content = file.content;
      state.savedContent = file.content;
      el.activePath.textContent = file.path;
      el.editor.value = file.content;
      el.saveStatus.textContent = 'Saved';
      renderTree();
      renderPreview();
      refreshBacklinks(file.path);
    });
  }

  function openWikilink(target) {
    var norm = String(target || '').replace(/^\//, '').replace(/\.md$/i, '').toLowerCase();
    var match = state.allFiles.find(function (p) {
      return p.replace(/\.md$/i, '').toLowerCase() === norm;
    }) || state.allFiles.find(function (p) {
      return (p.split('/').pop() || '').replace(/\.md$/i, '').toLowerCase() === norm;
    });
    if (match) {
      openNote(match);
      return;
    }
    var newPath = /\.md$/i.test(target) ? target : target + '.md';
    rpc('fs.writeFile', { scope: SCOPE, path: newPath, content: '# ' + target + '\n\n' }).then(function () {
      return refreshTree().then(function () {
        openNote(newPath);
      });
    });
  }

  function renderTree() {
    el.treeList.innerHTML = '';
    renderTreeNodes(state.tree, 0);
  }

  function refreshTree() {
    return rpc('fs.listTree', { scope: SCOPE }).then(function (tree) {
      state.tree = tree || [];
      state.allFiles = flattenFiles(state.tree);
      if (state.allFiles.length === 0 && !state.activePath) {
        return rpc('fs.writeFile', {
          scope: SCOPE,
          path: 'Welcome.md',
          content: '# Welcome to Nex Notes\n\nThis Notes app runs as a sandboxed **.nexapp** plugin (`nex-plugin-notes`).\n\n- Link notes using `[[Welcome]]`\n- Enable `nex-plugin-webdav-sync` plugin to synchronize this vault automatically.\n',
        }).then(refreshTree);
      }
      renderTree();
      if (!state.activePath && state.allFiles.length > 0) {
        var first = state.allFiles.find(function (p) {
          return p.toLowerCase() === 'welcome.md';
        }) || state.allFiles[0];
        openNote(first);
      }
    });
  }

  function refreshSyncProviders() {
    rpc('capabilities.list', { capability: 'sync.provider' })
      .then(function (providers) {
        state.syncProviders = providers || [];
        el.syncArea.innerHTML = '';
        state.syncProviders.forEach(function (p) {
          var btn = document.createElement('button');
          btn.className = 'action-btn';
          btn.textContent = '↻ ' + p.name;
          btn.onclick = function () {
            btn.disabled = true;
            btn.textContent = 'Syncing…';
            rpc('capabilities.invoke', { plugin_id: p.id, action: 'sync', payload: { scope: SCOPE } })
              .then(function (res) {
                btn.disabled = false;
                btn.textContent = '↻ ' + p.name;
                var info = document.createElement('span');
                info.textContent = '↓' + (res.pulled || 0) + ' ↑' + (res.pushed || 0);
                el.syncArea.appendChild(info);
                setTimeout(function () {
                  if (info.parentNode) info.parentNode.removeChild(info);
                }, 4000);
                refreshTree().then(function () {
                  if (state.activePath) openNote(state.activePath);
                });
              })
              .catch(function (err) {
                btn.disabled = false;
                btn.textContent = '↻ ' + p.name + ' (Err)';
                el.saveStatus.textContent = err.message;
              });
          };
          el.syncArea.appendChild(btn);
        });
      })
      .catch(function () {});
  }

  var saveTimer = null;
  function saveCurrent() {
    if (!state.activePath) return Promise.resolve();
    el.saveStatus.textContent = 'Saving…';
    return rpc('fs.writeFile', { scope: SCOPE, path: state.activePath, content: state.content }).then(function () {
      state.savedContent = state.content;
      el.saveStatus.textContent = 'Saved';
      refreshBacklinks(state.activePath);
    });
  }

  el.editor.addEventListener('input', function () {
    state.content = el.editor.value;
    el.saveStatus.textContent = 'Unsaved';
    renderPreview();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveCurrent, 600);
  });

  el.editor.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (saveTimer) clearTimeout(saveTimer);
      saveCurrent();
    }
  });

  el.toggleTreeBtn.onclick = function () {
    el.treePane.classList.toggle('hidden');
  };

  el.modeGroup.querySelectorAll('.seg-btn').forEach(function (btn) {
    btn.onclick = function () {
      setMode(btn.getAttribute('data-mode'));
    };
  });

  el.newNoteBtn.onclick = function () {
    state.creatingKind = 'note';
    el.createInput.value = '';
    el.createInput.placeholder = 'folder/note.md';
    el.createBar.classList.remove('hidden');
    el.createInput.focus();
  };

  el.newFolderBtn.onclick = function () {
    state.creatingKind = 'folder';
    el.createInput.value = '';
    el.createInput.placeholder = 'folder-name';
    el.createBar.classList.remove('hidden');
    el.createInput.focus();
  };

  function submitCreate() {
    var val = el.createInput.value.trim();
    if (!val) {
      el.createBar.classList.add('hidden');
      return;
    }
    el.createBar.classList.add('hidden');
    if (state.creatingKind === 'folder') {
      rpc('fs.createFolder', { scope: SCOPE, path: val }).then(refreshTree);
      return;
    }
    var p = /\.[a-z0-9]+$/i.test(val) ? val : val + '.md';
    var title = p.split('/').pop().replace(/\.md$/i, '');
    rpc('fs.writeFile', { scope: SCOPE, path: p, content: '# ' + title + '\n\n' }).then(function () {
      return refreshTree().then(function () {
        openNote(p);
      });
    });
  }

  el.createSubmitBtn.onclick = submitCreate;
  el.createInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') submitCreate();
    if (e.key === 'Escape') el.createBar.classList.add('hidden');
  });

  el.searchInput.addEventListener('input', function () {
    var q = el.searchInput.value.trim();
    if (!q) {
      renderTree();
      return;
    }
    rpc('fs.search', { scope: SCOPE, query: q }).then(function (hits) {
      el.treeList.innerHTML = '';
      (hits || []).forEach(function (h) {
        var row = document.createElement('div');
        row.className = 'tree-item';
        row.textContent = h.path;
        row.onclick = function () {
          openNote(h.path);
        };
        el.treeList.appendChild(row);
      });
    });
  });

  el.insertChatBtn.onclick = function () {
    if (!state.activePath) return;
    var excerpt = state.content.length > 1800 ? state.content.slice(0, 1800) + '\n...' : state.content;
    var text = '[Note: ' + state.activePath + ']\n```markdown\n' + excerpt + '\n```';
    rpc('chat.insert', { text: text });
  };

  rpc('host.context').then(function (ctx) {
    if (ctx && ctx.theme) {
      document.body.classList.toggle('theme-dark', ctx.theme === 'dark');
    }
    if (ctx && ctx.slot === 'workbench_tab') {
      setMode('edit');
    }
  }).catch(function () {});

  refreshTree();
  refreshSyncProviders();
})();
