# Nex Plugins (`nex-plugins`)

Official external `.nexapp` plugins for [Nex-v3](https://github.com/nex-harness/Nex).

## Included Plugins

- `plugins/nex-plugin-telegram-notify` — Headless `notify.channel` plugin for delivering task completions & approval alerts to Telegram.
- `plugins/nex-plugin-webdav-sync` — Headless `sync.provider` plugin for Local-First bidirectional WebDAV synchronization (supports conflict-safe backups and scheduled sync).
- `plugins/nex-plugin-notes` — Micro-app UI (`rail` + `workbench_tab`) for Local-First Markdown notes with `[[wikilinks]]`, backlinks, Chat insertion, and automatic integration with any installed `sync.provider`.

## Packaging `.nexapp` Bundles

```bash
./scripts/pack.sh
```

Outputs `dist/nex-plugin-telegram-notify.nexapp`, `dist/nex-plugin-webdav-sync.nexapp`, and `dist/nex-plugin-notes.nexapp` (or `nex-plugin-<name>-<version|hash>.nexapp` when a suffix is passed). You can also mount any `plugins/<name>` directory directly inside **Nex Settings → Plugins** for live development.
