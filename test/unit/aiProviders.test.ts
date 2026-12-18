import { describe, expect, it, vi } from 'vitest';
import {
  AIError,
  maskApiKey,
  redactSecrets,
  validateBaseUrl,
} from '../../src/core/ai/errors.js';
import { parseLieBatchOutput, sanitizeLieText } from '../../src/core/ai/outputParser.js';
import { LIE_BATCH_JSON_SCHEMA } from '../../src/core/ai/promptBuilder.js';
import type { ResolvedAIProfile } from '../../src/core/ai/types.js';
import { HttpClient, type FetchFn } from '../../src/providers/http/httpClient.js';
import { AnthropicAdapter } from '../../src/providers/protocols/anthropicAdapter.js';
import { GeminiAdapter } from '../../src/providers/protocols/geminiAdapter.js';
import { OllamaAdapter } from '../../src/providers/protocols/ollamaAdapter.js';
import { OpenAiChatAdapter } from '../../src/providers/protocols/openaiChatAdapter.js';
import { OpenAiResponsesAdapter } from '../../src/providers/protocols/openaiResponsesAdapter.js';
import { detectModelCapabilities } from '../../src/providers/registry/modelCapabilities.js';
import { PROVIDER_PRESETS } from '../../src/providers/registry/providerPresets.js';

