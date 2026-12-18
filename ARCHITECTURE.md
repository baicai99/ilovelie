# `ilovelie` v2.0 架构设计文档

## 1. 分层架构（六边形净室架构）

v2.0 采用严格的**六边形分层架构（Hexagonal Architecture）**，并通过 `eslint.config.mjs` 的 `no-restricted-imports` 规则在编译/检查阶段**强制禁止 `core/`、`parsers/`、`providers/`、`storage/` 引入 `vscode` 模块**。这使 95%+ 的核心逻辑可在纯 Node.js（Vitest）下毫秒级完成单元测试与协议契约测试。

```text
src/
├── core/                      # 【零 vscode 依赖】领域模型、端口契约、核心引擎与用例
│   ├── domain/types.ts        # CommentNode, LieEntry, DocumentLedger, EditPlan, TextSpan
│   ├── ports/interfaces.ts    # ICommentParser, ILedgerStore, ISecretStore, ITextDocumentPort
│   ├── engine/                # hash, directiveGuard, commentFormatter, spanTracker, anchorRelocator, editPlanner
│   ├── ai/                    # types, errors (分级+脱敏), promptBuilder, outputParser, rateLimiter (FIFO+AIMD), batchLiePipeline
│   └── usecases/              # LieOrchestrator（版本乐观锁 + 原子提交）
├── parsers/                   # 【零 vscode 依赖】多语言状态机词法引擎
│   ├── registry.ts            # 按 languageId 路由
│   └── fsm/                   # cLikeLexer, hashLexer, sqlLuaLexer, markupLexer (Vue/Svelte/HTML)
├── providers/                 # 【零 vscode 依赖】全模型协议层与离线字典
│   ├── http/httpClient.ts     # 原生 fetch 封装（超时、AbortSignal、指数退避、Retry-After）
│   ├── registry/              # 15 大厂商预设、模型能力推导、协议注册表
│   ├── protocols/             # openaiResponses, openaiChat(+Azure), anthropic, gemini, ollama
│   └── dictionary/            # 去重离线词典 + 自定义词条高优匹配
├── storage/                   # 【零 vscode 依赖】Ledger v2 序列化与纯内存测试实现
└── vscode/                    # 【唯一允许 import vscode 的薄宿主适配层】
    ├── extension.ts           # Composition Root（全资源托管于 context.subscriptions）
    ├── adapters/              # VscodeDocumentAdapter, WorkspaceFsLedgerStore, SecretStorageAdapter, VscodeLmAdapter
    ├── commands/              # 8 个声明与注册严格 1:1 对齐的命令
    ├── ui/                    # StatusBar, LieDecoration+TruthHover, VisualCommentHider (Folding+Ghost)
    └── webview/               # 严格 CSP nonce、零内联事件、密钥只写不回显配置中心
```

## 2. 关键技术决策

1. **零运行时依赖（0 runtime dependencies）**：移除旧版 `openai` SDK，基于 Node 20+ 原生 `fetch` 与 6 套协议驱动实现全模型覆盖，生产产物 `dist/extension.js` 严格控制在 160 KB 以内（实测 ~141 KB，较 v1.1.0 的 586 KB 缩小 76%）。
2. **三段式锚点重定位与版本乐观锁**：摒弃 `globalState` 整文件快照；通过 `onDidChangeTextDocument` 实时漂移 `lastSpan`，切换时按“直接哈希 → 合法注释集合内重定位 → 上下文指纹消歧”三级定位，写回前校验 `document.version` 并通过单个 `WorkspaceEdit` 原子提交。
3. **安全基线**：全部 API Key 仅存于 `context.secrets`（`vscode.SecretStorage`）；提供 v1 明文 `ilovelie.openaiApiKey` 一键迁移与擦除机制；受限工作区默认阻止远程 AI 请求。
4. **兼容性基线**：`engines.vscode` 设为 `^1.93.0`，兼容最新 VS Code 以及 Cursor / Windsurf / VSCodium；`vscode.lm` 采用运行时探测并优雅降级。
