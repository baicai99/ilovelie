import { randomBytes } from 'node:crypto';
import type { LieStyle, OutputLanguage } from '../../core/ai/types.js';
import type { ProviderPreset } from '../../providers/registry/providerPresets.js';

export interface ConfigCenterInitialState {
  readonly activeProfileId: string;
  readonly profiles: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly presetId: string;
    readonly protocol: string;
    readonly baseUrl: string;
    readonly modelId: string;
    readonly authType: string;
    readonly azureApiVersion?: string;
    readonly structuredMode?: string;
    readonly hasApiKey: boolean;
    readonly apiKeyMask: string;
  }>;
  readonly presets: readonly ProviderPreset[];
  readonly settings: {
    readonly style: LieStyle;
    readonly outputLanguage: OutputLanguage;
    readonly batchChunkSize: number;
    readonly maxConcurrency: number;
    readonly preserveDirectives: boolean;
    readonly customSystemPrompt: string;
  };
}

export function generateWebviewNonce(): string {
  return randomBytes(16).toString('base64');
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Pure HTML builder for the multi-model Config Center Webview.
 * Security invariants:
 * - Strict CSP with cryptographic nonce (no unsafe-inline scripts, no remote resources)
 * - ZERO inline event handlers (no onclick/onchange attributes)
 * - NEVER embeds raw API keys in HTML or JS state (only hasApiKey + masked hint)
 */
export function buildConfigCenterHtml(
  nonce: string,
  cspSource: string,
  initialState: ConfigCenterInitialState
): string {
  const serializedState = safeJsonForScript(initialState);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>我爱撒谎 · 全模型配置中心</title>
  <style nonce="${nonce}">
    :root {
      --bg: var(--vscode-editor-background);
      --fg: var(--vscode-editor-foreground);
      --border: var(--vscode-panel-border);
      --input-bg: var(--vscode-input-background);
      --input-fg: var(--vscode-input-foreground);
      --input-border: var(--vscode-input-border);
      --btn-bg: var(--vscode-button-background);
      --btn-fg: var(--vscode-button-foreground);
      --btn-hover: var(--vscode-button-hoverBackground);
      --btn-sec-bg: var(--vscode-button-secondaryBackground);
      --btn-sec-fg: var(--vscode-button-secondaryForeground);
      --muted: var(--vscode-descriptionForeground);
      --ok: #2da44e;
      --err: #e5534b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: var(--vscode-font-family);
      color: var(--fg);
      background: var(--bg);
      line-height: 1.5;
    }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .subtitle { color: var(--muted); font-size: 13px; margin: 0 0 20px; }
    .layout { display: grid; grid-template-columns: 260px 1fr; gap: 20px; align-items: start; }
    @media (max-width: 780px) { .layout { grid-template-columns: 1fr; } }
    .card {
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 16px;
      margin-bottom: 16px;
    }
    .card h2 { font-size: 14px; margin: 0 0 12px; text-transform: uppercase; letter-spacing: 0.4px; }
    .profile-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
    .profile-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
      background: transparent;
      color: var(--fg);
      text-align: left;
      width: 100%;
    }
    .profile-item.selected { border-color: var(--btn-bg); background: rgba(100,150,255,0.12); }
    .badge { font-size: 11px; padding: 1px 6px; border-radius: 10px; background: var(--btn-bg); color: var(--btn-fg); }
    .field { margin-bottom: 12px; }
    .field label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 4px; }
    .field .hint { font-size: 11px; color: var(--muted); margin-top: 3px; }
    input, select, textarea {
      width: 100%;
      padding: 7px 9px;
      background: var(--input-bg);
      color: var(--input-fg);
      border: 1px solid var(--input-border, var(--border));
      border-radius: 4px;
      font-family: inherit;
      font-size: 13px;
    }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    button {
      padding: 7px 14px;
      border-radius: 4px;
      border: none;
      cursor: pointer;
      font-size: 13px;
      background: var(--btn-bg);
      color: var(--btn-fg);
    }
    button:hover { background: var(--btn-hover); }
    button.secondary { background: var(--btn-sec-bg); color: var(--btn-sec-fg); }
    button.danger { background: var(--err); color: #fff; }
    .status {
      margin-top: 12px;
      padding: 9px 12px;
      border-radius: 4px;
      font-size: 12px;
      display: none;
      white-space: pre-wrap;
    }
    .status.ok { display: block; border: 1px solid var(--ok); color: var(--ok); }
    .status.err { display: block; border: 1px solid var(--err); color: var(--err); }
    .status.info { display: block; border: 1px solid var(--border); color: var(--muted); }
    .inline-flex { display: flex; gap: 8px; }
    .inline-flex > input { flex: 1; }
    .checkbox-row { display: flex; align-items: center; gap: 8px; }
    .checkbox-row input { width: auto; }
  </style>
</head>
<body>
  <h1>🎭 我爱撒谎 v2.0 · 全模型配置中心</h1>
  <p class="subtitle">支持 VS Code 内置模型、OpenAI、Claude、Gemini、DeepSeek、通义千问、GLM、Kimi、Grok、OpenRouter、Azure、Ollama、LM Studio 及任意自定义代理。所有 API Key 仅加密存于系统 SecretStorage。</p>

  <div class="layout">
    <div>
      <div class="card">
        <h2>模型配置档 (Profiles)</h2>
        <div id="profileList" class="profile-list"></div>
        <div class="field">
          <label for="newPresetSelect">从厂商预设新建</label>
          <select id="newPresetSelect"></select>
        </div>
        <button id="addProfileBtn" type="button">+ 新建模型配置</button>
      </div>
    </div>

    <div>
      <div class="card">
        <h2 id="editorTitle">编辑配置</h2>
        <div class="row">
          <div class="field">
            <label for="profileName">配置名称</label>
            <input id="profileName" type="text" placeholder="例如：DeepSeek 主力" />
          </div>
          <div class="field">
            <label for="presetId">厂商预设</label>
            <select id="presetId"></select>
          </div>
        </div>

        <div class="row">
          <div class="field">
            <label for="protocol">底层通信协议</label>
            <select id="protocol">
              <option value="vscode-lm">VS Code 内置模型 (vscode.lm)</option>
              <option value="openai-responses">OpenAI Responses API (/v1/responses)</option>
              <option value="openai-chat">OpenAI Chat Completions (通用兼容)</option>
              <option value="anthropic">Anthropic Claude Messages API</option>
              <option value="gemini">Google Gemini REST API</option>
              <option value="ollama">Ollama 本地原生 API</option>
            </select>
          </div>
          <div class="field">
            <label for="authType">鉴权方式</label>
            <select id="authType">
              <option value="none">无需密钥 (vscode.lm / 本地模型)</option>
              <option value="bearer">Authorization: Bearer</option>
              <option value="x-api-key">x-api-key (Anthropic)</option>
              <option value="x-goog-api-key">x-goog-api-key (Gemini Header)</option>
              <option value="azure-api-key">api-key (Azure OpenAI)</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="baseUrl">API Base URL</label>
          <input id="baseUrl" type="text" placeholder="https://api.openai.com/v1" />
          <div id="baseUrlHint" class="hint">仅允许 https:// 或本地回环 http://127.0.0.1 / localhost</div>
        </div>

        <div class="field" id="apiKeyGroup">
          <label for="apiKey">API Key（写入系统 SecretStorage，绝不明文回显）</label>
          <input id="apiKey" type="password" autocomplete="off" placeholder="留空表示保持已存密钥不变" />
          <div id="apiKeyStatus" class="hint"></div>
        </div>

        <div class="row">
          <div class="field">
            <label for="modelId">模型 ID（支持下拉选择或任意手填）</label>
            <div class="inline-flex">
              <input id="modelId" type="text" list="modelSuggestions" placeholder="输入或拉取模型 ID" />
              <button id="fetchModelsBtn" type="button" class="secondary">拉取列表</button>
            </div>
            <datalist id="modelSuggestions"></datalist>
          </div>
          <div class="field">
            <label for="structuredMode">结构化输出策略</label>
            <select id="structuredMode">
              <option value="auto">自动适配 (推荐)</option>
              <option value="json-schema">强 JSON Schema / Tool Use</option>
              <option value="json-object">JSON Object 模式</option>
              <option value="prompt-json">纯 Prompt JSON 容错提取</option>
            </select>
          </div>
        </div>

        <div class="field" id="azureVersionGroup" style="display:none;">
          <label for="azureApiVersion">Azure API Version</label>
          <input id="azureApiVersion" type="text" placeholder="2024-10-21" />
        </div>

        <div class="actions">
          <button id="saveProfileBtn" type="button">保存配置</button>
          <button id="setActiveBtn" type="button" class="secondary">设为当前激活</button>
          <button id="testConnBtn" type="button" class="secondary">测试连接</button>
          <button id="deleteProfileBtn" type="button" class="danger">删除此配置</button>
        </div>
        <div id="statusBox" class="status"></div>
      </div>

      <div class="card">
        <h2>生成规则与引擎参数</h2>
        <div class="row">
          <div class="field">
            <label for="style">假话风格预设</label>
            <select id="style">
              <option value="plausible-tech">一本正经胡说八道（高可信技术术语）</option>
              <option value="cross-domain">跨界误导（无关领域专业术语）</option>
              <option value="academic">过度学术化（论文口吻）</option>
              <option value="humorous">黑色幽默 / 甩锅文学</option>
              <option value="custom">完全自定义 Prompt</option>
            </select>
          </div>
          <div class="field">
            <label for="outputLanguage">输出语言</label>
            <select id="outputLanguage">
              <option value="auto">自动跟随原注释语言</option>
              <option value="zh-CN">强制简体中文</option>
              <option value="en">Force English</option>
            </select>
          </div>
        </div>
        <div class="row">
          <div class="field">
            <label for="batchChunkSize">批量分片大小 (5–50)</label>
            <input id="batchChunkSize" type="number" min="5" max="50" />
          </div>
          <div class="field">
            <label for="maxConcurrency">最大并发数 (1–6)</label>
            <input id="maxConcurrency" type="number" min="1" max="6" />
          </div>
        </div>
        <div class="field">
          <label for="customSystemPrompt">自定义 System Prompt（可选）</label>
          <textarea id="customSystemPrompt" rows="2" placeholder="可选：追加你偏好的撒谎风格或领域约束"></textarea>
        </div>
        <div class="field checkbox-row">
          <input id="preserveDirectives" type="checkbox" />
          <label for="preserveDirectives" style="margin:0;">保护编译器与工具指令注释（自动跳过 @ts-ignore、eslint-disable、# noqa、SPDX License 等）</label>
        </div>
        <div class="actions">
          <button id="saveSettingsBtn" type="button">保存规则设置</button>
        </div>
      </div>
    </div>
  </div>

  <script nonce="${nonce}">
    (function() {
      const vscode = acquireVsCodeApi();
      let state = ${serializedState};
      let selectedId = state.activeProfileId || (state.profiles[0] && state.profiles[0].id) || '';

      const $ = (id) => document.getElementById(id);

      function showStatus(kind, msg) {
        const box = $('statusBox');
        box.className = 'status ' + kind;
        box.textContent = msg;
      }

      function populatePresetSelects() {
        const newSel = $('newPresetSelect');
        const editSel = $('presetId');
        newSel.innerHTML = '';
        editSel.innerHTML = '';
        for (const preset of state.presets) {
          const o1 = document.createElement('option');
          o1.value = preset.id;
          o1.textContent = preset.name;
          newSel.appendChild(o1);

          const o2 = document.createElement('option');
          o2.value = preset.id;
          o2.textContent = preset.name;
          editSel.appendChild(o2);
        }
      }

      function renderProfileList() {
        const container = $('profileList');
        container.innerHTML = '';
        for (const p of state.profiles) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'profile-item' + (p.id === selectedId ? ' selected' : '');
          const left = document.createElement('span');
          left.textContent = p.name + ' (' + p.modelId + ')';
          btn.appendChild(left);
          if (p.id === state.activeProfileId) {
            const badge = document.createElement('span');
            badge.className = 'badge';
            badge.textContent = '当前';
            btn.appendChild(badge);
          }
          btn.addEventListener('click', () => {
            selectedId = p.id;
            renderProfileList();
            renderEditor();
          });
          container.appendChild(btn);
        }
      }

      function updateModelSuggestions(models) {
        const dl = $('modelSuggestions');
        dl.innerHTML = '';
        for (const m of models) {
          const opt = document.createElement('option');
          opt.value = typeof m === 'string' ? m : m.id;
          if (typeof m !== 'string' && m.name) {
            opt.label = m.name;
          }
          dl.appendChild(opt);
        }
      }

      function renderEditor() {
        const p = state.profiles.find((x) => x.id === selectedId) || state.profiles[0];
        if (!p) return;
        selectedId = p.id;
        $('editorTitle').textContent = '编辑配置：' + p.name;
        $('profileName').value = p.name;
        $('presetId').value = p.presetId;
        $('protocol').value = p.protocol;
        $('authType').value = p.authType;
        $('baseUrl').value = p.baseUrl;
        $('modelId').value = p.modelId;
        $('structuredMode').value = p.structuredMode || 'auto';
        $('azureApiVersion').value = p.azureApiVersion || '2024-10-21';
        $('apiKey').value = '';
        $('apiKeyStatus').textContent = p.authType === 'none'
          ? '此协议无需 API Key'
          : (p.hasApiKey ? '已安全存储密钥：' + p.apiKeyMask + '（留空即保持不变）' : '尚未设置 API Key');
        $('azureVersionGroup').style.display = p.authType === 'azure-api-key' ? 'block' : 'none';

        const preset = state.presets.find((x) => x.id === p.presetId);
        updateModelSuggestions(preset ? preset.suggestedModels : []);
      }

      function renderSettings() {
        $('style').value = state.settings.style;
        $('outputLanguage').value = state.settings.outputLanguage;
        $('batchChunkSize').value = String(state.settings.batchChunkSize);
        $('maxConcurrency').value = String(state.settings.maxConcurrency);
        $('customSystemPrompt').value = state.settings.customSystemPrompt || '';
        $('preserveDirectives').checked = Boolean(state.settings.preserveDirectives);
      }

      function collectFormProfile() {
        const preset = state.presets.find((x) => x.id === $('presetId').value);
        return {
          id: selectedId,
          name: $('profileName').value.trim(),
          presetId: $('presetId').value,
          protocol: $('protocol').value,
          authType: $('authType').value,
          baseUrl: $('baseUrl').value.trim(),
          modelId: $('modelId').value.trim(),
          structuredMode: $('structuredMode').value,
          azureApiVersion: $('authType').value === 'azure-api-key' ? $('azureApiVersion').value.trim() : undefined,
          extraHeaders: preset && preset.defaultExtraHeaders ? preset.defaultExtraHeaders : undefined,
        };
      }

      $('presetId').addEventListener('change', () => {
        const preset = state.presets.find((x) => x.id === $('presetId').value);
        if (!preset) return;
        $('protocol').value = preset.protocol;
        $('authType').value = preset.authType;
        $('baseUrl').value = preset.defaultBaseUrl;
        $('modelId').value = preset.defaultModel;
        $('azureVersionGroup').style.display = preset.authType === 'azure-api-key' ? 'block' : 'none';
        updateModelSuggestions(preset.suggestedModels);
      });

      $('authType').addEventListener('change', () => {
        $('azureVersionGroup').style.display = $('authType').value === 'azure-api-key' ? 'block' : 'none';
      });

      $('addProfileBtn').addEventListener('click', () => {
        const preset = state.presets.find((x) => x.id === $('newPresetSelect').value) || state.presets[0];
        const newId = preset.id + '-' + Date.now().toString(36);
        const newProfile = {
          id: newId,
          name: preset.name,
          presetId: preset.id,
          protocol: preset.protocol,
          authType: preset.authType,
          baseUrl: preset.defaultBaseUrl,
          modelId: preset.defaultModel,
          structuredMode: 'auto',
          azureApiVersion: preset.defaultAzureApiVersion,
          extraHeaders: preset.defaultExtraHeaders,
          hasApiKey: false,
          apiKeyMask: '',
        };
        state.profiles.push(newProfile);
        selectedId = newId;
        renderProfileList();
        renderEditor();
        showStatus('info', '已创建草稿配置，请填写密钥/模型后点击「保存配置」。');
      });

      $('saveProfileBtn').addEventListener('click', () => {
        const profile = collectFormProfile();
        const apiKeyInput = $('apiKey').value;
        vscode.postMessage({
          type: 'saveProfile',
          profile,
          apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        });
      });

      $('setActiveBtn').addEventListener('click', () => {
        vscode.postMessage({ type: 'setActiveProfile', profileId: selectedId });
      });

      $('testConnBtn').addEventListener('click', () => {
        showStatus('info', '正在测试模型连通性...');
        const profile = collectFormProfile();
        const apiKeyInput = $('apiKey').value;
        vscode.postMessage({
          type: 'testConnection',
          profile,
          apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        });
      });

      $('fetchModelsBtn').addEventListener('click', () => {
        showStatus('info', '正在拉取模型列表...');
        const profile = collectFormProfile();
        const apiKeyInput = $('apiKey').value;
        vscode.postMessage({
          type: 'fetchModels',
          profile,
          apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        });
      });

      $('deleteProfileBtn').addEventListener('click', () => {
        vscode.postMessage({ type: 'deleteProfile', profileId: selectedId });
      });

      $('saveSettingsBtn').addEventListener('click', () => {
        vscode.postMessage({
          type: 'saveSettings',
          settings: {
            style: $('style').value,
            outputLanguage: $('outputLanguage').value,
            batchChunkSize: Number($('batchChunkSize').value) || 20,
            maxConcurrency: Number($('maxConcurrency').value) || 2,
            customSystemPrompt: $('customSystemPrompt').value,
            preserveDirectives: $('preserveDirectives').checked,
          },
        });
      });

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'stateUpdated') {
          state = msg.state;
          if (!state.profiles.some((p) => p.id === selectedId)) {
            selectedId = state.activeProfileId || (state.profiles[0] && state.profiles[0].id) || '';
          }
          renderProfileList();
          renderEditor();
          renderSettings();
          if (msg.notice) showStatus('ok', msg.notice);
        } else if (msg.type === 'testResult') {
          showStatus(msg.ok ? 'ok' : 'err', msg.message);
        } else if (msg.type === 'modelsFetched') {
          if (msg.ok) {
            updateModelSuggestions(msg.models);
            showStatus('ok', '成功拉取 ' + msg.models.length + ' 个可用模型，可在模型输入框下拉选择。');
          } else {
            showStatus('err', '拉取模型失败：' + msg.message);
          }
        } else if (msg.type === 'error') {
          showStatus('err', msg.message);
        }
      });

      populatePresetSelects();
      renderProfileList();
      renderEditor();
      renderSettings();
    })();
  </script>
</body>
</html>`;
}
