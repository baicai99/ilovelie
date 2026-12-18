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
import { detectModelCapabilities } from '../registry/modelCapabilities.js';

interface OpenAiChatResponse {
  readonly model?: string;
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: string | null;
    };
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
  };
}

interface OpenAiModelsResponse {
  readonly data?: ReadonlyArray<{
    readonly id?: string;
  }>;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function buildAuthHeaders(profile: ResolvedAIProfile): Record<string, string> {
  const headers: Record<string, string> = { ...profile.extraHeaders };
  const key = profile.apiKey?.trim();
  if (profile.authType === 'none' || !key) {
    return headers;
  }
  if (profile.authType === 'azure-api-key') {
    headers['api-key'] = key;
  } else if (profile.authType === 'x-api-key') {
    headers['x-api-key'] = key;
  } else {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export class OpenAiChatAdapter implements IProtocolAdapter {
  readonly protocol = 'openai-chat' as const;

  constructor(private readonly http: HttpClient) {}

  private buildChatUrl(profile: ResolvedAIProfile): string {
    const base = stripTrailingSlash(profile.baseUrl);
    if (profile.authType === 'azure-api-key' || profile.presetId === 'azure-openai') {
      const apiVersion = profile.azureApiVersion || '2024-10-21';
      return `${base}/openai/deployments/${encodeURIComponent(profile.modelId)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    }
    if (base.endsWith('/chat/completions')) {
      return base;
    }
    return `${base}/chat/completions`;
  }

  private buildModelsUrl(profile: ResolvedAIProfile): string {
    const base = stripTrailingSlash(profile.baseUrl);
    if (base.endsWith('/chat/completions')) {
      return base.replace(/\/chat\/completions$/, '/models');
    }
    return `${base}/models`;
  }

  async listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]> {
    if (profile.authType === 'azure-api-key' || profile.presetId === 'azure-openai') {
      return profile.modelId ? [{ id: profile.modelId, name: profile.modelId }] : [];
    }
    const res = await this.http.requestJson<OpenAiModelsResponse>({
      url: this.buildModelsUrl(profile),
      method: 'GET',
      headers: buildAuthHeaders(profile),
      timeoutMs: 12_000,
      maxRetries: 1,
      signal,
    });
    const list = res.data.data ?? [];
    return list
      .filter((m): m is { id: string } => typeof m.id === 'string' && m.id.length > 0)
      .map((m) => ({ id: m.id, name: m.id }))
      .sort((a, b) => a.id.localeCompare(b.id));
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
          temperature: 0,
          expectJson: false,
        },
        signal
      );
      return {
        ok: true,
        latencyMs: res.latencyMs,
        modelUsed: res.modelUsed,
        message: `连接成功 (${res.modelUsed}, ${res.latencyMs}ms)`,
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
    if (profile.authType !== 'none' && !profile.apiKey?.trim()) {
      throw new AIError('auth', `配置 "${profile.name}" 尚未设置 API Key`);
    }

    const caps = detectModelCapabilities(profile.modelId, 'openai-chat', profile.baseUrl);
    const effectiveMode =
      profile.structuredMode && profile.structuredMode !== 'auto'
        ? profile.structuredMode
        : caps.defaultStructuredMode;

    const body: Record<string, unknown> = {
      model: profile.modelId,
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
    };

    body[caps.tokenParamName] = request.maxOutputTokens;

    if (caps.supportsTemperature && request.temperature !== undefined) {
      body.temperature = request.temperature;
    }

    if (request.expectJson) {
      if (effectiveMode === 'json-schema' && request.jsonSchema) {
        body.response_format = {
          type: 'json_schema',
          json_schema: {
            name: 'lie_batch',
            strict: true,
            schema: request.jsonSchema,
          },
        };
      } else if (effectiveMode === 'json-object') {
        body.response_format = { type: 'json_object' };
      }
    }

    const res = await this.http.requestJson<OpenAiChatResponse>({
      url: this.buildChatUrl(profile),
      method: 'POST',
      headers: buildAuthHeaders(profile),
      body,
      signal,
    });

    const content = res.data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new AIError('parse', '模型返回了空内容');
    }

    return {
      text: content,
      modelUsed: res.data.model ?? profile.modelId,
      latencyMs: res.latencyMs,
      usage: res.data.usage
        ? {
            inputTokens: res.data.usage.prompt_tokens,
            outputTokens: res.data.usage.completion_tokens,
          }
        : undefined,
    };
  }
}
