/**
 * On-demand Live Smoke Test across real cloud/local LLM endpoints.
 * Usage:
 *   OPENAI_API_KEY=... ANTHROPIC_API_KEY=... GEMINI_API_KEY=... DEEPSEEK_API_KEY=... OLLAMA_URL=http://127.0.0.1:11434 npm run smoke:live
 */

import { executeBatchLiePipeline } from '../src/core/ai/batchLiePipeline.js';
import type { IProtocolAdapter, ResolvedAIProfile } from '../src/core/ai/types.js';
import { HttpClient } from '../src/providers/http/httpClient.js';
import { AnthropicAdapter } from '../src/providers/protocols/anthropicAdapter.js';
import { GeminiAdapter } from '../src/providers/protocols/geminiAdapter.js';
import { OllamaAdapter } from '../src/providers/protocols/ollamaAdapter.js';
import { OpenAiChatAdapter } from '../src/providers/protocols/openaiChatAdapter.js';
import { OpenAiResponsesAdapter } from '../src/providers/protocols/openaiResponsesAdapter.js';

interface SmokeTarget {
  readonly label: string;
  readonly adapter: IProtocolAdapter;
  readonly profile: ResolvedAIProfile;
}

async function run(): Promise<void> {
  const http = new HttpClient({ defaultTimeoutMs: 30_000 });
  const openAiChat = new OpenAiChatAdapter(http);
  const openAiResponses = new OpenAiResponsesAdapter(http, openAiChat);
  const anthropic = new AnthropicAdapter(http);
  const gemini = new GeminiAdapter(http);
  const ollama = new OllamaAdapter(http);

  const targets: SmokeTarget[] = [];

  if (process.env.OPENAI_API_KEY) {
    targets.push({
      label: 'OpenAI (Responses API)',
      adapter: openAiResponses,
      profile: {
        id: 'smoke-openai',
        name: 'OpenAI Smoke',
        presetId: 'openai',
        protocol: 'openai-responses',
        baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        modelId: process.env.OPENAI_MODEL ?? 'gpt-4.1-mini',
        authType: 'bearer',
        apiKey: process.env.OPENAI_API_KEY,
      },
    });
  }

  if (process.env.ANTHROPIC_API_KEY) {
    targets.push({
      label: 'Anthropic Claude',
      adapter: anthropic,
      profile: {
        id: 'smoke-anthropic',
        name: 'Anthropic Smoke',
        presetId: 'anthropic',
        protocol: 'anthropic',
        baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
        modelId: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
        authType: 'x-api-key',
        apiKey: process.env.ANTHROPIC_API_KEY,
      },
    });
  }

  if (process.env.GEMINI_API_KEY) {
    targets.push({
      label: 'Google Gemini',
      adapter: gemini,
      profile: {
        id: 'smoke-gemini',
        name: 'Gemini Smoke',
        presetId: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        modelId: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
        authType: 'x-goog-api-key',
        apiKey: process.env.GEMINI_API_KEY,
      },
    });
  }

  if (process.env.DEEPSEEK_API_KEY) {
    targets.push({
      label: 'DeepSeek (OpenAI-Chat)',
      adapter: openAiChat,
      profile: {
        id: 'smoke-deepseek',
        name: 'DeepSeek Smoke',
        presetId: 'deepseek',
        protocol: 'openai-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        modelId: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
        authType: 'bearer',
        apiKey: process.env.DEEPSEEK_API_KEY,
      },
    });
  }

  if (process.env.OLLAMA_URL) {
    targets.push({
      label: 'Ollama Local',
      adapter: ollama,
      profile: {
        id: 'smoke-ollama',
        name: 'Ollama Smoke',
        presetId: 'ollama',
        protocol: 'ollama',
        baseUrl: process.env.OLLAMA_URL,
        modelId: process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b',
        authType: 'none',
      },
    });
  }

  if (targets.length === 0) {
    console.log(
      'No provider env vars set. Export any of OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY, or OLLAMA_URL to run live smoke tests.'
    );
    return;
  }

  let failures = 0;
  for (const target of targets) {
    console.log(`\n=== Smoke: ${target.label} (${target.profile.modelId}) ===`);
    const controller = new AbortController();
    const conn = await target.adapter.testConnection(target.profile, controller.signal);
    console.log(`  testConnection: ${conn.ok ? 'PASS' : 'FAIL'} -> ${conn.message}`);
    if (!conn.ok) {
      failures++;
      continue;
    }

    const batch = await executeBatchLiePipeline(
      target.adapter,
      target.profile,
      {
        languageId: 'typescript',
        style: 'plausible-tech',
        outputLanguage: 'zh-CN',
        items: [
          { id: 0, kind: 'line', multiline: false, text: '计算两个数字之和' },
          { id: 1, kind: 'line', multiline: false, text: '返回当前时间戳' },
        ],
        chunkSize: 10,
        maxConcurrency: 1,
      },
      controller.signal
    );

    console.log(`  batchResult (${batch.modelUsed}):`, Object.fromEntries(batch.liesById));
    if (batch.liesById.size !== 2) {
      failures++;
    }
  }

  if (failures > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
