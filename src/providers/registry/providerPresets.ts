import type { AIProfile, AuthType, ProtocolId } from '../../core/ai/types.js';

export interface ProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly protocol: ProtocolId;
  readonly defaultBaseUrl: string;
  readonly authType: AuthType;
  readonly requiresApiKey: boolean;
  readonly defaultModel: string;
  readonly suggestedModels: readonly string[];
  readonly defaultExtraHeaders?: Readonly<Record<string, string>>;
  readonly defaultAzureApiVersion?: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'vscode-lm',
    name: 'VS Code 内置模型 (Copilot / LM)',
    description: '零配置免 API Key，直接复用 VS Code 内置或第三方 Language Model 扩展',
    protocol: 'vscode-lm',
    defaultBaseUrl: 'vscode://lm',
    authType: 'none',
    requiresApiKey: false,
    defaultModel: 'auto',
    suggestedModels: ['auto', 'gpt-4o', 'claude-sonnet', 'gemini-2.5-pro'],
  },
  {
    id: 'openai',
    name: 'OpenAI 官方',
    description: '默认走最新 Responses API (/v1/responses)，兼容 GPT-5 / GPT-4.1 / o3 / o4-mini',
    protocol: 'openai-responses',
    defaultBaseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'gpt-4.1-mini',
    suggestedModels: ['gpt-5-mini', 'gpt-5', 'gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'o4-mini'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    description: '原生 Messages API + Forced Tool Use 强结构化输出',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    authType: 'x-api-key',
    requiresApiKey: true,
    defaultModel: 'claude-sonnet-4-5',
    suggestedModels: [
      'claude-sonnet-4-5',
      'claude-opus-4-5',
      'claude-haiku-4-5',
      'claude-3-7-sonnet-latest',
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    description: '原生 Gemini REST API + x-goog-api-key Header + responseSchema',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    authType: 'x-goog-api-key',
    requiresApiKey: true,
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: [
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: '高性价比国产主力模型（自动适配 deepseek-reasoner 思考模型）',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'qwen',
    name: '通义千问 (DashScope)',
    description: '阿里云百炼 OpenAI 兼容端点',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen3-coder-plus'],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    description: '智谱开放平台 OpenAI 兼容接口',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'glm-4.5-air',
    suggestedModels: ['glm-4.5-air', 'glm-4.5', 'glm-4-flash'],
  },
  {
    id: 'moonshot',
    name: 'Moonshot / Kimi',
    description: '月之暗面 Kimi 开放平台',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'kimi-k2-0905-preview',
    suggestedModels: ['kimi-k2-0905-preview', 'moonshot-v1-8k', 'moonshot-v1-32k'],
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    description: 'xAI 官方 OpenAI 兼容端点',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.x.ai/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'grok-3-mini',
    suggestedModels: ['grok-3-mini', 'grok-3', 'grok-code-fast-1'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (300+ 模型聚合)',
    description: '统一接入全球主流云端模型，支持 /models 动态发现',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'openai/gpt-4.1-mini',
    suggestedModels: [
      'openai/gpt-4.1-mini',
      'anthropic/claude-sonnet-4.5',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat',
    ],
    defaultExtraHeaders: {
      'HTTP-Referer': 'https://github.com/baicai99/ilovelie',
      'X-Title': 'ilovelie VS Code Extension',
    },
  },
  {
    id: 'groq',
    name: 'Groq (极速推理)',
    description: '低延迟开源模型推理 API',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    authType: 'bearer',
    requiresApiKey: true,
    defaultModel: 'llama-3.3-70b-versatile',
    suggestedModels: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'llama-3.1-8b-instant'],
  },
  {
    id: 'azure-openai',
    name: 'Azure OpenAI',
    description: '企业级 Azure OpenAI Deployment（api-key + api-version）',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://YOUR-RESOURCE.openai.azure.com',
    authType: 'azure-api-key',
    requiresApiKey: true,
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    defaultAzureApiVersion: '2024-10-21',
  },
  {
    id: 'ollama',
    name: 'Ollama (本地离线模型)',
    description: '免 API Key、代码不出本机，自动从 /api/tags 发现已拉取模型',
    protocol: 'ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    authType: 'none',
    requiresApiKey: false,
    defaultModel: 'qwen2.5-coder:7b',
    suggestedModels: ['qwen2.5-coder:7b', 'llama3.2:latest', 'deepseek-r1:8b'],
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (本地服务)',
    description: '本地 OpenAI 兼容服务端点，免 API Key',
    protocol: 'openai-chat',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    authType: 'none',
    requiresApiKey: false,
    defaultModel: 'local-model',
    suggestedModels: ['local-model'],
  },
  {
    id: 'custom',
    name: '自定义兼容服务商 / 代理',
    description: '支持任意自定义 BaseURL、协议族与模型 ID（含中转代理、vLLM、OneAPI 等）',
    protocol: 'openai-chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    requiresApiKey: false,
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini'],
  },
];

export function getPresetById(presetId: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === presetId);
}

export function createDefaultBuiltinProfiles(): AIProfile[] {
  return [
    {
      id: 'vscode-lm-default',
      name: 'VS Code 内置模型 (免 Key)',
      presetId: 'vscode-lm',
      protocol: 'vscode-lm',
      baseUrl: 'vscode://lm',
      modelId: 'auto',
      authType: 'none',
      structuredMode: 'prompt-json',
      isBuiltin: true,
    },
    {
      id: 'ollama-local-default',
      name: 'Ollama 本地模型 (免 Key)',
      presetId: 'ollama',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelId: 'qwen2.5-coder:7b',
      authType: 'none',
      structuredMode: 'json-schema',
      isBuiltin: true,
    },
  ];
}
