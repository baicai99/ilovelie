import { AIError } from './errors.js';

interface Waiter {
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
  readonly cleanup?: () => void;
}

/**
 * FIFO Promise Semaphore with AIMD dynamic concurrency backoff (drops to 1 on 429)
 * and full AbortSignal cancellation support. Zero busy-wait polling.
 */
export class AdaptiveRateLimiter {
  private readonly maxLimit: number;
  private currentLimit: number;
  private activeCount = 0;
  private consecutiveSuccesses = 0;
  private readonly queue: Waiter[] = [];

  constructor(maxConcurrency: number) {
    this.maxLimit = Math.max(1, Math.floor(maxConcurrency));
    this.currentLimit = this.maxLimit;
  }

  get limit(): number {
    return this.currentLimit;
  }

  notifyRateLimited(): void {
    this.currentLimit = 1;
    this.consecutiveSuccesses = 0;
  }

  notifySuccess(): void {
    if (this.currentLimit < this.maxLimit) {
      this.consecutiveSuccesses++;
      if (this.consecutiveSuccesses >= 3) {
        this.currentLimit = Math.min(this.maxLimit, this.currentLimit + 1);
        this.consecutiveSuccesses = 0;
        this.drain();
      }
    }
  }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new AIError('cancelled', '任务已取消');
    }

    await this.acquire(signal);
    try {
      const result = await task();
      this.notifySuccess();
      return result;
    } catch (err) {
      if (err instanceof AIError && err.code === 'rate_limit') {
        this.notifyRateLimited();
      }
      throw err;
    } finally {
      this.activeCount--;
      this.drain();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.activeCount < this.currentLimit) {
      this.activeCount++;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
        }
        reject(new AIError('cancelled', '任务已取消'));
      };

      const waiter: Waiter = {
        resolve: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      };

      if (signal) {
        if (signal.aborted) {
          reject(new AIError('cancelled', '任务已取消'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.queue.push(waiter);
    });
  }

  private drain(): void {
    while (this.activeCount < this.currentLimit && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.activeCount++;
      next.resolve();
    }
  }
}
