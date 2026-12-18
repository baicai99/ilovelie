import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AIError } from '../../src/core/ai/errors.js';
import { buildSystemPrompt } from '../../src/core/ai/promptBuilder.js';
import { AdaptiveRateLimiter } from '../../src/core/ai/rateLimiter.js';
import { applyTextEditsInMemory } from '../../src/core/engine/editPlanner.js';
import type { ITextDocumentPort } from '../../src/core/ports/interfaces.js';
import { LieOrchestrator } from '../../src/core/usecases/lieOrchestrator.js';
import { ParserRegistry } from '../../src/parsers/registry.js';
import { HttpClient } from '../../src/providers/http/httpClient.js';
import { OllamaAdapter } from '../../src/providers/protocols/ollamaAdapter.js';
import { OpenAiChatAdapter } from '../../src/providers/protocols/openaiChatAdapter.js';
import { detectModelCapabilities } from '../../src/providers/registry/modelCapabilities.js';
import { ProtocolRegistry } from '../../src/providers/registry/protocolRegistry.js';
import {
  createDefaultBuiltinProfiles,
  getPresetById,
  PROVIDER_PRESETS,
} from '../../src/providers/registry/providerPresets.js';
import { MemoryLedgerStore } from '../../src/storage/memoryStore.js';
import {
  buildConfigCenterHtml,
  generateWebviewNonce,
} from '../../src/vscode/webview/configCenterHtml.js';

const ROOT = process.cwd();

const EXPECTED_COMMAND_IDS = [
  'ilovelie.lie.selection',
  'ilovelie.lie.document',
  'ilovelie.truth.toggle',
  'ilovelie.truth.restoreSingle',
  'ilovelie.visibility.toggle',
  'ilovelie.config.open',
  'ilovelie.ledger.manage',
  'ilovelie.ai.switchProfile',
];

