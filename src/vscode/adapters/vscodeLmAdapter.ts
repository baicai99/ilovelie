import * as vscode from 'vscode';
import { AIError } from '../../core/ai/errors.js';
import type {
  ConnectionTestResult,
  IProtocolAdapter,
  ModelInfo,
  ProtocolGenerateRequest,
  ProtocolRawResponse,
  ResolvedAIProfile,
} from '../../core/ai/types.js';

/**
 * 6th protocol adapter: VS Code native Language Model API (`vscode.lm`).
 * - Runtime feature detection so Cursor / Windsurf / VSCodium / VS Code without Copilot degrade gracefully.
 * - Bridges standard AbortSignal <-> vscode.CancellationTokenSource cleanly.
 */
export class VscodeLmAdapter implements IProtocolAdapter {
  readonly protocol = 'vscode-lm' as const;

  private isApiAvailable(): boolean {
    return typeof vscode.lm?.selectChatModels === 'function';
  }

  private async selectModel(modelId: string): Promise<vscode.LanguageModelChat> {
    if (!this.isApiAvailable()) {
      throw new AIError(
        'unsupported',
        '当前 IDE 未启用 VS Code Language Model API (vscode.lm)。请在配置中心切换至 OpenAI / Claude / Gemini / Ollama 等 HTTP 模型。'
      );
    }

    const allModels = await vscode.lm.selectChatModels();
    if (allModels.length === 0) {
      throw new AIError(
        'model_not_found',
        '未检测到可用的 VS Code 内置模型（需要已登录 GitHub Copilot 或安装支持 vscode.lm 的扩展）。你也可以在配置中心切换为任意云端/本地 API 模型。'
      );
    }

    const wanted = modelId.trim().toLowerCase();
    if (!wanted || wanted === 'auto') {
      return allModels[0]!;
    }

    const exact =
      allModels.find((m) => m.id.toLowerCase() === wanted) ??
      allModels.find((m) => m.family.toLowerCase() === wanted) ??
      allModels.find((m) => m.name.toLowerCase().includes(wanted));

    return exact ?? allModels[0]!;
  }

  async listModels(_profile: ResolvedAIProfile, _signal: AbortSignal): Promise<ModelInfo[]> {
    if (!this.isApiAvailable()) {
      return [];
    }
    const models = await vscode.lm.selectChatModels();
    return [
      { id: 'auto', name: '自动选择首个可用内置模型 (auto)' },
      ...models.map((m) => ({
        id: m.id,
        name: `${m.name} (${m.vendor}/${m.family})`,
        maxInputTokens: m.maxInputTokens,
      })),
    ];
  }

  async testConnection(
    profile: ResolvedAIProfile,
    signal: AbortSignal
  ): Promise<ConnectionTestResult> {
    const startedAt = Date.now();
    try {
      const res = await this.generateRaw(
        profile,
        {
          systemPrompt: 'Respond briefly.',
          userPrompt: 'Reply with OK.',
          maxOutputTokens: 32,
          expectJson: false,
        },
        signal
      );
      return {
        ok: true,
        latencyMs: res.latencyMs,
        modelUsed: res.modelUsed,
        message: `VS Code 内置模型连接成功 (${res.modelUsed}, ${res.latencyMs}ms)`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generateRaw(
    profile: ResolvedAIProfile,
    request: ProtocolGenerateRequest,
    signal: AbortSignal
  ): Promise<ProtocolRawResponse> {
    if (signal.aborted) {
      throw new AIError('cancelled', '任务已取消');
    }

    const startedAt = Date.now();
    const model = await this.selectModel(profile.modelId);

    const cts = new vscode.CancellationTokenSource();
    const onAbort = () => cts.cancel();
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const messages = [
        vscode.LanguageModelChatMessage.User(
          `${request.systemPrompt}\n\n${request.userPrompt}`
        ),
      ];
      const response = await model.sendRequest(messages, {}, cts.token);
      const chunks: string[] = [];
      for await (const fragment of response.text) {
        if (signal.aborted) {
          throw new AIError('cancelled', '任务已取消');
        }
        chunks.push(fragment);
      }

      const text = chunks.join('').trim();
      if (!text) {
        throw new AIError('parse', `VS Code 内置模型 (${model.name}) 返回了空内容`);
      }

      return {
        text,
        modelUsed: `${model.vendor}/${model.family || model.id}`,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (err instanceof AIError) {
        throw err;
      }
      if (signal.aborted) {
        throw new AIError('cancelled', '任务已取消', { cause: err });
      }
      if (err instanceof vscode.LanguageModelError) {
        const msg = err.message || 'VS Code Language Model 请求失败';
        if (err.code === vscode.LanguageModelError.NoPermissions().code) {
          throw new AIError('permission', `未授权使用 VS Code 内置模型: ${msg}`, { cause: err });
        }
        if (err.code === vscode.LanguageModelError.Blocked().code) {
          throw new AIError('quota', `请求被 VS Code 模型策略拦截或超额: ${msg}`, { cause: err });
        }
        if (err.code === vscode.LanguageModelError.NotFound().code) {
          throw new AIError('model_not_found', `未找到指定内置模型: ${msg}`, { cause: err });
        }
        throw new AIError('server', msg, { cause: err });
      }
      throw new AIError('network', err instanceof Error ? err.message : String(err), { cause: err });
    } finally {
      signal.removeEventListener('abort', onAbort);
      cts.dispose();
    }
  }
}
