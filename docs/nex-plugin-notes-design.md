# nex-plugin-notes 重构设计（对齐 Obsidian 体验）

- 状态：**P0 ✅、P1 ✅、P2 ✅（核心项）**；剩余可选项见 §12（KaTeX/Mermaid、表格编辑、多选批量、导出下载、sync 定时器）
- 范围：`plugins/nex-plugin-notes`（插件侧），宿主改动另列 backlog
- 决策：编辑器内核 **CodeMirror 6 + esbuild 预打包**；第一版（P1）必须包含 **完整 Markdown 语法 + 阅读视图排版**、**全库搜索面板（高亮/替换）**、**多标签页 + 前进后退**；宿主能力改动**后置**。

---

## 1. 现状与缺口

当前实现（`ui/app.js` 463 行 IIFE + `ui/styles.css` 339 行，零依赖）：

- 编辑器是 `<textarea>`，只有 Cmd+S 与 600ms debounce 自动保存。
- 渲染是手写逐行处理，只支持 `#~###`、`**bold**`、`` `code` ``、```` ``` ```` 代码块、单层 `- ` 列表。
- 文件树恒展开，无折叠 / 重命名 / 拖拽 / 右键菜单。
- 搜索直接透传 `fs.search`，丢弃 snippet，无高亮、无替换、上限 100 条。
- 入链每次保存都全库 `fs.readFile`，无索引。
- 完全没有使用宿主 `kv.*`，任何 UI 状态刷新即丢。

主要缺口按严重度：

| 组 | 问题 |
|---|---|
| A 数据安全 | `openNote()` 不清 `saveTimer` → 切页丢字；无并发/冲突检测（`readFile` 已返回 `hash` 但未使用）；删除无确认/无回收站；无重命名（`fs.renamePath` 未用）；`escapeHTML` 不转义引号造成属性注入 |
| B 编辑体验 | 无语法高亮、无 Live Preview；缺有序/嵌套/任务列表、引用块、表格、分隔线、链接、图片、斜体、删除线、脚注、callout、KaTeX、Mermaid；无列表续行/Tab 缩进/括号配对；无命令面板/快捷键体系/字数统计/大纲 |
| C 知识管理 | 入链全库重读；无标签体系、frontmatter 编辑、alias 解析、heading 定位、embed；搜索弱；无图谱/面包屑/最近/收藏/多标签页/历史/附件 |
| D 工程 | 未用 `kv.*`；无设置项；单文件无模块化无测试；无外部变更检测 |

---

## 2. 宿主约束（决定架构，来自 Nex-v3 源码）

| 约束 | 影响 |
|---|---|
| iframe `sandbox="allow-scripts allow-forms allow-popups"`（`clients/web/src/features/PluginHostFrame.tsx`）→ 不透明源 | 无 localStorage / IndexedDB → 状态必须走 `kv.*`；无 `allow-downloads` → 导出只能复制到剪贴板；剪贴板 API 需 fallback；不能依赖 cookie |
| RPC 全集（`pkg/appplugin/runtime_goja.go:485-560`） | `plugin.info/invoke`、`fs.listTree/scanFiles/readFile/writeFile/createFolder/renamePath/deletePath/search`、`kv.*`、`capabilities.list/invoke`；宿主侧 `host.context`、`chat.insert` |
| `fs.readFile` 返回 `hash` + `updated_at`，`fs.scanFiles` 返回全库 `hash/size/updated_at` | 乐观并发控制 + 增量索引的基础，无需改宿主 |
| 忽略隐藏文件与 `*.tmp`（`primitives.go:156`） | 不能在 vault 内放 `.notes/` 等配置目录，状态只能进 KV |
| scope 目录 `dataRoot/notes` 与 `nex-plugin-webdav-sync` 共享 | 跨插件并发是真实场景，冲突检测必须做 |
| 资源只从插件包 `assets/` 取，vault 文件没有可用 URL | 笔记内图片/附件预览需宿主新增能力（backlog） |
| 无文件变更事件 | 外部变更检测需 focus / 轮询 / 同步后 `scanFiles` 哈希比对 |

---

## 3. 目标与非目标

**目标**：日常可用的 Obsidian 级子集；vault 始终是纯 Markdown 且 Obsidian 兼容，专有状态一律不进 vault；离线单机可用。

**非目标（本版）**：插件生态 / 自定义主题、多 vault、协同编辑、移动端专用布局（仅保证窄屏不崩）。

---

## 4. 架构

### 4.1 目录与构建

```
plugins/nex-plugin-notes/
  manifest.json
  package.json          # 仅 devDependencies: esbuild + codemirror + markdown-it 等
  src/
    main.js             # 入口：引导、订阅 host 消息
    rpc.js              # RPC 封装（超时、错误归一化）
    store.js            # 保存队列 / 冲突 / dirty 追踪
    vault.js            # 索引器（增量 + KV 指纹）
    editor/
      setup.js          # CM6 扩展装配
      theme.js          # 跟随 host.context.theme 的 CM6 主题
      commands.js       # 命令与快捷键表
      markdown/
        parser.js       # markdown-it 实例（唯一语法真相来源）
        preview.js      # 阅读视图渲染 + sanitize + 懒加载重资源
        decorations.js  # P2：Live Preview 装饰器
      paste.js          # 粘贴/拖放/URL 转 Markdown
    panels/
      tree.js           # 文件树（折叠/右键/重命名/拖拽）
      tabs.js           # 多标签页 + 导航历史
      search.js         # 全库搜索面板
      outline.js        # P2：大纲
      backlinks.js      # P2：出链/入链/未链接提及
      tags.js           # P2：标签
      quick-switch.js   # Cmd+P
      palette.js        # 命令面板
    workspace.js        # 布局状态 + KV 持久化
  ui/
    index.html
    styles.css          # 用 CSS 变量 + 宿主主题
    vendor/*.js         # esbuild 产物（入库）
```

- `npm run build` → esbuild `--bundle --format=esm --minify --splitting` 输出到 `ui/vendor/`；**产物入库**，`scripts/pack.sh` 无需修改。
- 不引 CDN：离线优先、版本可控。
- CI 增一步「重新 build 后 `git diff --exit-code ui/vendor`」防产物漂移。

### 4.2 模块职责

| 模块 | 职责 |
|---|---|
| `rpc.js` | `postMessage` RPC 封装、超时、错误归一化、`capabilities.invoke` |
| `store.js` | 串行保存队列；切 tab / 切笔记 / `visibilitychange` / `beforeunload` 强制 flush；基于 `hash` 的乐观并发；冲突决议 |
| `vault.js` | 基于 `fs.scanFiles` 的哈希增量索引；`refresh()` / `reindexAll()`；外部变更检测（focus + 30s 轮询 + 手动同步后） |
| `editor/` | CM6 装配、主题、命令/快捷键、粘贴、markdown 解析、阅读视图、装饰器 |
| `panels/` | 文件树、标签页、搜索面板、快速切换、命令面板及 P2 面板 |
| `workspace.js` | 布局模型与 KV 快照（debounce 落盘） |

### 4.3 单语法真相来源

`src/editor/markdown/parser.js` 创建唯一 `markdown-it` 实例；阅读视图渲染与 CM6 装饰器（P2）都消费同一份 token 流 / 同一套自定义规则（wikilink、tag、checkbox），避免两视图结果不一致。

---

## 5. 保存协议与冲突处理（P0）

### 5.1 状态机

```
clean ──edit──▶ dirty ──(600ms debounce / Cmd+S / flush)──▶ saving ──ok──▶ clean
                                   │                            │
                                   │                     hash 不一致
                                   │                            ▼
                                   └──────────────────────── conflict
```

### 5.2 规则

1. **单一保存队列**：任意时刻最多一个 `fs.writeFile` in-flight；期间的新编辑合并为下一次。
2. **切页 / 切 tab 先 flush**：`await flush()` 完成后才加载新笔记（修掉当前丢字 bug）。
3. **乐观并发**：每次保存携带上次读到的 `expectedHash`；保存前用 `fs.readFile`（或 `scanFiles` 缓存）取远端 `hash`：
   - 一致 → 写入，更新 `savedHash`。
   - 不一致 → 进入 `conflict`，弹出决议条：
     - **保留本地**：以远端 hash 为基线强制覆盖（记录一条 `notes.conflicts` 日志）。
     - **载入远端**：丢弃本地编辑（先提示可复制到剪贴板）。
     - **另存副本**：写 `标题 (冲突副本 YYYYMMDD-HHmm).md`。
4. **冲突期间暂停自动保存**，避免覆盖扩大。
5. **删除保护**：删除当前活动笔记前先 `flush` 再关闭 tab；`fs.deletePath` 改为先 `renamePath` 到 `.trash/<原名>.<时间戳>.md`（宿主忽略点目录 → 不在树里显示），提供「回收站」恢复。
6. **外部变更**：`vault.refresh()` 检测到当前笔记 `updatedAt/hash` 变大且本地 clean → 静默重载；本地 dirty → 走冲突流程。
7. **`hash` 修复**：所有 HTML 改用 DOM API（`textContent` / `setAttribute`）构建，渲染结果统一过 sanitize 白名单（`href` 仅允许 `http: https: mailto: #`），禁止 `innerHTML` 拼接外部内容。

---

## 6. 增量索引（P1）

### 6.1 数据结构

```jsonc
// kv: notes.index.v1
{
  "fingerprint": "<scanFiles 排序后 hash 串联的 sha256>",
  "files": {
    "folder/note.md": {
      "hash": "…", "size": 1234, "updatedAt": 1730000000000,
      "title": "note", "aliases": [], "tags": ["#work/a"],
      "headings": [{ "level": 2, "text": "…", "line": 12 }],
      "links": [{ "target": "note-b", "alias": null, "heading": null }],
      "frontmatter": { "title": "…", "tags": ["…"] }
    }
  },
  "backlinks": { "note-b": ["folder/note.md"] },
  "tags": { "work/a": ["folder/note.md"] }
}
```

### 6.2 更新策略

- `refresh()`：`fs.scanFiles` 取全库元数据 → 与 KV 中记录的 `hash` 比对 → **只 `fs.readFile` 新增/变更文件** → 重算受影响条目的 links/tags → 更新 `backlinks`/`tags` 反向表 → 写回 KV（debounce + 分片防超限）。
- 打开某笔记时优先用索引里的 frontmatter / heading / 出链，避免额外读盘。
- 入链查询变 O(1)（`backlinks[note]`），彻底替换现在的全库重读。
- 索引大小保护：单文件 > 2MB 跳过正文解析（仅记录元数据）。

---

## 7. 编辑器（CodeMirror 6）

### 7.1 扩展装配清单（`editor/setup.js`）

- `markdown()` 语言 + 自定义 `StreamLanguage` 补充 wikilink / tag / frontmatter / checkbox 高亮。
- `history()` + `historyKeymap`、`drawSelection`、`rectangularSelection`、`dropCursor`、`highlightActiveLine`、`highlightActiveLineGutter`、`lineNumbers`（可关）。
- `autocompletion`：`[[` 补全笔记名（来源 `vault.index`）、`#` 补全标签、`]` 括号自动配对。
- `keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...notesKeymap])`。
- `EditorView.lineWrapping`；`updateListener` → dirty + debounce 保存 + 字数统计 + 当前大纲同步。
- 主题：CSS 变量跟随 `host.context.theme`（`theme-dark` 类切换），字号/行宽来自 workspace 设置。

### 7.2 快捷键表（默认）

| 快捷键 | 命令 |
|---|---|
| Cmd+S | 立即保存 |
| Cmd+P / Cmd+O | 快速切换笔记 |
| Cmd+Shift+P | 命令面板 |
| Cmd+Shift+F | 全库搜索 |
| Cmd+F | 当前笔记内查找替换（CM6 search） |
| Cmd+B / Cmd+I | 加粗 / 斜体 |
| Cmd+K | 插入 Markdown 链接 |
| Cmd+E | 切换阅读/编辑视图 |
| Cmd+N | 新建笔记 |
| Cmd+\ | 开关侧栏 |
| Cmd+W | 关闭当前 tab |
| Cmd+Alt+←/→ 或 Cmd+[ / ] | 导航后退 / 前进 |
| Tab / Shift+Tab（列表/代码块内） | 缩进 / 反缩进 |
| Enter（列表/任务/引用内） | 续行；空项时退出列表 |
| Backspace（列表行首） | 降级为普通段落 |

### 7.3 粘贴与拖放（`editor/paste.js`）

- 粘贴纯文本 URL → 有选区则 `[选中文本](url)`，否则 `[url](url)`。
- 粘贴富文本 HTML → 走 `turndown` 类转换回 Markdown（仅取 `text/html` 里的纯结构）。
- 粘贴本地文件/图片：宿主暂无二进制写入能力 → 提示「暂不支持附件」（待宿主 backlog）。

### 7.4 Live Preview（P2，非本版）

- 基于 CM6 `ViewPlugin` + 语法树做行内装饰：标题字号、加粗/斜体/删除线、行内代码、wikilink 可点击、任务复选框可勾选、链接隐藏标记符。
- 光标所在行「揭示源码」（`rangeAroundSelection` expand），保证可编辑性。
- 所有装饰只影响显示，绝不改写文档文本。

---

## 8. 阅读视图渲染（P1）

- `markdown-it` 配置：`html: false`、`linkify: true`、`breaks: false`，启用自定义插件：
  - wikilink `[[…]]`（支持 `|alias` 与 `#heading`，渲染为带 `data-wikilink` 的 `<a>`）
  - `#tag` 渲染为可点击标签（排除代码块/行内代码/URL）
  - `markdown-it-task-lists`、`footnote`、`anchor`、`deflist`
  - 表格、删除线、`==高亮==` 以轻量规则实现
- 代码高亮：`highlight.js` 按需（或 `shiki` 懒加载），代码块右上角复制按钮。
- 重资源懒加载：文档中出现 `$$`/```` ```mermaid ```` 时才动态 `import()` KaTeX / Mermaid；加载完成前显示占位。
- 阅读视图排版：`max-width: 740px` 居中、段落行高 1.75、标题层级尺度、表格样式、引用块、hr、图片占位（`assets/` 下引用显示链接占位）。
- sanitize：渲染结果统一走白名单（标签、属性、`href` 协议），由 `preview.js` 统一出口。
- 任务复选框可点击 → 回写源码对应行、触发 dirty 保存。

---

## 9. 全库搜索面板（P1）

### 9.1 查询能力

- 文本/大小写/全词/正则开关；支持 `#tag` 与 `path:` 过滤前缀（P2 可选）。
- 数据源：优先走**索引 + 已读文件缓存**，未索引文件用 `fs.scanFiles` 元数据延迟 `fs.readFile`；不使用宿主 `fs.search`（上限 100、无分页）。
- 结果结构：`{ path, line, column, before, match, after }`，按「文件名命中 / 正文命中」分组，正文命中按文件聚合，显示上下文 1 行。

### 9.2 交互

- 结果列表键盘导航（↑↓/Enter 跳转并定位到行内列选区）。
- 命中高亮；搜索历史（KV）。
- 替换：支持单条替换与「全部替换」；「全部替换」先展示受影响文件与 diff 摘要，确认后对每个文件以乐观并发方式写入（hash 校验失败的文件跳过并报告）。

---

## 10. 多标签页与导航历史（P1）

- 模型：`tabs: [{ path, dirty, viewMode, cursor, scroll, savedHash }]`，`activeTabId`。
- 每 tab 独立保留编辑状态（CM6 `EditorState` 实例按 path 缓存，切回不丢撤销栈——内存内，不持久化）。
- 历史栈：`back[]` / `forward[]` 记录 `{ path, cursor }`，跳转 wikilink / 搜索结果 / 快速切换时压栈。
- 会话恢复：`notes.workspace` 存 tabs 列表、活动 tab、导航栈（含 cursor，不超过 50 条）、侧栏宽度与开关。
- 新建/关闭 tab 规则；删除文件时同步关闭对应 tab；重命名时同步更新 tab 与历史中的路径。

---

## 11. KV 状态清单

| key | 内容 |
|---|---|
| `notes.workspace.v2` | 已实现：`activeVaultId`、`vaults[]`、`ui.collapsed[vaultId]`、`sessions[vaultId] = { activePath, mode }`；P1 在此扩展 tabs / 导航历史 |
| `notes.index.<vaultId>.v1` | 已实现：每个 Vault 一份索引快照（见 §6） |
| `notes.trash.v1` | 已实现：回收站台账 `{ id, trashPath, originalPath, name, kind, deletedAt }` |
| `notes.ui.v1` | P1：主题覆盖、字号、行宽、行号开关 |
| `notes.recent.v1` | P2：最近打开（上限 20） |
| `notes.searchHistory.v1` | P1：搜索历史（上限 30） |
| `notes.conflicts.v1` | P2：冲突日志（上限 50） |

## 11.5 多 Vault 与存储位置（P0 已实现）

宿主 fs scope 固定为 `plugin_data/notes/`（无法从插件侧指向任意磁盘目录），因此：

- **Vault = scope 内的一个目录**。默认 Vault（id `default`）映射到 scope 根目录 `""`，历史笔记原地保留、不迁移。
- 新建 Vault 会在 scope 下建同名目录（`<dir>/Welcome.md` 种子笔记），登记到 `notes.workspace.v2.vaults`。
- **Vault 隔离**：非根 Vault 只看自己目录子树；根 Vault 的文件树与索引会**排除其他 Vault 的目录**（`otherVaultDirs` / `isInOtherVault`）。
- 重命名 Vault：同步重命名目录，并重映射 `sessions[*].activePath` 与当前文档路径；删除 Vault：整个目录移入 `.trash/`，回收站恢复时重新登记回 registry。
- 切换 Vault：先 flush 当前文档 → 保存 workspace → detach 当前文档 → 加载目标 Vault 索引/树 → 恢复该 Vault 的 `sessions`（上次打开的笔记与视图模式）。
- **存储位置可见**：顶栏 Vault 按钮与侧栏底部显示当前 Vault 名与 `plugin_data/notes/<dir>/`；「Vault 与回收站」弹窗展示完整路径、复制路径按钮，并说明桌面端默认 `~/.nex-desktop`、服务端默认 `~/.nex-server`（`-data-dir` 可覆盖）。
- 宿主新增需求（backlog）：暴露真实数据目录绝对路径 / 允许自定义 Vault 根目录（见 §13）。

---

## 12. 分阶段路线

### P0 —— 不丢数据（与内核无关，先做）✅ 已实现
- [x] 保存队列 + 切页/tab flush + `visibilitychange`/`beforeunload` flush
- [x] 基于 `hash` 的乐观并发 + 冲突决议条（保留本地 / 载入远端 / 另存副本；外部删除也能识别）
- [x] 删除确认 + `.trash/` 回收站与恢复（台账存 KV；隐藏目录不进树、不参与同步）
- [x] 重命名/移动（`fs.renamePath`）+ 全库 wikilink 自动改写（改前预览受影响文件与处数）
- [x] DOM API 构建节点 + `escapeHTML` 转义引号（修属性注入）
- [x] `kv` 持久化 workspace / 折叠状态 / 上次打开 / 视图模式（需 manifest 声明 `kv` 权限）
- [x] 文件夹折叠 + 树右键菜单（新建/重命名/删除/复制路径）
- [x] 多 Vault 选择器与存储位置展示（见 §11.5）
- [x] 本地 mock host 测试 harness（`tests/harness/`）+ 浏览器 E2E 验证

### P1 —— 第一版可用编辑器（本次确认的必做范围）✅ 已实现
- [x] **完整 Markdown 语法 + 阅读视图排版**（§8）：markdown-it（html:false + URL 白名单）+ task lists + wikilink/tag 自定义 inline 规则 + highlight.js（按需语言）+ 表格/引用/删除线/代码高亮，任务复选框可点击回写源码
- [x] **全库搜索面板（高亮 / 替换）**（§9）：大小写/全词/正则开关、按文件分组 + 命中高亮、点击跳转到行、全部替换（执行前后 hash 校验、结果写回索引）
- [x] **多标签页 + 前进后退**（§10）：标签页栏（dirty 圆点 / 关闭 / 新建）、每标签页 EditorState 缓存保留撤销栈、后退/前进栈、会话跨刷新恢复（含每标签页光标位置）
- [x] CM6 编辑器替换 textarea（§7）：Markdown 语法高亮 + HighlightStyle、wikilink/tag 装饰、`[[` 笔记名 / `#` 标签自动补全、列表续行（markdownKeymap）、Tab 缩进、括号配对、URL 粘贴转 Markdown、Mod+B/I/K/Enter 格式快捷键、行内查找（⌘F，CM6 search）
- [x] esbuild 构建链路：`package.json` + `scripts/build.mjs` → `ui/vendor/notes-lib.js`（产物入库；`scripts/pack.sh` 排除 `node_modules/src/scripts/package-lock.json`；CI 增加 `npm ci && npm run build && git diff --exit-code -- ui/vendor` 校验）
- [x] 增量索引（§6）——已在 P0 落地（`notes.index.<vaultId>.v1`，哈希增量）
- [x] `Cmd+P` 快速切换 + `Cmd+Shift+P` 命令面板（`⌘P` 支持「新建笔记」、命令面板含 12+ 命令）
- [x] 外部变更检测（focus / 30s 轮询 / 同步后）——已在 P0 落地

**P1 实现备注**

- 编辑器封装：`ui/js/editor.js`（CM6 装配、主题 Compartment、装饰插件、补全源、格式化命令、状态存取）；阅读视图：`ui/js/preview.js`；标签页：`ui/js/tabs.js`；搜索面板：`ui/js/search-panel.js`；快速切换/命令面板：`ui/js/palette.js`。
- 快捷键：`⌘S` 保存、`⌘P` 快速切换、`⌘⇧P` 命令面板、`⌘⇧F` 全库搜索、`⌘F` 文内查找、`⌘N` 新建笔记、`⌘W` 关闭标签页、`⌘E` 切换编辑/阅读、`⌘\` 侧栏、`⌘[` / `⌘]` 后退/前进、`⌘B/I/K/⏎` 加粗/斜体/链接/行内代码。
- 依赖：`@codemirror/{state,view,commands,language,lang-markdown,search,autocomplete}`、`@lezer/highlight`、`markdown-it`、`markdown-it-task-lists`、`highlight.js`（精简语言集）、`esbuild`。vendor bundle ≈ 830KB（gzip ≈ 290KB）。
- 尚未包含（按设计属于 P2）：outline/标签面板、frontmatter 属性编辑、Live Preview 行内揭示源码、KaTeX/Mermaid、图谱、导出。

### P2 —— Obsidian 感

**已完成（P2-1 / P2-2）**
- [x] 右侧检查器面板（`▤` 按钮 / 命令面板切换，开关与选中 tab 持久化）：
  - 大纲：当前笔记标题树，按层级缩进，点击跳转到编辑区对应行
  - 链接：出链（解析状态）/ 入链 / 未链接提及（扫描正文提到标题但未建链的笔记）
  - 标签：按使用量排序的标签列表，展开显示带该标签的笔记
  - 属性：frontmatter 编辑（title / aliases / tags 可写回 YAML，其他字段只读展示）
- [x] alias 链接解析（`[[alias]]` → 目标笔记）与 `[[note#heading]]` 标题跳转
- [x] `> [!note]` 等 callout（tip/success/warning/danger/example…）与 `==高亮==`
- [x] 导出：命令面板「复制当前笔记 Markdown / HTML」
- [x] Live Preview-lite：非光标行隐藏 `** __ ~~ == \`` 标记并保留对应样式（加粗/斜体/标题由 HighlightStyle 生效），`==高亮==` / `~~删除线~~` 行内渲染，任务复选框为可点击 widget 直接回写源码，光标所在行自动揭示源码
- [x] 收藏 / 最近：树右键「收藏」、命令面板「收藏/取消收藏当前笔记」、快速切换空查询按 收藏 → 最近 → 其余排序，命中时收藏/最近加权（`notes.recent.v1` / `notes.favorites.v1`）
- [x] 图谱视图：命令面板「打开图谱视图」，力导向布局 Canvas 渲染（节点大小=度数，点击节点打开对应笔记）
- [x] 树拖拽移动：文件/文件夹拖到目标文件夹（或拖到空白处移到根目录），复用 wikilink 改写流程与标签页/历史/会话路径重映射

**可选待办（P2 剩余）**
- [ ] 表格编辑辅助、KaTeX、Mermaid（需要额外 vendor 体积，Mermaid 体积较大）
- [ ] 树多选批量操作（批量移动/删除）
- [ ] 导出下载文件（待宿主 `allow-downloads`）
- [ ] sync 自动 reindex 定时器（当前：focus / 30s 轮询 / 手动同步后触发）

---

## 13. 宿主需求 backlog（不阻塞 P0/P1）

| # | 需求 | 优先级 | 用途 |
|---|---|---|---|
| 1 | `fs.readFileBase64` 或 `/api/v1/app-plugins/{id}/scope/{path}` 资产路由 | P2 | 笔记内图片/附件预览 |
| 2 | 文件变更事件订阅（`host.events` / `fs.watch`） | P2 | 外部同步后免轮询刷新 |
| 3 | iframe 加 `allow-downloads` | P2 | 导出 PDF/HTML |
| 4 | `fs.search` 支持 regex / 大小写 / 分页 | P3 | 目前上限 100 条且无翻页 |
| 5 | 二进制写入（附件上传） | P3 | 粘贴图片入库 |
| 6 | `workbench_tab` 窄屏适配约定 | P3 | 小窗口降级布局 |
| 7 | 向插件暴露数据目录绝对路径（或允许自定义 Vault 根目录） | P2 | Vault 弹窗显示可点击/可复制的真实路径，支持把 Vault 放到任意磁盘目录 |

---

## 14. 验证与测试

- 单元测试（node）：parser 的 wikilink/tag/frontmatter 解析、索引增量 diff、save 队列合并与冲突状态机、搜索匹配与替换映射。
- 构建校验：CI 重新 build 校验 `ui/vendor` 无 diff。
- 浏览器 E2E（用宿主 web 端 / `browser` 工具，改 UI 后必做）：
  1. 编辑 → 600ms 后自动保存；快速切笔记不丢字。
  2. 外部改文件触发冲突条 → 三选项行为正确。
  3. 删除进回收站可恢复。
  4. 重命名笔记后所有引用它的 wikilink 已改写。
  5. 搜索命中高亮 + 全部替换后文件内容正确、未命中文件的 hash 不变。
  6. 多标签页切换保留撤销栈；刷新后恢复会话。
  7. 窄屏（`rail` 槽位）与宽屏（`workbench_tab` 槽位）布局不崩。

---

## 15. 风险

1. **包体积**：CM6 + markdown-it + 高亮约 300–500KB（min）。缓解：阅读视图与 KaTeX/Mermaid 懒加载；预计最终 250KB 级别，从当前 7KB 增长到约 40 倍需接受。
2. **不透明源限制**：剪贴板 API 可能受限 → 复制走隐藏 textarea + `execCommand` fallback；导出下载本版不做。
3. **双渲染路径不一致**（仅 P2 引入 Live Preview 后）：通过共享 parser 规则规避。
4. **与 webdav-sync 并发**：以 `hash` 为唯一判据，索引缓存按 hash 指纹失效。
5. **P0/P1 顺序耦合**：先上 CM6 再修丢数据会重复改保存链路，因此严格 P0 → P1。
