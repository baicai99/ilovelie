import * as vscode from 'vscode';
import { validateBaseUrl } from '../../core/ai/errors.js';
import type { AIProfile, LieStyle, OutputLanguage, ResolvedAIProfile } from '../../core/ai/types.js';
import type { ProtocolRegistry } from '../../providers/registry/protocolRegistry.js';
import { PROVIDER_PRESETS } from '../../providers/registry/providerPresets.js';
import type { ProfileManager } from '../adapters/secretStorageAdapter.js';
import {
  buildConfigCenterHtml,
  type ConfigCenterInitialState,
  generateWebviewNonce,
} from './configCenterHtml.js';

interface WebviewIncomingMessage {
  readonly type: string;
  readonly profile?: AIProfile;
  readonly profileId?: string;
  readonly apiKey?: string;
  readonly settings?: {
    readonly style: LieStyle;
    readonly outputLanguage: OutputLanguage;
    readonly batchChunkSize: number;
    readonly maxConcurrency: number;
    readonly customSystemPrompt: string;
    readonly preserveDirectives: boolean;
  };
}

/**
 * Singleton strict-CSP Config Center WebviewPanel with proper lifecycle cleanup.
 */
export class ConfigCenterPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private messageDisposable: vscode.Disposable | undefined;

  constructor(
    private readonly profileManager: ProfileManager,
    private readonly protocolRegistry: ProtocolRegistry,
    private readonly onConfigChanged: () => void
  ) {}

  async show(): Promise<void> {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      await this.pushState();
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      'ilovelie.configCenter',
      '我爱撒谎 · 全模型配置中心',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      }
    );

    const initialState = await this.buildState();
    const nonce = generateWebviewNonce();
    this.panel.webview.html = buildConfigCenterHtml(
      nonce,
      this.panel.webview.cspSource,
      initialState
    );

    this.messageDisposable = this.panel.webview.onDidReceiveMessage((msg: WebviewIncomingMessage) => {
      void this.handleMessage(msg);
    });

    this.panel.onDidDispose(() => {
      this.messageDisposable?.dispose();
      this.messageDisposable = undefined;
      this.panel = undefined;
    });
  }

  private async buildState(): Promise<ConfigCenterInitialState> {
    const cfg = vscode.workspace.getConfiguration('ilovelie');
    const profiles = await this.profileManager.listPublicProfiles();
    return {
      activeProfileId: this.profileManager.getActiveProfileId(),
      profiles,
      presets: PROVIDER_PRESETS,
      settings: {
        style: cfg.get<LieStyle>('ai.style', 'plausible-tech'),
        outputLanguage: cfg.get<OutputLanguage>('ai.outputLanguage', 'auto'),
        batchChunkSize: cfg.get<number>('ai.batchChunkSize', 20),
        maxConcurrency: cfg.get<number>('ai.maxConcurrency', 2),
        preserveDirectives: cfg.get<boolean>('parser.preserveDirectives', true),
        customSystemPrompt: cfg.get<string>('ai.customSystemPrompt', ''),
      },
    };
  }

  private async pushState(notice?: string): Promise<void> {
    if (!this.panel) {
      return;
    }
    const state = await this.buildState();
    await this.panel.webview.postMessage({ type: 'stateUpdated', state, notice });
  }

  private async resolveCandidate(
    profile: AIProfile,
    overrideApiKey?: string
  ): Promise<ResolvedAIProfile> {
    if (overrideApiKey !== undefined && overrideApiKey.trim()) {
      return { ...profile, apiKey: overrideApiKey.trim() };
    }
    const existing = await this.profileManager.resolveProfile(profile.id);
    return { ...profile, apiKey: existing.apiKey };
  }

  private async handleMessage(msg: WebviewIncomingMessage): Promise<void> {
    if (!this.panel) {
      return;
    }

    try {
      if (msg.type === 'saveProfile' && msg.profile) {
        if (msg.profile.protocol !== 'vscode-lm') {
          const urlCheck = validateBaseUrl(msg.profile.baseUrl);
          if (!urlCheck.valid) {
            await this.panel.webview.postMessage({
              type: 'error',
              message: urlCheck.reason ?? 'Base URL 无效',
            });
            return;
          }
          if (urlCheck.isRemoteHttp) {
            const confirm = await vscode.window.showWarningMessage(
              `Base URL "${msg.profile.baseUrl}" 使用了远程明文 HTTP，可能导致密钥或代码明文传输。确定保存？`,
              '仍然保存',
              '取消'
            );
            if (confirm !== '仍然保存') {
              return;
            }
          }
        }
        await this.profileManager.upsertProfile(msg.profile, msg.apiKey);
        this.onConfigChanged();
        await this.pushState('配置已安全保存（密钥已加密存入系统 SecretStorage）。');
        return;
      }

      if (msg.type === 'setActiveProfile' && msg.profileId) {
        await this.profileManager.setActiveProfileId(msg.profileId);
        this.onConfigChanged();
        await this.pushState('已切换当前激活的 AI 模型配置。');
        return;
      }

      if (msg.type === 'deleteProfile' && msg.profileId) {
        await this.profileManager.deleteProfile(msg.profileId);
        this.onConfigChanged();
        await this.pushState('已删除该模型配置并清理对应密钥。');
        return;
      }

      if (msg.type === 'testConnection' && msg.profile) {
        const resolved = await this.resolveCandidate(msg.profile, msg.apiKey);
        const adapter = this.protocolRegistry.get(resolved.protocol);
        const controller = new AbortController();
        const result = await adapter.testConnection(resolved, controller.signal);
        await this.panel.webview.postMessage({
          type: 'testResult',
          ok: result.ok,
          message: result.message,
          latencyMs: result.latencyMs,
        });
        return;
      }

      if (msg.type === 'fetchModels' && msg.profile) {
        const resolved = await this.resolveCandidate(msg.profile, msg.apiKey);
        const adapter = this.protocolRegistry.get(resolved.protocol);
        const controller = new AbortController();
        const models = await adapter.listModels(resolved, controller.signal);
        await this.panel.webview.postMessage({
          type: 'modelsFetched',
          ok: true,
          models,
        });
        return;
      }

      if (msg.type === 'saveSettings' && msg.settings) {
        const cfg = vscode.workspace.getConfiguration('ilovelie');
        await cfg.update('ai.style', msg.settings.style, vscode.ConfigurationTarget.Global);
        await cfg.update(
          'ai.outputLanguage',
          msg.settings.outputLanguage,
          vscode.ConfigurationTarget.Global
        );
        await cfg.update(
          'ai.batchChunkSize',
          Math.min(50, Math.max(5, msg.settings.batchChunkSize)),
          vscode.ConfigurationTarget.Global
        );
        await cfg.update(
          'ai.maxConcurrency',
          Math.min(6, Math.max(1, msg.settings.maxConcurrency)),
          vscode.ConfigurationTarget.Global
        );
        await cfg.update(
          'ai.customSystemPrompt',
          msg.settings.customSystemPrompt,
          vscode.ConfigurationTarget.Global
        );
        await cfg.update(
          'parser.preserveDirectives',
          msg.settings.preserveDirectives,
          vscode.ConfigurationTarget.Global
        );
        this.onConfigChanged();
        await this.pushState('生成规则与引擎参数已保存。');
      }
    } catch (err) {
      await this.panel.webview.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  dispose(): void {
    this.messageDisposable?.dispose();
    this.panel?.dispose();
  }
}
