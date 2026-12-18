# 我爱撒谎 (`ilovelie`) v2.0

<p align="center">
  <img src="icon.png" alt="Logo" width="80" height="80">
</p>

一款面向代码注释的**可逆语义伪装引擎（Reversible Comment Deception Engine）** VS Code 插件 —— 支持全主流云端与本地大模型、状态机多语言解析与无损真假切换。

---

## 核心特性（v2.0 全新重构）

- **全模型统一接入（0 运行时依赖）**
  - **VS Code 内置模型 (`vscode.lm`)**：免 API Key，直接复用 GitHub Copilot 或其他 Language Model 扩展；在 Cursor / Windsurf / VSCodium 等未提供该 API 的 IDE 中自动优雅降级。
  - **OpenAI 官方**：原生支持最新 Responses API (`/v1/responses`)，自动适配 GPT-5 / GPT-4.1 / o3 / o4-mini 推理模型参数；第三方中转代理遇 404 自动回退 Chat Completions。
  - **Anthropic Claude**：原生 Messages API + Forced Tool Use 强结构化输出。
  - **Google Gemini**：原生 REST API + `x-goog-api-key` 请求头鉴权（密钥绝不进 URL）+ `responseSchema`。
  - **国产与聚合生态**：内置 DeepSeek（含 `deepseek-reasoner`）、通义千问 DashScope、智谱 GLM、Moonshot / Kimi、xAI Grok、OpenRouter（300+ 模型）、Groq、Azure OpenAI 预设，以及任意自定义兼容代理。
  - **本地离线模型**：原生支持 **Ollama**（自动 `/api/tags` 发现本机模型）与 **LM Studio**，免 Key、零费用、代码不出本机。
- **状态机多语言注释解析（FSM Lexer）**
  - 支持 JS/TS/JSX/TSX、Java/C/C++/C#、Go、Rust/Swift（含嵌套块注释）、PHP、Python、Ruby、Shell/Bash、YAML/TOML/Dockerfile、HTML/XML/Vue SFC/Svelte、CSS/SCSS/Less、SQL/Lua 等 15+ 语言。
  - 彻底免疫字符串内 URL、JS 正则字面量、嵌套模板字符串 `${...}`、Windows CRLF 与缩进翻倍。
  - 默认保护编译器与工具指令注释（`@ts-ignore`、`eslint-disable`、`# noqa`、`//go:generate`、`SPDX-License` 等）。
- **锚点式无损“真/假切换”与 Hover 偷看真话**
  - 账本按工作区隔离存于 `storageUri`，追踪每条注释的原始真话与上下文指纹；代码持续编辑或多次叠加撒谎后仍能可靠切回原始真话。
  - 假话注释带轻量下划线标记，鼠标悬停可直接预览原始真话并一键还原单条。
- **非破坏性注释隐藏**
  - 采用折叠（`FoldingRangeProvider`）+ 幽灵透明装饰实现视觉隐藏，**零源码修改、零 `git diff` 污染**。
- **安全与现代体验**
  - 所有 API Key 仅加密存于操作系统 `vscode.SecretStorage`；配置中心 Webview 强制 CSP `nonce` 且绝不回显明文密钥。
  - 无冲突和弦快捷键（`Ctrl+Alt+L` / `Cmd+Alt+L` 前缀）与单一二级右键子菜单。

---

## 命令与快捷键

| 功能 | 命令 ID | Windows/Linux | macOS |
|---|---|---|---|
| 替换选中/光标注释 | `ilovelie.lie.selection` | `Ctrl+Alt+L A` | `Cmd+Alt+L A` |
| 批量/多选替换注释 | `ilovelie.lie.document` | `Ctrl+Alt+L D` | `Cmd+Alt+L D` |
| 切换真话/假话 | `ilovelie.truth.toggle` | `Ctrl+Alt+L T` | `Cmd+Alt+L T` |
| 还原单条注释真话 | `ilovelie.truth.restoreSingle` | Hover / 右键子菜单 | Hover / 右键子菜单 |
| 切换注释视觉隐藏 | `ilovelie.visibility.toggle` | `Ctrl+Alt+L H` | `Cmd+Alt+L H` |
| 打开全模型配置中心 | `ilovelie.config.open` | 命令面板 / 右键子菜单 | 命令面板 / 右键子菜单 |
| 切换 AI 模型配置 | `ilovelie.ai.switchProfile` | 点击右下角状态栏 | 点击右下角状态栏 |
| 管理假话账本与状态 | `ilovelie.ledger.manage` | 命令面板 / 右键子菜单 | 命令面板 / 右键子菜单 |

---

## 开发与验证

### 环境要求
- Node.js `>= 20.0.0`
- VS Code `^1.93.0`（或兼容衍生 IDE）

### 常用命令
```bash
npm install
npm run check-types      # 严格 TypeScript 类型检查
npm run lint             # ESLint (--max-warnings=0 + 分层架构边界门禁)
npm run test:unit        # 纯 Node 单元测试 (Vitest)
npm run test:coverage    # 单元测试 + 覆盖率阈值门禁
npm run package          # 生产构建 (esbuild + 160KB 体积预算门禁)
npm run vsix             # 打包生成 .vsix 安装包
npm run test:integration # VS Code Extension Host 集成测试
```

按环境变量运行真实云端/本地模型冒烟测试：
```bash
OPENAI_API_KEY=... DEEPSEEK_API_KEY=... OLLAMA_URL=http://127.0.0.1:11434 npm run smoke:live
```

详细架构说明请参阅 [ARCHITECTURE.md](ARCHITECTURE.md)。
