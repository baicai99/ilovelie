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

interface AnthropicContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly name?: string;
  readonly input?: unknown;
}

interface AnthropicMessagesResponse {
  readonly model?: string;
  readonly content?: readonly AnthropicContentBlock[];
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
  };
}

interface AnthropicModelsResponse {
  readonly data?: ReadonlyArray<{
    readonly id?: string;
    readonly display_name?: string;
  }>;
}

const ANTHROPIC_VERSION = '2023-06-01';

function normalizeAnthropicBase(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/v1') ? clean : `${clean}/v1`;
}

function buildAnthropicHeaders(profile: ResolvedAIProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'anthropic-version': ANTHROPIC_VERSION,
    ...profile.extraHeaders,
  };
  if (profile.apiKey?.trim()) {
    headers['x-api-key'] = profile.apiKey.trim();
  }
  return headers;
}

/**
 * Anthropic Claude native Messages API adapter.
 * Uses Forced Tool Use (`submit_lies`) when structured JSON output is requested.
 */
export class AnthropicAdapter implements IProtocolAdapter {
  readonly protocol = 'anthropic' as const;

  constructor(private readonly http: HttpClient) {}

  async listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]> {
    if (!profile.apiKey?.trim()) {
      throw new AIError('auth', `配置 "${profile.name}" 尚未设置 Anthropic API Key`);
    }
    const base = normalizeAnthropicBase(profile.baseUrl);
    const res = await this.http.requestJson<AnthropicModelsResponse>({
      url: `${base}/models`,
      method: 'GET',
      headers: buildAnthropicHeaders(profile),
      timeoutMs: 12_000,
      maxRetries: 1,
      signal,
    });
    return (res.data.data ?? [])
      .filter((m): m is { id: string; display_name?: string } => typeof m.id === 'string')
      .map((m) => ({ id: m.id, name: m.display_name ?? m.id }));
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
    if (!profile.apiKey?.trim()) {
      throw new AIError('auth', `配置 "${profile.name}" 尚未设置 Anthropic API Key`);
    }

    const base = normalizeAnthropicBase(profile.baseUrl);
    const body: Record<string, unknown> = {
      model: profile.modelId,
      max_tokens: request.maxOutputTokens,
      system: request.systemPrompt,
      messages: [{ role: 'user', content: request.userPrompt }],
    };

    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }

    const useToolSchema =
      request.expectJson &&
      request.jsonSchema !== undefined &&
      profile.structuredMode !== 'prompt-json';

    if (useToolSchema) {
      body.tools = [
        {
          name: 'submit_lies',
          description: 'Submit the generated fake comments JSON payload.',
          input_schema: request.jsonSchema,
        },
      ];
      body.tool_choice = { type: 'tool', name: 'submit_lies' };
    }

    const res = await this.http.requestJson<AnthropicMessagesResponse>({
      url: `${base}/messages`,
      method: 'POST',
      headers: buildAnthropicHeaders(profile),
      body,
      signal,
    });

    const blocks = res.data.content ?? [];
    const toolBlock = blocks.find((b) => b.type === 'tool_use' && b.input !== undefined);
    const text = toolBlock
      ? JSON.stringify(toolBlock.input)
      : blocks
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text!)
          .join('\n')
          .trim();

    if (!text) {
      throw new AIError('parse', 'Anthropic 返回了空内容');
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
  }
}
