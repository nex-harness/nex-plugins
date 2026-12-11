# Nex Plugins (`nex-plugins`)

Official external `.nexapp` plugins for [Nex-v3](https://github.com/nex-harness/Nex).

## Included Plugins

- `plugins/telegram-notify` — Headless `notify.channel` plugin for delivering task completions & approval alerts to Telegram.
- `plugins/webdav-sync` — Headless `sync.provider` plugin for Local-First bidirectional WebDAV synchronization (supports conflict-safe backups and scheduled sync).
- `plugins/notes` — Micro-app UI (`rail` + `workbench_tab`) for Local-First Markdown notes with `[[wikilinks]]`, backlinks, Chat insertion, and automatic integration with any installed `sync.provider`.

## Packaging `.nexapp` Bundles

```bash
./scripts/pack.sh
```

Outputs `dist/telegram-notify.nexapp`, `dist/webdav-sync.nexapp`, and `dist/notes.nexapp`, or mount any `plugins/<name>` directory directly inside **Nex Settings → Plugins** for live development.
