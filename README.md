# Nex Plugins (`nex-plugins`)

Official external `.nexapp` plugins for [Nex-v3](https://github.com/nex-harness/Nex).

## Included Plugins

- `plugins/nex-channel-telegram` — Bidirectional `im.channel` plugin for Telegram bots (`http_poll` & `webhook`, inline buttons, live streaming edits, forum topics, voice/image attachments; supports multiple bot instances).
- `plugins/nex-channel-discord` — Bidirectional `im.channel` plugin for Discord Gateway v10 bots (`websocket`, Message Components buttons, threads, live edits, attachments; supports multiple bot instances).
- `plugins/nex-plugin-telegram-notify` — Headless `notify.channel` plugin for delivering one-way task completions & approval alerts to Telegram.
- `plugins/nex-plugin-webdav-sync` — Headless `sync.provider` plugin for Local-First bidirectional WebDAV synchronization (supports conflict-safe backups and scheduled sync).
- `plugins/nex-plugin-notes` — Micro-app UI (`rail` + `workbench_tab`) for Local-First Markdown notes: CodeMirror 6 editor with Live Preview-lite (hidden markers on inactive lines, clickable task checkboxes, wikilink/tag autocompletion, formatting shortcuts); markdown-it reading view (tables, task lists, callouts, `==highlight==`, code highlighting, wikilinks/tags); right-hand inspector panel (outline / links & unlinked mentions / tags / frontmatter properties); multi-tab workspace with back/forward history; full-vault search panel with highlight & replace-all; `⌘P` quick switcher (favorites + recent first) and `⌘⇧P` command palette; link graph view; drag-to-move in the file tree; multiple vaults with a vault switcher & storage-path view; indexed backlinks, rename with automatic wikilink rewrite, recycle bin (`.trash/`), hash-based conflict detection, Chat insertion, and automatic integration with any installed `sync.provider`.
- `plugins/nex-plugin-openrouter` — Declarative `ai.provider` preset for OpenRouter (`openai_chat`, custom headers, optional HTTP/SOCKS5 proxy, curated Claude/GPT/Gemini models).
- `plugins/nex-plugin-deepseek` — Declarative `ai.provider` preset for DeepSeek (`deepseek-chat` and `deepseek-reasoner` with caching & proxy support).
- `plugins/nex-plugin-pr-review` — Workflow bundle (`workflow` + `agent.skill` + `agent.tool`) providing `/pr-review`, the `pr-review-checklist` skill, and the `pr_review_checklist` Runner tool.

## Packaging `.nexapp` Bundles

```bash
./scripts/pack.sh
```

Outputs `dist/*.nexapp`, `dist/checksums.txt`, and `dist/catalog.json`. You can also mount any `plugins/<name>` directory directly inside **Nex Settings → Plugins** for live development.
