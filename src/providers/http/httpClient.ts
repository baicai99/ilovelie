import { AIError, classifyHttpError } from '../../core/ai/errors.js';

export type FetchFn = typeof globalThis.fetch;

export interface HttpJsonRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers?: Record<string, string>;
  readonly body?: unknown;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly signal?: AbortSignal;
}

export interface HttpJsonResponse<T> {
  readonly status: number;
  readonly data: T;
  readonly latencyMs: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AIError('cancelled', '请求已取消'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AIError('cancelled', '请求已取消'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class HttpClient {
  private readonly fetchImpl: FetchFn;
  private readonly defaultTimeoutMs: number;
  private readonly baseRetryDelayMs: number;

  constructor(options?: {
    fetchImpl?: FetchFn;
    defaultTimeoutMs?: number;
    baseRetryDelayMs?: number;
  }) {
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 45_000;
    this.baseRetryDelayMs = options?.baseRetryDelayMs ?? 600;
  }

  async requestJson<T>(req: HttpJsonRequest): Promise<HttpJsonResponse<T>> {
    const maxRetries = req.maxRetries ?? 2;
    const timeoutMs = req.timeoutMs ?? this.defaultTimeoutMs;
    const startedAt = Date.now();

    let lastError: AIError | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (req.signal?.aborted) {
        throw new AIError('cancelled', '请求已取消');
      }

      const timeoutController = new AbortController();
      let timedOut = false;

      const onParentAbort = () => timeoutController.abort();
      req.signal?.addEventListener('abort', onParentAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, timeoutMs);

      try {
        const headers: Record<string, string> = {
          Accept: 'application/json',
          ...req.headers,
        };
        const init: RequestInit = {
          method: req.method,
          headers,
          signal: timeoutController.signal,
        };
        if (req.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(req.body);
        }

        const response = await this.fetchImpl(req.url, init);
        const rawBody = await response.text();

        if (!response.ok) {
          const retryAfter = response.headers.get('retry-after');
          const err = classifyHttpError(response.status, rawBody, retryAfter);
          if (err.isFatal || attempt >= maxRetries) {
            throw err;
          }
          lastError = err;
          const backoff =
            err.retryAfterMs ??
            this.baseRetryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
          await sleep(backoff, req.signal);
          continue;
        }

        let data: T;
        try {
          data = JSON.parse(rawBody) as T;
        } catch (parseErr) {
          throw new AIError('parse', `响应不是合法 JSON: ${rawBody.slice(0, 160)}`, {
            statusCode: response.status,
            cause: parseErr,
          });
        }

        return {
          status: response.status,
          data,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        if (err instanceof AIError) {
          if (err.isFatal || !err.isRetryable || attempt >= maxRetries) {
            throw err;
          }
          lastError = err;
        } else if (req.signal?.aborted) {
          throw new AIError('cancelled', '请求已取消', { cause: err });
        } else if (timedOut) {
          const timeoutErr = new AIError('timeout', `请求超时（>${timeoutMs}ms）`, { cause: err });
          if (attempt >= maxRetries) {
            throw timeoutErr;
          }
          lastError = timeoutErr;
        } else {
          const message = err instanceof Error ? err.message : String(err);
          const netErr = new AIError('network', `网络请求失败: ${message}`, { cause: err });
          if (attempt >= maxRetries) {
            throw netErr;
          }
          lastError = netErr;
        }

        const backoff =
          lastError.retryAfterMs ??
          this.baseRetryDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
        await sleep(backoff, req.signal);
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onParentAbort);
      }
    }

    throw lastError ?? new AIError('network', '未知网络错误');
  }
}
