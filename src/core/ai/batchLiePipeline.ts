import { AIError } from './errors.js';
import { parseLieBatchOutput } from './outputParser.js';
import { buildSystemPrompt, buildUserPayload, LIE_BATCH_JSON_SCHEMA } from './promptBuilder.js';
import { AdaptiveRateLimiter } from './rateLimiter.js';
import type {
  BatchCommentItem,
  BatchLieRequest,
  BatchLieResult,
  IProtocolAdapter,
  ResolvedAIProfile,
} from './types.js';

const MAX_CHUNK_CHAR_BUDGET = 4_800;
const SINGLE_LONG_COMMENT_THRESHOLD = 1_200;

/**
 * Partitions comments into bounded chunks by count and character budget.
 * Very long multiline comments (e.g. huge JSDoc blocks) get isolated into their own chunk.
 */
export function partitionCommentChunks(
  items: readonly BatchCommentItem[],
  maxChunkSize: number
): BatchCommentItem[][] {
  const limit = Math.max(1, Math.min(50, Math.floor(maxChunkSize)));
  const chunks: BatchCommentItem[][] = [];
  let current: BatchCommentItem[] = [];
  let currentChars = 0;

  for (const item of items) {
    const weight = item.text.length + 40;
    if (item.text.length >= SINGLE_LONG_COMMENT_THRESHOLD) {
      if (current.length > 0) {
        chunks.push(current);
        current = [];
        currentChars = 0;
      }
      chunks.push([item]);
      continue;
    }

    if (current.length >= limit || (current.length > 0 && currentChars + weight > MAX_CHUNK_CHAR_BUDGET)) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }

    current.push(item);
    currentChars += weight;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

/**
 * Orchestrates batch AI lie generation with:
 * - Smart chunking by count & token/char budget
 * - Structured JSON contract + fault-tolerant parsing
 * - Fast-fail on fatal errors (401/402/403/404/400/cancelled) — ZERO request storms!
 * - Partial recovery: keeps all valid parsed items and retries ONLY missing IDs
 * - Full AbortSignal cancellation propagation & AIMD rate limiting
 */
export async function executeBatchLiePipeline(
  adapter: IProtocolAdapter,
  profile: ResolvedAIProfile,
  request: BatchLieRequest,
  signal: AbortSignal
): Promise<BatchLieResult> {
  if (signal.aborted) {
    throw new AIError('cancelled', '任务已取消');
  }
  if (request.items.length === 0) {
    return { liesById: new Map(), failedIds: [], modelUsed: profile.modelId };
  }

  const systemPrompt = buildSystemPrompt(
    request.style,
    request.outputLanguage,
    request.customSystemPrompt
  );
  const chunks = partitionCommentChunks(request.items, request.chunkSize);
  const limiter = new AdaptiveRateLimiter(request.maxConcurrency);

  const liesById = new Map<number, string>();
  const missingItems: BatchCommentItem[] = [];
  let modelUsed = profile.modelId;
  let completedCount = 0;
  let fatalError: AIError | undefined;

  // Linked controller so any fatal error in one concurrent chunk immediately cancels sibling chunks
  const batchController = new AbortController();
  const onOuterAbort = () => batchController.abort();
  signal.addEventListener('abort', onOuterAbort, { once: true });

  const recordFatal = (err: AIError): void => {
    if (!fatalError || (fatalError.code === 'cancelled' && err.code !== 'cancelled')) {
      fatalError = err;
    }
    batchController.abort();
  };

  const runChunk = async (chunk: readonly BatchCommentItem[]) => {
    if (fatalError || batchController.signal.aborted) {
      return;
    }
    const maxOutputTokens = Math.min(4096, Math.max(256, chunk.length * 100 + 200));
    const userPrompt = buildUserPayload(request.languageId, chunk);

    try {
      const raw = await limiter.run(
        async () => {
          if (fatalError || batchController.signal.aborted) {
            throw fatalError ?? new AIError('cancelled', '任务已取消');
          }
          try {
            return await adapter.generateRaw(
              profile,
              {
                systemPrompt,
                userPrompt,
                jsonSchema: LIE_BATCH_JSON_SCHEMA,
                maxOutputTokens,
                temperature: 0.8,
                expectJson: true,
              },
              batchController.signal
            );
          } catch (innerErr) {
            if (innerErr instanceof AIError && innerErr.isFatal) {
              recordFatal(innerErr);
            }
            throw innerErr;
          }
        },
        batchController.signal
      );

      modelUsed = raw.modelUsed || modelUsed;
      const parsed = parseLieBatchOutput(raw.text, chunk);
      for (const item of chunk) {
        const lie = parsed.get(item.id);
        if (lie) {
          liesById.set(item.id, lie);
          completedCount++;
        } else {
          missingItems.push(item);
        }
      }
      request.onProgress?.(completedCount, request.items.length);
    } catch (err) {
      if (err instanceof AIError && err.isFatal) {
        recordFatal(err);
        return;
      }
      if (signal.aborted) {
        recordFatal(new AIError('cancelled', '任务已取消'));
        return;
      }
      // Non-fatal chunk error (e.g. parse error or transient exhaustion): queue for targeted recovery
      for (const item of chunk) {
        missingItems.push(item);
      }
    }
  };

  try {
    await Promise.allSettled(chunks.map((chunk) => runChunk(chunk)));

    if (fatalError) {
      throw fatalError;
    }

    // Targeted recovery ONLY for missing IDs (never re-runs already succeeded items)
    // Only recover if chunk size was > 1 (or parse missed some entries), capped to avoid runaway loops
    if (missingItems.length > 0 && !signal.aborted) {
      const recoveryChunks =
        missingItems.length <= 4
          ? missingItems.map((m) => [m])
          : partitionCommentChunks(missingItems, Math.max(1, Math.min(5, Math.ceil(request.chunkSize / 4))));

      const stillMissing: BatchCommentItem[] = [];
      for (const rChunk of recoveryChunks) {
        if (signal.aborted) {
          throw new AIError('cancelled', '任务已取消');
        }
        try {
          const raw = await limiter.run(
            () =>
              adapter.generateRaw(
                profile,
                {
                  systemPrompt,
                  userPrompt: buildUserPayload(request.languageId, rChunk),
                  jsonSchema: LIE_BATCH_JSON_SCHEMA,
                  maxOutputTokens: Math.max(256, rChunk.length * 120 + 160),
                  temperature: 0.7,
                  expectJson: true,
                },
                signal
              ),
            signal
          );
          modelUsed = raw.modelUsed || modelUsed;
          const parsed = parseLieBatchOutput(raw.text, rChunk);
          for (const item of rChunk) {
            const lie = parsed.get(item.id);
            if (lie) {
              liesById.set(item.id, lie);
              completedCount++;
            } else {
              stillMissing.push(item);
            }
          }
          request.onProgress?.(completedCount, request.items.length);
        } catch (err) {
          if (err instanceof AIError && err.isFatal) {
            throw err;
          }
          stillMissing.push(...rChunk);
        }
      }

      return {
        liesById,
        failedIds: stillMissing.map((i) => i.id),
        modelUsed,
      };
    }

    return {
      liesById,
      failedIds: [],
      modelUsed,
    };
  } finally {
    signal.removeEventListener('abort', onOuterAbort);
  }
}