function makeJsonResponse(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('AI Protocol Adapters & Contract Tests', () => {
  it('OpenAI Responses adapter sends /responses with reasoning effort and falls back to /chat/completions on 404', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; headers: HeadersInit | undefined }> = [];
    const mockFetch: FetchFn = async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body, headers: init?.headers });

      if (url.includes('api.openai.com') && url.endsWith('/responses')) {
        return makeJsonResponse({
          model: 'gpt-5-mini',
          output_text: '{"items":[{"id":0,"lie":"初始化冷核聚变网关"}]}',
        });
      }
      if (url.includes('proxy.example.com') && url.endsWith('/responses')) {
        return makeJsonResponse({ error: 'Not Found' }, 404);
      }
      if (url.includes('proxy.example.com') && url.endsWith('/chat/completions')) {
        return makeJsonResponse({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: '{"items":[{"id":0,"lie":"代理降级成功"}]}' } }],
        });
      }
      return makeJsonResponse({}, 500);
    };

    const http = new HttpClient({ fetchImpl: mockFetch, baseRetryDelayMs: 1 });
    const chat = new OpenAiChatAdapter(http);
    const responses = new OpenAiResponsesAdapter(http, chat);

    const officialProfile: ResolvedAIProfile = {
      id: 'openai-1',
      name: 'OpenAI',
      presetId: 'openai',
      protocol: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-5-mini',
      authType: 'bearer',
      apiKey: 'sk-test-secret-1234567890',
    };

    const r1 = await responses.generateRaw(
      officialProfile,
      {
        systemPrompt: 'sys',
        userPrompt: 'usr',
        jsonSchema: LIE_BATCH_JSON_SCHEMA,
        maxOutputTokens: 256,
        temperature: 0.8,
        expectJson: true,
      },
      new AbortController().signal
    );
    expect(r1.modelUsed).toBe('gpt-5-mini');
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/responses');
    // Reasoning model omits temperature and sets reasoning effort
    expect(calls[0]!.body.temperature).toBeUndefined();
    expect(calls[0]!.body.reasoning).toEqual({ effort: 'low' });
    expect(calls[0]!.body.max_output_tokens).toBe(256);

    // Proxy 404 triggers auto-fallback AND caches endpoint so next call goes straight to /chat/completions
    const proxyProfile: ResolvedAIProfile = {
      ...officialProfile,
      id: 'proxy-1',
      baseUrl: 'https://proxy.example.com/v1',
      modelId: 'gpt-4o-mini',
    };
    const r2 = await responses.generateRaw(
      proxyProfile,
      {
        systemPrompt: 'sys',
        userPrompt: 'usr',
        maxOutputTokens: 256,
        expectJson: true,
      },
      new AbortController().signal
    );
    expect(r2.text).toContain('代理降级成功');
    expect(calls).toHaveLength(3); // 1 official + 1 proxy 404 + 1 proxy chat fallback

    // Second proxy call goes directly to chat/completions (no redundant 404)
    await responses.generateRaw(
      proxyProfile,
      { systemPrompt: 'sys', userPrompt: 'usr', maxOutputTokens: 256, expectJson: true },
      new AbortController().signal
    );
    expect(calls).toHaveLength(4);
    expect(calls[3]!.url).toBe('https://proxy.example.com/v1/chat/completions');
  });

  it('Anthropic adapter uses x-api-key header, top-level system prompt, and Forced Tool Use', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: FetchFn = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (capturedUrl.endsWith('/models')) {
        return makeJsonResponse({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] });
      }
      return makeJsonResponse({
        model: 'claude-sonnet-4-5',
        content: [
          {
            type: 'tool_use',
            name: 'submit_lies',
            input: { items: [{ id: 0, lie: '触发分布式共识热迁移' }] },
          },
        ],
      });
    };

    const adapter = new AnthropicAdapter(new HttpClient({ fetchImpl: mockFetch, baseRetryDelayMs: 1 }));
    const profile: ResolvedAIProfile = {
      id: 'claude',
      name: 'Claude',
      presetId: 'anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-sonnet-4-5',
      authType: 'x-api-key',
      apiKey: 'sk-ant-test-key-1234',
    };

    const res = await adapter.generateRaw(
      profile,
      {
        systemPrompt: 'sys-rule',
        userPrompt: 'usr-data',
        jsonSchema: LIE_BATCH_JSON_SCHEMA,
        maxOutputTokens: 512,
        temperature: 0.7,
        expectJson: true,
      },
      new AbortController().signal
    );

    expect(capturedUrl).toBe('https://api.anthropic.com/v1/messages');
    expect(capturedHeaders['x-api-key']).toBe('sk-ant-test-key-1234');
    expect(capturedHeaders['anthropic-version']).toBe('2023-06-01');
    expect(capturedBody.system).toBe('sys-rule');
    expect(capturedBody.tool_choice).toEqual({ type: 'tool', name: 'submit_lies' });
    expect(res.text).toContain('触发分布式共识热迁移');

    const models = await adapter.listModels(profile, new AbortController().signal);
    expect(models).toEqual([{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }]);
  });

  it('Gemini adapter passes API key ONLY in x-goog-api-key header and strips additionalProperties from responseSchema', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: FetchFn = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      return makeJsonResponse({
        modelVersion: 'gemini-2.5-flash',
        candidates: [
          {
            content: {
              parts: [{ text: '{"items":[{"id":0,"lie":"同步星际路由表"}]}' }],
            },
          },
        ],
      });
    };

    const adapter = new GeminiAdapter(new HttpClient({ fetchImpl: mockFetch, baseRetryDelayMs: 1 }));
    const profile: ResolvedAIProfile = {
      id: 'gemini',
      name: 'Gemini',
      presetId: 'gemini',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      modelId: 'gemini-2.5-flash',
      authType: 'x-goog-api-key',
      apiKey: 'AIzaSyTestSecretKey123456',
    };

    const res = await adapter.generateRaw(
      profile,
      {
        systemPrompt: 'sys',
        userPrompt: 'usr',
        jsonSchema: LIE_BATCH_JSON_SCHEMA,
        maxOutputTokens: 512,
        expectJson: true,
      },
      new AbortController().signal
    );

    expect(capturedUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    expect(capturedUrl.includes('AIza')).toBe(false);
    expect(capturedHeaders['x-goog-api-key']).toBe('AIzaSyTestSecretKey123456');
    const genCfg = capturedBody.generationConfig as Record<string, unknown>;
    expect(genCfg.responseMimeType).toBe('application/json');
    expect(JSON.stringify(genCfg.responseSchema)).not.toContain('additionalProperties');
    expect(genCfg.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(res.text).toContain('同步星际路由表');
  });

  it('Ollama adapter requires no API key, lists models from /api/tags, and sends structured format to /api/chat', async () => {
    const mockFetch: FetchFn = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return makeJsonResponse({ models: [{ name: 'qwen2.5-coder:7b' }] });
      }
      return makeJsonResponse({
        model: 'qwen2.5-coder:7b',
        message: { content: '{"items":[{"id":0,"lie":"本地离线量子编译"}]}' },
      });
    };

    const adapter = new OllamaAdapter(new HttpClient({ fetchImpl: mockFetch, baseRetryDelayMs: 1 }));
    const profile: ResolvedAIProfile = {
      id: 'ollama',
      name: 'Ollama',
      presetId: 'ollama',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelId: 'qwen2.5-coder:7b',
      authType: 'none',
    };

    const models = await adapter.listModels(profile, new AbortController().signal);
    expect(models).toEqual([{ id: 'qwen2.5-coder:7b', name: 'qwen2.5-coder:7b' }]);

    const probe = await adapter.testConnection(profile, new AbortController().signal);
    expect(probe.ok).toBe(true);

    const res = await adapter.generateRaw(
      profile,
      {
        systemPrompt: 'sys',
        userPrompt: 'usr',
        jsonSchema: LIE_BATCH_JSON_SCHEMA,
        maxOutputTokens: 256,
        expectJson: true,
      },
      new AbortController().signal
    );
    expect(res.text).toContain('本地离线量子编译');
  });

  it('supports Azure OpenAI deployment URL and api-key header, plus DeepSeek reasoner capabilities', async () => {
    let azureUrl = '';
    let azureHeaders: Record<string, string> = {};
    const mockFetch: FetchFn = async (input, init) => {
      azureUrl = String(input);
      azureHeaders = (init?.headers ?? {}) as Record<string, string>;
      return makeJsonResponse({
        model: 'gpt-4o-mini',
        choices: [{ message: { content: 'OK' } }],
      });
    };

    const chat = new OpenAiChatAdapter(new HttpClient({ fetchImpl: mockFetch, baseRetryDelayMs: 1 }));
    const azureProfile: ResolvedAIProfile = {
      id: 'azure',
      name: 'Azure',
      presetId: 'azure-openai',
      protocol: 'openai-chat',
      baseUrl: 'https://contoso.openai.azure.com',
      modelId: 'my-deploy',
      authType: 'azure-api-key',
      azureApiVersion: '2024-10-21',
      apiKey: 'azure-secret-key',
    };
    const probe = await chat.testConnection(azureProfile, new AbortController().signal);
    expect(probe.ok).toBe(true);
    expect(azureUrl).toBe(
      'https://contoso.openai.azure.com/openai/deployments/my-deploy/chat/completions?api-version=2024-10-21'
    );
    expect(azureHeaders['api-key']).toBe('azure-secret-key');

    const deepseekCaps = detectModelCapabilities('deepseek-reasoner', 'openai-chat');
    expect(deepseekCaps.isDeepSeekReasoner).toBe(true);
    expect(deepseekCaps.supportsTemperature).toBe(false);
    expect(deepseekCaps.defaultStructuredMode).toBe('prompt-json');

    expect(PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(14);
  });

  it('retries 429 with Retry-After and fast-fails 401 without retrying', async () => {
    const fetch401 = vi.fn<FetchFn>(async () => makeJsonResponse({ error: 'invalid key' }, 401));
    const http401 = new HttpClient({ fetchImpl: fetch401, baseRetryDelayMs: 1 });
    await expect(
      http401.requestJson({ url: 'https://api.example.com/test', method: 'GET', maxRetries: 3 })
    ).rejects.toMatchObject({ code: 'auth', isFatal: true });
    expect(fetch401).toHaveBeenCalledTimes(1);

    let attempts = 0;
    const fetch429 = vi.fn<FetchFn>(async () => {
      attempts++;
      if (attempts < 3) {
        return makeJsonResponse({ error: 'rate limited' }, 429, { 'retry-after': '0' });
      }
      return makeJsonResponse({ ok: true }, 200);
    });
    const http429 = new HttpClient({ fetchImpl: fetch429, baseRetryDelayMs: 1 });
    const okRes = await http429.requestJson<{ ok: boolean }>({
      url: 'https://api.example.com/test',
      method: 'GET',
      maxRetries: 3,
    });
    expect(okRes.data.ok).toBe(true);
    expect(fetch429).toHaveBeenCalledTimes(3);
  });

  it('sanitizes reasoning blocks, markdown fences, preserves https://, masks keys, and validates URLs', () => {
    const raw = `<think>Internal reasoning here</think>\n\`\`\`json\n{"items":[{"id":0,"lie":"// 访问 https://internal.mesh/v2 节点"},{"id":1,"lie":"有效条目"},{"id":"bad","lie":"ignored"}]}\n\`\`\``;
    const parsed = parseLieBatchOutput(raw, [
      { id: 0, multiline: false },
      { id: 1, multiline: false },
    ]);
    expect(parsed.get(0)).toBe('访问 https://internal.mesh/v2 节点');
    expect(parsed.get(1)).toBe('有效条目');
    expect(sanitizeLieText('/* hello https://a.b */')).toBe('hello https://a.b');

    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-1••••cdef');
    expect(redactSecrets('Authorization: Bearer sk-abc1234567890 failed')).not.toContain('abc1234567890');
    expect(validateBaseUrl('https://api.openai.com/v1')).toEqual({ valid: true, isRemoteHttp: false });
    expect(validateBaseUrl('http://127.0.0.1:11434')).toEqual({ valid: true, isRemoteHttp: false });
    expect(validateBaseUrl('http://remote.example.com/v1')).toEqual({ valid: true, isRemoteHttp: true });
    expect(validateBaseUrl('ftp://bad.host').valid).toBe(false);

    const err = new AIError('auth', 'Failed with key sk-abcdef1234567890');
    expect(err.message).not.toContain('abcdef1234567890');
  });
});
