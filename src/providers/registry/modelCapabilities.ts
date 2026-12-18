import type { ProtocolId, StructuredMode } from '../../core/ai/types.js';

export interface ModelCapabilities {
  readonly isReasoningModel: boolean;
  readonly supportsTemperature: boolean;
  readonly tokenParamName: 'max_tokens' | 'max_completion_tokens' | 'max_output_tokens';
  readonly defaultStructuredMode: Exclude<StructuredMode, 'auto'>;
  readonly isGeminiThinkingModel: boolean;
  readonly isDeepSeekReasoner: boolean;
}

const OPENAI_REASONING_RE = /(^|\/)(o1|o3|o4|gpt-5)([-.\w]*)$/i;
const DEEPSEEK_REASONER_RE = /deepseek-reasoner|deepseek-r1/i;
const GEMINI_THINKING_RE = /gemini-2\.5|gemini-3|thinking/i;
const JSON_SCHEMA_SUPPORTED_OPENAI_RE =
  /(^|\/)(gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|grok-3|grok-4)/i;

export function detectModelCapabilities(
  modelId: string,
  protocol: ProtocolId,
  baseUrl = ''
): ModelCapabilities {
  const normalized = modelId.trim().toLowerCase();
  const isOpenAiReasoning = OPENAI_REASONING_RE.test(normalized);
  const isDeepSeekReasoner = DEEPSEEK_REASONER_RE.test(normalized);
  const isGeminiThinkingModel = GEMINI_THINKING_RE.test(normalized);
  const isReasoningModel = isOpenAiReasoning || isDeepSeekReasoner;

  if (protocol === 'openai-responses') {
    return {
      isReasoningModel,
      supportsTemperature: !isReasoningModel,
      tokenParamName: 'max_output_tokens',
      defaultStructuredMode: 'json-schema',
      isGeminiThinkingModel: false,
      isDeepSeekReasoner: false,
    };
  }

  if (protocol === 'anthropic') {
    return {
      isReasoningModel: false,
      supportsTemperature: true,
      tokenParamName: 'max_tokens',
      defaultStructuredMode: 'json-schema', // Implemented via Forced Tool Use
      isGeminiThinkingModel: false,
      isDeepSeekReasoner: false,
    };
  }

  if (protocol === 'gemini') {
    return {
      isReasoningModel: isGeminiThinkingModel,
      supportsTemperature: true,
      tokenParamName: 'max_output_tokens',
      defaultStructuredMode: 'json-schema',
      isGeminiThinkingModel,
      isDeepSeekReasoner: false,
    };
  }

  if (protocol === 'ollama') {
    return {
      isReasoningModel: isDeepSeekReasoner,
      supportsTemperature: true,
      tokenParamName: 'max_tokens',
      defaultStructuredMode: 'json-schema',
      isGeminiThinkingModel: false,
      isDeepSeekReasoner,
    };
  }

  if (protocol === 'vscode-lm') {
    return {
      isReasoningModel: false,
      supportsTemperature: false,
      tokenParamName: 'max_tokens',
      defaultStructuredMode: 'prompt-json',
      isGeminiThinkingModel: false,
      isDeepSeekReasoner: false,
    };
  }

  // openai-chat (OpenAI, DeepSeek, Qwen, GLM, Kimi, Grok, OpenRouter, Azure, LM Studio, custom)
  const isOfficialOpenAi = baseUrl.includes('api.openai.com');
  const tokenParamName =
    isOpenAiReasoning || isOfficialOpenAi ? 'max_completion_tokens' : 'max_tokens';

  let defaultStructuredMode: Exclude<StructuredMode, 'auto'> = 'json-object';
  if (isDeepSeekReasoner) {
    defaultStructuredMode = 'prompt-json';
  } else if (JSON_SCHEMA_SUPPORTED_OPENAI_RE.test(normalized)) {
    defaultStructuredMode = 'json-schema';
  }

  return {
    isReasoningModel,
    supportsTemperature: !isReasoningModel,
    tokenParamName,
    defaultStructuredMode,
    isGeminiThinkingModel: false,
    isDeepSeekReasoner,
  };
}
