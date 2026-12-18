import { AIError } from '../../core/ai/errors.js';
import type {
  ConnectionTestResult,
  IProtocolAdapter,
  ModelInfo,
  ProtocolGenerateRequest,
  ProtocolRawResponse,
  ResolvedAIProfile,
} from '../../core/ai/types.js';
import type { HttpClient } from '../http/httpClient.js';

interface OllamaTagsResponse {
  readonly models?: ReadonlyArray<{
    readonly name?: string;
    readonly model?: string;
  }>;
}

interface OllamaChatResponse {
  readonly model?: string;
  readonly message?: {
    readonly content?: string;
  };
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Ollama native local API adapter (/api/tags & /api/chat).
 * Requires zero API keys and keeps source code 100% local.
 */
export class OllamaAdapter implements IProtocolAdapter {
  readonly protocol = 'ollama' as const;

  constructor(private readonly http: HttpClient) {}

  async listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]> {
    const base = stripTrailingSlash(profile.baseUrl);
    const res = await this.http.requestJson<OllamaTagsResponse>({
      url: `${base}/api/tags`,
      method: 'GET',
      headers: profile.extraHeaders ? { ...profile.extraHeaders } : undefined,
      timeoutMs: 8_000,
      maxRetries: 0,
      signal,
    });
    return (res.data.models ?? [])
      .map((m) => m.name ?? m.model)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .map((id) => ({ id, name: id }));
  }

  async testConnection(
    profile: ResolvedAIProfile,
    signal: AbortSignal
  ): Promise<ConnectionTestResult> {
    const startedAt = Date.now();
    try {
      const models = await this.listModels(profile, signal);
      const hasTarget = models.some((m) => m.id === profile.modelId);
      const latencyMs = Date.now() - startedAt;
      if (models.length === 0) {
        return {
          ok: true,
          latencyMs,
          message: `Ollama 服务在线 (${latencyMs}ms)，但本机尚未拉取模型，请先执行 ollama pull ${profile.modelId}`,
        };
      }
      if (!hasTarget) {
        return {
          ok: true,
          latencyMs,
          message: `Ollama 服务在线 (${latencyMs}ms)，共发现 ${models.length} 个本地模型；注意 "${profile.modelId}" 不在列表中`,
        };
      }
      return {
        ok: true,
        latencyMs,
        modelUsed: profile.modelId,
        message: `Ollama 连接成功，已就绪本地模型 ${profile.modelId} (${latencyMs}ms)`,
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
    const base = stripTrailingSlash(profile.baseUrl);
    const body: Record<string, unknown> = {
      model: profile.modelId,
      stream: false,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
      options: {
        num_predict: request.maxOutputTokens,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      },
    };

    if (request.expectJson && profile.structuredMode !== 'prompt-json') {
      body.format = request.jsonSchema ?? 'json';
    }

    const res = await this.http.requestJson<OllamaChatResponse>({
      url: `${base}/api/chat`,
      method: 'POST',
      headers: profile.extraHeaders ? { ...profile.extraHeaders } : undefined,
      body,
      signal,
    });

    const content = res.data.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AIError('parse', 'Ollama 返回了空内容');
    }

    return {
      text: content,
      modelUsed: res.data.model ?? profile.modelId,
      latencyMs: res.latencyMs,
      usage: {
        inputTokens: res.data.prompt_eval_count,
        outputTokens: res.data.eval_count,
      },
    };
  }
}
