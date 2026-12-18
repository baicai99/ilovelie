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

interface GeminiGenerateResponse {
  readonly modelVersion?: string;
  readonly candidates?: ReadonlyArray<{
    readonly content?: {
      readonly parts?: ReadonlyArray<{
        readonly text?: string;
      }>;
    };
  }>;
  readonly usageMetadata?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
  };
}

interface GeminiModelsResponse {
  readonly models?: ReadonlyArray<{
    readonly name?: string;
    readonly displayName?: string;
    readonly supportedGenerationMethods?: readonly string[];
  }>;
}

/**
 * Gemini's OpenAPI-subset responseSchema rejects `additionalProperties`; strip it recursively.
 */
function stripAdditionalProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripAdditionalProperties);
  }
  if (typeof schema === 'object' && schema !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === 'additionalProperties') {
        continue;
      }
      out[k] = stripAdditionalProperties(v);
    }
    return out;
  }
  return schema;
}

function normalizeGeminiBase(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.endsWith('/v1beta') || clean.endsWith('/v1')) {
    return clean;
  }
  return `${clean}/v1beta`;
}

function buildGeminiHeaders(profile: ResolvedAIProfile): Record<string, string> {
  const headers: Record<string, string> = { ...profile.extraHeaders };
  if (profile.apiKey?.trim()) {
    // Strictly pass API key via header, NEVER in URL query params
    headers['x-goog-api-key'] = profile.apiKey.trim();
  }
  return headers;
}

export class GeminiAdapter implements IProtocolAdapter {
  readonly protocol = 'gemini' as const;

  constructor(private readonly http: HttpClient) {}

  async listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]> {
    if (!profile.apiKey?.trim()) {
      throw new AIError('auth', `配置 "${profile.name}" 尚未设置 Gemini API Key`);
    }
    const base = normalizeGeminiBase(profile.baseUrl);
    const res = await this.http.requestJson<GeminiModelsResponse>({
      url: `${base}/models`,
      method: 'GET',
      headers: buildGeminiHeaders(profile),
      timeoutMs: 12_000,
      maxRetries: 1,
      signal,
    });
    return (res.data.models ?? [])
      .filter(
        (m) =>
          typeof m.name === 'string' &&
          (m.supportedGenerationMethods?.includes('generateContent') ?? true)
      )
      .map((m) => {
        const id = m.name!.replace(/^models\//, '');
        return { id, name: m.displayName ? `${id} (${m.displayName})` : id };
      });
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
      throw new AIError('auth', `配置 "${profile.name}" 尚未设置 Gemini API Key`);
    }

    const base = normalizeGeminiBase(profile.baseUrl);
    const modelPath = profile.modelId.replace(/^models\//, '');
    const url = `${base}/models/${encodeURIComponent(modelPath)}:generateContent`;
    const caps = detectModelCapabilities(profile.modelId, 'gemini', profile.baseUrl);

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: request.maxOutputTokens,
    };
    if (request.temperature !== undefined) {
      generationConfig.temperature = request.temperature;
    }
    if (caps.isGeminiThinkingModel) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    if (request.expectJson && profile.structuredMode !== 'prompt-json') {
      generationConfig.responseMimeType = 'application/json';
      if (request.jsonSchema) {
        generationConfig.responseSchema = stripAdditionalProperties(request.jsonSchema);
      }
    }

    const body = {
      systemInstruction: {
        parts: [{ text: request.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: request.userPrompt }],
        },
      ],
      generationConfig,
    };

    const res = await this.http.requestJson<GeminiGenerateResponse>({
      url,
      method: 'POST',
      headers: buildGeminiHeaders(profile),
      body,
      signal,
    });

    const parts = res.data.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .map((p) => p.text ?? '')
      .join('\n')
      .trim();

    if (!text) {
      throw new AIError('parse', 'Gemini 返回了空内容');
    }

    return {
      text,
      modelUsed: res.data.modelVersion ?? profile.modelId,
      latencyMs: res.latencyMs,
      usage: res.data.usageMetadata
        ? {
            inputTokens: res.data.usageMetadata.promptTokenCount,
            outputTokens: res.data.usageMetadata.candidatesTokenCount,
          }
        : undefined,
    };
  }
}
