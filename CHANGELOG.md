# Changelog

All notable changes to the "我爱撒谎" extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-18

### Breaking Changes
- **架构净室重构**：采用六边形分层架构（`core/`、`parsers/`、`providers/`、`storage/`、`vscode/`），移除所有运行时第三方依赖（移除 `openai` SDK，改为基于 Node 原生 `fetch` 的 6 协议驱动）。
- **命令与快捷键精简重构**：12 个零散命令收敛为 8 个核心命令，编辑器右键菜单收敛为单个二级子菜单 `我爱撒谎`；快捷键全面迁移为无冲突和弦键 `Ctrl+Alt+L` / `Cmd+Alt+L` 系列（释放被抢占的 `Ctrl+Shift+H/T/R`）。
- **配置与存储升级**：移除明文 `ilovelie.openaiApiKey` 设置项，所有密钥统一迁入系统 `vscode.SecretStorage`（首次启动检测旧版明文 Key 并提示一键安全迁移）；真假记录从 `globalState` 整文件快照迁移为工作区隔离的 `storageUri` 锚点账本（不继承 v1 历史快照）。
- **非破坏性视觉隐藏**：`ilovelie.visibility.toggle` 改为基于 `FoldingRangeProvider` + 透明装饰的无损隐藏，不再直接删除源码注释或覆盖文档。
- **引擎基线调整**：`engines.vscode` 调整为 `^1.93.0`（支持最新 VS Code 以及 Cursor / Windsurf / VSCodium），Node.js 要求 `>= 20.0.0`。

### Added
- **全模型统一接入（6 协议驱动 × 15 厂商预设）**：
  - VS Code 原生 `vscode.lm`（免 Key 复用 Copilot / 内置模型，自动运行时探测降级）
  - OpenAI Responses API (`/v1/responses`，支持 GPT-5 / o3 / o4-mini 推理模型，自定义代理 404 自动回退 Chat Completions)
  - Anthropic Claude 原生 Messages API（Forced Tool Use 强结构化输出）
  - Google Gemini 原生 REST API（`x-goog-api-key` 请求头鉴权 + `responseSchema`）
  - Ollama 本地原生 API（`/api/tags` 自动模型发现 + `/api/chat` 离线运行）
  - OpenAI Chat 兼容生态（DeepSeek、通义千问、智谱 GLM、Moonshot/Kimi、xAI Grok、OpenRouter、Groq、Azure OpenAI、LM Studio 及任意自定义端点）
- **状态机多语言注释词法引擎（FSM Lexer）**：覆盖 JS/TS/JSX/TSX、Java/C/C++/C#、Go、Rust/Swift、PHP、Python、Ruby、Shell、YAML、HTML/XML/Vue/Svelte、CSS/SCSS/Less、SQL/Lua；内置编译器/Linter 指令保护器（`DirectiveGuard`）。
- **假话装饰高亮与 Hover 偷看真话**：悬停假话注释预览原始真话并支持单条一键还原。
- **工程与测试基建**：Vitest 纯单元测试与 6 协议契约测试、ESLint 分层架构边界门禁、120 KB 产物体积预算检查、压缩 `icon.png` 至 20 KB 并补齐 manifest 声明、修复 GitHub Actions 分支与 `.vsix` 发布流水线。

### Fixed
- 修复独立行注释替换导致前导缩进翻倍的 P0 缺陷。
- 修复 `CommentHider` 恢复注释时整文件覆盖导致用户编辑丢失的 P0 缺陷。
- 修复 Webview 缺失 CSP、明文插值 XSS 及测试连接永不回显的缺陷。
- 修复正则扫描误伤 JS 正则字面量、模板字符串、URL、Shebang、Windows CRLF 及 Vue SFC 排序错乱。
- 修复 AI 异步请求无取消令牌、无 `document.version` 乐观锁以及 401 鉴权错误触发单条请求风暴的缺陷。
- 修复 `liesDictionary` 重复键覆盖与 `package.json` 幽灵命令/隐身命令不一致问题。
- 修复 `Cmd+Z`（撤销）/ `Cmd+Shift+Z`（重做）及窗口重载后的账本状态自愈同步，确保装饰器、Hover 预览与状态栏始终与编辑器真实文本一致。
- 升级 `@vscode/test-electron@^4.0.0` 与 `@vscode/test-cli@^0.0.16`，适配新版 macOS VS Code（1.147+ / 1.151+ `Contents/MacOS/Code` 可执行文件名变更）。

## [1.1.0] - 2026-01-02

### Security
- 🔒 Fixed 5 dependency security vulnerabilities (1 critical, 1 high, 1 moderate, 2 low)
- 🔒 Updated form-data, glob, js-yaml, @eslint/plugin-kit, and brace-expansion packages

### Features
- 🤖 AI-powered comment replacement using OpenAI GPT models
- 📚 Dictionary-based comment replacement with intelligent matching
- 🔄 Truth/Lie toggle functionality to switch between original and replaced comments
- 📊 Current status display showing lie session state
- ⚙️ Visual AI configuration center with test connection feature
- 🎯 Selective replacement - choose which comments to replace
- 📝 Comprehensive history management with session tracking
- 🔍 Advanced comment detection supporting multiple languages and formats

### Commands
- `我爱撒谎: 手动替换注释` - Manual comment replacement
- `我爱撒谎: AI替换选中注释` (Ctrl+Shift+A) - AI replace selected comment
- `我爱撒谎: 批量-AI替换注释` - Batch AI replacement
- `我爱撒谎: 多选-AI替换` - Selective AI replacement
- `我爱撒谎: 批量-字典替换注释` - Batch dictionary replacement
- `我爱撒谎: 多选-字典替换` - Selective dictionary replacement
- `我爱撒谎: 切换注释显示/隐藏` (Ctrl+Shift+H) - Toggle comment visibility
- `我爱撒谎: 🔄 切换真话/假话` (Ctrl+Shift+T) - Toggle truth/lie state
- `我爱撒谎: 📊 显示当前状态` - Show current status
- `我爱撒谎: 🤖 打开AI配置中心` - Open AI configuration center

### Supported Languages
- JavaScript/TypeScript
- Python
- Java
- C/C++/C#
- Ruby
- Shell
- HTML/XML
- CSS/SCSS/LESS

### Technical Details
- Built with TypeScript in strict mode
- Optimized with esbuild (bundle size: 586KB)
- OpenAI integration with support for GPT-4o-mini, GPT-4o, GPT-4-turbo, GPT-3.5-turbo
- Persistent history storage using VS Code global state
- Batch processing optimization for AI calls

### Requirements
- VS Code version ^1.100.0
- Node.js 18.x or higher
- OpenAI API Key (for AI features)

## [1.0.0] - Initial Release

### Features
- Basic comment replacement functionality
- Manual comment replacement
- Comment hiding functionality

---

## Release Notes

### v1.1.0 Highlights

**🔒 Security First**: This release includes critical security updates to all dependencies. Please update immediately if you're using v1.0.0.

**🤖 AI-Powered**: Integrated OpenAI GPT models to generate creative and professional-sounding fake comments. Configure your API key in the new configuration center.

**📊 Session Management**: Track your lie sessions and toggle between truth and lies seamlessly. Your history is preserved across VS Code sessions.

**🎯 Flexible Replacement**: Choose between:
- Manual replacement with custom text
- Dictionary-based replacement with 100+ predefined mappings
- AI-powered replacement for creative results
- Batch or selective processing

**Performance**: Optimized batch AI processing with fallback to individual processing when needed.
