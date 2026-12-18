import { describe, expect, it, vi } from 'vitest';
import { executeBatchLiePipeline, partitionCommentChunks } from '../../src/core/ai/batchLiePipeline.js';
import { AIError } from '../../src/core/ai/errors.js';
import type {
  BatchCommentItem,
  IProtocolAdapter,
  ProtocolGenerateRequest,
  ResolvedAIProfile,
} from '../../src/core/ai/types.js';
import { applyTextEditsInMemory } from '../../src/core/engine/editPlanner.js';
import type { ITextDocumentPort } from '../../src/core/ports/interfaces.js';
import { LieOrchestrator } from '../../src/core/usecases/lieOrchestrator.js';
import { ParserRegistry } from '../../src/parsers/registry.js';
import { MemoryLedgerStore } from '../../src/storage/memoryStore.js';

const testProfile: ResolvedAIProfile = {
  id: 'p1',
  name: 'Test',
  presetId: 'openai',
  protocol: 'openai-chat',
  baseUrl: 'https://api.openai.com/v1',
  modelId: 'gpt-4.1-mini',
  authType: 'bearer',
  apiKey: 'sk-test-1234567890',
};

describe('BatchLiePipeline & LieOrchestrator', () => {
  it('partitions chunks cleanly and isolates huge multiline comments', () => {
    const items: BatchCommentItem[] = [
      { id: 0, kind: 'line', multiline: false, text: 'a' },
      { id: 1, kind: 'line', multiline: false, text: 'b' },
      { id: 2, kind: 'doc', multiline: true, text: 'x'.repeat(1500) },
      { id: 3, kind: 'line', multiline: false, text: 'c' },
    ];
    const chunks = partitionCommentChunks(items, 20);
    expect(chunks.map((c) => c.map((x) => x.id))).toEqual([[0, 1], [2], [3]]);
  });

  it('fast-fails immediately on 401 auth error without single-item fallback storm', async () => {
    const generateRaw = vi.fn(async () => {
      throw new AIError('auth', 'Invalid API key', { statusCode: 401 });
    });
    const adapter: IProtocolAdapter = {
      protocol: 'openai-chat',
      listModels: async () => [],
      testConnection: async () => ({ ok: false, latencyMs: 1, message: 'fail' }),
      generateRaw,
    };

    const items = Array.from({ length: 10 }, (_, id) => ({
      id,
      kind: 'line',
      multiline: false,
      text: `comment ${id}`,
    }));

    await expect(
      executeBatchLiePipeline(
        adapter,
        testProfile,
        {
          languageId: 'typescript',
          style: 'plausible-tech',
          outputLanguage: 'zh-CN',
          items,
          chunkSize: 5,
          maxConcurrency: 1,
        },
        new AbortController().signal
      )
    ).rejects.toMatchObject({ code: 'auth' });

    // Only 1 chunk attempted, then fast-failed; NEVER fell back to 10 single calls!
    expect(generateRaw).toHaveBeenCalledTimes(1);
  });

  it('preserves valid items in partial response and recovers ONLY missing IDs', async () => {
    const seenPayloads: string[] = [];
    const adapter: IProtocolAdapter = {
      protocol: 'openai-chat',
      listModels: async () => [],
      testConnection: async () => ({ ok: true, latencyMs: 1, message: 'ok' }),
      generateRaw: async (_profile, req: ProtocolGenerateRequest) => {
        seenPayloads.push(req.userPrompt);
        if (seenPayloads.length === 1) {
          // Omit id 2 intentionally
          return {
            text: JSON.stringify({
              items: [
                { id: 0, lie: '假话零' },
                { id: 1, lie: '假话一' },
              ],
            }),
            modelUsed: 'gpt-4.1-mini',
            latencyMs: 10,
          };
        }
        return {
          text: JSON.stringify({ items: [{ id: 2, lie: '精准补齐假话二' }] }),
          modelUsed: 'gpt-4.1-mini',
          latencyMs: 8,
        };
      },
    };

    const result = await executeBatchLiePipeline(
      adapter,
      testProfile,
      {
        languageId: 'typescript',
        style: 'plausible-tech',
        outputLanguage: 'zh-CN',
        items: [
          { id: 0, kind: 'line', multiline: false, text: 'zero' },
          { id: 1, kind: 'line', multiline: false, text: 'one' },
          { id: 2, kind: 'line', multiline: false, text: 'two' },
        ],
        chunkSize: 20,
        maxConcurrency: 2,
      },
      new AbortController().signal
    );

    expect(seenPayloads).toHaveLength(2);
    // Recovery payload MUST only contain id 2, not 0 or 1
    expect(seenPayloads[1]).toContain('"id":2');
    expect(seenPayloads[1]).not.toContain('"id":0');
    expect(result.liesById.get(0)).toBe('假话零');
    expect(result.liesById.get(1)).toBe('假话一');
    expect(result.liesById.get(2)).toBe('精准补齐假话二');
    expect(result.failedIds).toEqual([]);
  });

  it('aborts immediately when CancellationToken / AbortSignal triggers', async () => {
    const controller = new AbortController();
    controller.abort();

    const adapter: IProtocolAdapter = {
      protocol: 'openai-chat',
      listModels: async () => [],
      testConnection: async () => ({ ok: true, latencyMs: 1, message: 'ok' }),
      generateRaw: async () => ({ text: '{}', modelUsed: 'm', latencyMs: 1 }),
    };

    await expect(
      executeBatchLiePipeline(
        adapter,
        testProfile,
        {
          languageId: 'typescript',
          style: 'plausible-tech',
          outputLanguage: 'zh-CN',
          items: [{ id: 0, kind: 'line', multiline: false, text: 'a' }],
          chunkSize: 10,
          maxConcurrency: 2,
        },
        controller.signal
      )
    ).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('LieOrchestrator rejects stale AI edits when document version mutates mid-flight', async () => {
    let text = '// 原始业务注释\nconst a = 1;\n';
    let version = 1;

    const doc: ITextDocumentPort = {
      id: 'file:///race.ts',
      languageId: 'typescript',
      get version() {
        return version;
      },
      eol: '\n',
      getText: () => text,
      applyEdits: async (expectedVersion, edits) => {
        if (expectedVersion !== version) {
          return false;
        }
        text = applyTextEditsInMemory(text, edits);
        version++;
        return true;
      },
    };

    const orchestrator = new LieOrchestrator(new ParserRegistry(), new MemoryLedgerStore());
    const targets = orchestrator.scanComments(doc);

    const adapter: IProtocolAdapter = {
      protocol: 'openai-chat',
      listModels: async () => [],
      testConnection: async () => ({ ok: true, latencyMs: 1, message: 'ok' }),
      generateRaw: async () => {
        // Simulate user editing document while waiting for AI response
        text = 'const inserted = 0;\n' + text;
        version++;
        return {
          text: '{"items":[{"id":0,"lie":"迟到的AI假话"}]}',
          modelUsed: 'gpt-4.1-mini',
          latencyMs: 50,
        };
      },
    };

    const res = await orchestrator.replaceWithAI({
      doc,
      targets,
      adapter,
      profile: testProfile,
      style: 'plausible-tech',
      outputLanguage: 'zh-CN',
      chunkSize: 20,
      maxConcurrency: 2,
      signal: new AbortController().signal,
    });

    expect(res.applied).toBe(false);
    expect(res.versionConflict).toBe(true);
    // Document MUST remain uncorrupted
    expect(text).toBe('const inserted = 0;\n// 原始业务注释\nconst a = 1;\n');
  });
});
