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
import type { OpenAiChatAdapter } from './openaiChatAdapter.js';

interface OpenAiResponsesBody {
  readonly model?: string;
  readonly output_text?: string;
  readonly output?: ReadonlyArray<{
    readonly type?: string;
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
    }>;
  }>;
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function extractResponsesText(data: OpenAiResponsesBody): string {
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text;
  }
  const parts: string[] = [];
  for (const item of data.output ?? []) {
    for (const block of item.content ?? []) {
      if (typeof block.text === 'string' && block.text) {
        parts.push(block.text);
      }
    }
  }
  return parts.join('\n').trim();
}

/**
 * OpenAI Responses API (/v1/responses) adapter with automatic 404/405/501 fallback
 * to OpenAiChatAdapter for third-party proxies that only expose /chat/completions.
 */
export class OpenAiResponsesAdapter implements IProtocolAdapter {
  readonly protocol = 'openai-responses' as const;
  private readonly fallbackEndpoints = new Set<string>();

  constructor(
    private readonly http: HttpClient,
    private readonly chatFallback: OpenAiChatAdapter
  ) {}

  async listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]> {
    return this.chatFallback.listModels(profile, signal);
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

    const base = stripTrailingSlash(profile.baseUrl);
    if (this.fallbackEndpoints.has(base)) {
      return this.chatFallback.generateRaw(profile, request, signal);
    }

    const caps = detectModelCapabilities(profile.modelId, 'openai-responses', profile.baseUrl);
    const effectiveMode =
      profile.structuredMode && profile.structuredMode !== 'auto'
        ? profile.structuredMode
        : caps.defaultStructuredMode;

    const body: Record<string, unknown> = {
      model: profile.modelId,
      instructions: request.systemPrompt,
      input: request.userPrompt,
      max_output_tokens: request.maxOutputTokens,
      store: false,
    };

    if (caps.isReasoningModel) {
      body.reasoning = { effort: 'low' };
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }

    if (request.expectJson && effectiveMode === 'json-schema' && request.jsonSchema) {
      body.text = {
        format: {
          type: 'json_schema',
          name: 'lie_batch',
          strict: true,
          schema: request.jsonSchema,
        },
      };
    }

    const headers: Record<string, string> = { ...profile.extraHeaders };
    if (profile.apiKey?.trim()) {
      headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
    }

    const url = base.endsWith('/responses') ? base : `${base}/responses`;

    try {
      const res = await this.http.requestJson<OpenAiResponsesBody>({
        url,
        method: 'POST',
        headers,
        body,
        signal,
      });

      const text = extractResponsesText(res.data);
      if (!text) {
        throw new AIError('parse', 'OpenAI Responses API 返回了空内容');
      }

      return {
        text,
        modelUsed: res.data.model ?? profile.modelId,
        latencyMs: res.latencyMs,
        usage: res.data.usage
          ? {
              inputTokens: res.data.usage.input_tokens,
              outputTokens: res.data.usage.output_tokens,
            }
          : undefined,
      };
    } catch (err) {
      // Auto-fallback to Chat Completions when endpoint does not implement /responses
      if (
        err instanceof AIError &&
        (err.statusCode === 404 || err.statusCode === 405 || err.statusCode === 501)
      ) {
        this.fallbackEndpoints.add(base);
        return this.chatFallback.generateRaw(profile, request, signal);
      }
      throw err;
    }
  }
}
