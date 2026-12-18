export type AIErrorCode =
  | 'auth'
  | 'quota'
  | 'permission'
  | 'model_not_found'
  | 'bad_request'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'server'
  | 'cancelled'
  | 'parse'
  | 'unsupported';

const FATAL_CODES = new Set<AIErrorCode>([
  'auth',
  'quota',
  'permission',
  'model_not_found',
  'bad_request',
  'cancelled',
  'unsupported',
]);

const RETRYABLE_CODES = new Set<AIErrorCode>(['rate_limit', 'timeout', 'network', 'server']);

export class AIError extends Error {
  readonly code: AIErrorCode;
  readonly statusCode?: number;
  readonly retryAfterMs?: number;

  constructor(
    code: AIErrorCode,
    message: string,
    options?: { statusCode?: number; retryAfterMs?: number; cause?: unknown }
  ) {
    super(redactSecrets(message), options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AIError';
    this.code = code;
    this.statusCode = options?.statusCode;
    this.retryAfterMs = options?.retryAfterMs;
  }

  get isFatal(): boolean {
    return FATAL_CODES.has(this.code);
  }

  get isRetryable(): boolean {
    return RETRYABLE_CODES.has(this.code);
  }
}

export function redactSecrets(input: string): string {
  return input
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function maskApiKey(apiKey: string | undefined): string {
  if (!apiKey) {
    return '';
  }
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) {
    return '••••••';
  }
  const prefix = trimmed.slice(0, Math.min(4, trimmed.length - 4));
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const numeric = Number(headerValue.trim());
  if (!Number.isNaN(numeric) && numeric >= 0) {
    return Math.min(numeric * 1000, 60_000);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) {
      return Math.min(diff, 60_000);
    }
  }
  return undefined;
}

export function classifyHttpError(
  status: number,
  bodyText: string,
  retryAfterHeader?: string | null
): AIError {
  const snippet = redactSecrets(bodyText).slice(0, 300).trim();
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);

  if (status === 401) {
    return new AIError('auth', `鉴权失败 (HTTP 401)，请检查 API Key 是否有效。${snippet}`, {
      statusCode: status,
    });
  }
  if (status === 402) {
    return new AIError('quota', `账户余额或额度不足 (HTTP 402)。${snippet}`, {
      statusCode: status,
    });
  }
  if (status === 403) {
    return new AIError('permission', `无权访问该模型或端点 (HTTP 403)。${snippet}`, {
      statusCode: status,
    });
  }
  if (status === 404) {
    return new AIError('model_not_found', `端点或模型不存在 (HTTP 404)。${snippet}`, {
      statusCode: status,
    });
  }
  if (status === 429) {
    return new AIError('rate_limit', `触发速率限制 (HTTP 429)。${snippet}`, {
      statusCode: status,
      retryAfterMs,
    });
  }
  if (status === 408) {
    return new AIError('timeout', `请求超时 (HTTP 408)。${snippet}`, { statusCode: status });
  }
  if (status >= 400 && status < 500) {
    return new AIError('bad_request', `请求参数错误 (HTTP ${status})。${snippet}`, {
      statusCode: status,
    });
  }
  return new AIError('server', `服务端错误 (HTTP ${status})。${snippet}`, {
    statusCode: status,
    retryAfterMs,
  });
}

export interface UrlValidationResult {
  readonly valid: boolean;
  readonly isRemoteHttp: boolean;
  readonly reason?: string;
}

export function validateBaseUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, isRemoteHttp: false, reason: 'Base URL 不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, isRemoteHttp: false, reason: 'Base URL 格式无效' };
  }
  if (parsed.protocol === 'https:') {
    return { valid: true, isRemoteHttp: false };
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    return { valid: true, isRemoteHttp: !isLoopback };
  }
  return { valid: false, isRemoteHttp: false, reason: `不支持的协议: ${parsed.protocol}` };
}