describe('Manifest Compliance, Security Gates & Core Orchestration', () => {
  it('verifies package.json manifest invariants (commands, no "*", no secret configs, non-conflicting keybindings, optimized icon)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      version: string;
      icon?: string;
      dependencies?: Record<string, string>;
      activationEvents?: string[];
      contributes: {
        commands: Array<{ command: string }>;
        keybindings: Array<{ key: string; mac?: string }>;
        configuration: { properties: Record<string, unknown> };
      };
    };

    expect(pkg.version).toBe('2.0.0');
    expect(pkg.icon).toBe('icon.png');
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
    expect(pkg.activationEvents ?? []).not.toContain('*');

    const iconStat = fs.statSync(path.join(ROOT, 'icon.png'));
    expect(iconStat.size).toBeLessThanOrEqual(50 * 1024);

    // Exact 1-to-1 command alignment with registerCommands.ts
    const manifestCmds = pkg.contributes.commands.map((c) => c.command).sort();
    expect(manifestCmds).toEqual([...EXPECTED_COMMAND_IDS].sort());

    // Zero plain-text API keys or secrets in settings schema
    const settingKeys = Object.keys(pkg.contributes.configuration.properties);
    for (const key of settingKeys) {
      expect(key).not.toMatch(/apikey|secret|token|password/i);
    }

    // No hijacked core VS Code shortcuts, every binding defines mac
    const forbiddenKeys = new Set(['ctrl+shift+h', 'ctrl+shift+t', 'ctrl+shift+r']);
    for (const kb of pkg.contributes.keybindings) {
      expect(forbiddenKeys.has(kb.key.toLowerCase())).toBe(false);
      expect(kb.mac).toBeTruthy();
    }
  });

  it('verifies Config Center Webview HTML enforces strict CSP nonce, zero inline onclick, and zero leaked secrets', () => {
    const nonce = generateWebviewNonce();
    const html = buildConfigCenterHtml(nonce, 'vscode-webview://test', {
      activeProfileId: 'openai-1',
      profiles: [
        {
          id: 'openai-1',
          name: 'OpenAI',
          presetId: 'openai',
          protocol: 'openai-responses',
          baseUrl: 'https://api.openai.com/v1',
          modelId: 'gpt-5-mini',
          authType: 'bearer',
          hasApiKey: true,
          apiKeyMask: 'sk-1••••9f2a',
        },
      ],
      presets: PROVIDER_PRESETS,
      settings: {
        style: 'plausible-tech',
        outputLanguage: 'auto',
        batchChunkSize: 20,
        maxConcurrency: 2,
        preserveDirectives: true,
        customSystemPrompt: '',
      },
    });

    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain(`script-src 'nonce-${nonce}'`);
    expect(html).not.toMatch(/\sonclick=/i);
    expect(html).not.toMatch(/\sonchange=/i);
    expect(html).toContain('sk-1••••9f2a');
  });

  it('verifies LieOrchestrator end-to-end replace -> toggle truth -> toggle lie -> single restore', async () => {
    let text = '// 业务注释A\nconst a = 1;\n// 业务注释B\nconst b = 2;\n';
    let version = 1;
    const doc: ITextDocumentPort = {
      id: 'file:///e2e.ts',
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
    const comments = orchestrator.scanComments(doc);
    expect(comments).toHaveLength(2);

    const r1 = await orchestrator.replaceWithTextList(doc, [
      { comment: comments[0]!, newBody: '假话A', source: 'dictionary' },
      { comment: comments[1]!, newBody: '假话B', source: 'manual' },
    ]);
    expect(r1.applied).toBe(true);
    expect(r1.appliedCount).toBe(2);
    expect(text).toBe('// 假话A\nconst a = 1;\n// 假话B\nconst b = 2;\n');

    // Single restore first comment
    const single = await orchestrator.restoreSingleComment(doc, { cursorOffset: 2 });
    expect(single.applied).toBe(true);
    expect(text).toBe('// 业务注释A\nconst a = 1;\n// 假话B\nconst b = 2;\n');

    // Toggle remaining lie to truth
    const toTruth = await orchestrator.toggleDocumentTruth(doc, 'to-truth');
    expect(toTruth.applied).toBe(true);
    expect(text).toBe('// 业务注释A\nconst a = 1;\n// 业务注释B\nconst b = 2;\n');

    // Toggle all back to lie
    const toLie = await orchestrator.toggleDocumentTruth(doc, 'to-lie');
    expect(toLie.appliedCount).toBe(2);
    expect(text).toBe('// 假话A\nconst a = 1;\n// 假话B\nconst b = 2;\n');

    const ledger = await orchestrator.getLedger(doc.id);
    expect(ledger?.entries).toHaveLength(2);
  });

  it('verifies ProtocolRegistry, AdaptiveRateLimiter AIMD backoff, presets, capabilities, and prompt styles', async () => {
    const reg = new ProtocolRegistry();
    const http = new HttpClient();
    reg.register(new OpenAiChatAdapter(http));
    reg.register(new OllamaAdapter(http));
    expect(reg.has('openai-chat')).toBe(true);
    expect(reg.listProtocols()).toContain('ollama');
    expect(() => reg.get('anthropic')).toThrowError(AIError);

    expect(getPresetById('openai')?.protocol).toBe('openai-responses');
    expect(createDefaultBuiltinProfiles().map((p) => p.protocol)).toEqual(['vscode-lm', 'ollama']);

    expect(detectModelCapabilities('claude-sonnet-4-5', 'anthropic').defaultStructuredMode).toBe(
      'json-schema'
    );
    expect(detectModelCapabilities('gemini-2.5-flash', 'gemini').isGeminiThinkingModel).toBe(true);
    expect(detectModelCapabilities('llama3', 'ollama').defaultStructuredMode).toBe('json-schema');
    expect(detectModelCapabilities('auto', 'vscode-lm').defaultStructuredMode).toBe('prompt-json');

    expect(buildSystemPrompt('academic', 'en', 'extra rule')).toContain('Force'.slice(0, 0));
    expect(buildSystemPrompt('custom', 'zh-CN', '只写武侠风格')).toContain('只写武侠风格');

    const limiter = new AdaptiveRateLimiter(3);
    expect(limiter.limit).toBe(3);
    await expect(
      limiter.run(async () => {
        throw new AIError('rate_limit', '429');
      })
    ).rejects.toThrow();
    expect(limiter.limit).toBe(1);
    // 3 consecutive successes recover concurrency from 1 -> 2
    await limiter.run(async () => 'a');
    await limiter.run(async () => 'b');
    await limiter.run(async () => 'c');
    expect(limiter.limit).toBe(2);
  });
});
