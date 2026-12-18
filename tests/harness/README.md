# Notes plugin local harness

A mock Nex host for testing `plugins/nex-plugin-notes/ui` in a browser without a
running Nex server. It implements the `nex.rpc` postMessage protocol
(`fs.*`, `kv.*`, `capabilities.*`, `chat.insert`, `host.context`) against a
localStorage-backed fake filesystem, and loads the plugin in an iframe with the
same sandbox flags as the real host (`allow-scripts allow-forms allow-popups`).

## Run

```bash
python3 tests/harness/serve.py 8791
# open http://127.0.0.1:8791/tests/harness/index.html
```

`serve.py` sends `Access-Control-Allow-Origin: *` like the real Nex server, which
the sandboxed iframe (opaque origin) needs in order to load ES modules.

- `?debug=1` adds `allow-same-origin` to the iframe sandbox so automation can
  introspect the plugin DOM. The RPC protocol is unchanged.
- The toolbar can switch `slot` (`workbench_tab` / `rail`) and `theme`, and
  reset storage.
- `window.harness` exposes helpers for automation:
  - `harness.fsSnapshot()` / `harness.kvSnapshot()`
  - `harness.externalWrite(path, content)` — simulate a sync provider / other device writing a file
  - `harness.externalDelete(path)`
  - `harness.reset()`
  - `harness.log` — recorded `chat.insert` / `capabilities.invoke` calls
