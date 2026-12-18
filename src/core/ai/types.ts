export type ProtocolId =
  | 'vscode-lm'
  | 'openai-responses'
  | 'openai-chat'
  | 'anthropic'
  | 'gemini'
  | 'ollama';

export type LieStyle =
  | 'plausible-tech'
  | 'cross-domain'
  | 'academic'
  | 'humorous'
  | 'custom';

export type OutputLanguage = 'auto' | 'zh-CN' | 'en';

export type AuthType = 'none' | 'bearer' | 'x-api-key' | 'x-goog-api-key' | 'azure-api-key';

export type StructuredMode = 'auto' | 'json-schema' | 'json-object' | 'prompt-json';

/**
 * Non-sensitive profile metadata stored in extension globalState / settings.
 * API keys are NEVER stored in AIProfile; they live strictly in ISecretStore (SecretStorage).
 */
export interface AIProfile {
  readonly id: string;
  readonly name: string;
  readonly presetId: string;
  readonly protocol: ProtocolId;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly authType: AuthType;
  readonly azureApiVersion?: string;
  readonly structuredMode?: StructuredMode;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly isBuiltin?: boolean;
}

/**
 * Runtime-hydrated profile including secret credentials fetched from SecretStorage.
 */
export interface ResolvedAIProfile extends AIProfile {
  readonly apiKey?: string;
}

export interface ModelInfo {
  readonly id: string;
  readonly name: string;
  readonly maxInputTokens?: number;
  readonly maxOutputTokens?: number;
}

export interface ConnectionTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly modelUsed?: string;
  readonly message: string;
}

export interface ProtocolGenerateRequest {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly jsonSchema?: Readonly<Record<string, unknown>>;
  readonly maxOutputTokens: number;
  readonly temperature?: number;
  readonly expectJson: boolean;
}

export interface ProtocolRawResponse {
  readonly text: string;
  readonly modelUsed: string;
  readonly latencyMs: number;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
  };
}

export interface IProtocolAdapter {
  readonly protocol: ProtocolId;
  listModels(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ModelInfo[]>;
  testConnection(profile: ResolvedAIProfile, signal: AbortSignal): Promise<ConnectionTestResult>;
  generateRaw(
    profile: ResolvedAIProfile,
    request: ProtocolGenerateRequest,
    signal: AbortSignal
  ): Promise<ProtocolRawResponse>;
}

export interface BatchCommentItem {
  readonly id: number;
  readonly kind: string;
  readonly multiline: boolean;
  readonly text: string;
}

export interface BatchLieRequest {
  readonly languageId: string;
  readonly style: LieStyle;
  readonly outputLanguage: OutputLanguage;
  readonly customSystemPrompt?: string;
  readonly items: readonly BatchCommentItem[];
  readonly chunkSize: number;
  readonly maxConcurrency: number;
  readonly onProgress?: (completed: number, total: number) => void;
}

export interface BatchLieResult {
  readonly liesById: ReadonlyMap<number, string>;
  readonly failedIds: readonly number[];
  readonly modelUsed: string;
}
