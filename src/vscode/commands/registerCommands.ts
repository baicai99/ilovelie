import * as vscode from 'vscode';
import type { LieStyle, OutputLanguage } from '../../core/ai/types.js';
import type { CommentNode } from '../../core/domain/types.js';
import type { ILedgerStore } from '../../core/ports/interfaces.js';
import type { LieOrchestrator } from '../../core/usecases/lieOrchestrator.js';
import { DictionaryLieGenerator } from '../../providers/dictionary/liesDictionary.js';
import type { ProtocolRegistry } from '../../providers/registry/protocolRegistry.js';
import type { ProfileManager } from '../adapters/secretStorageAdapter.js';
import {
  type InternalEditTracker,
  VscodeDocumentAdapter,
} from '../adapters/vscodeDocumentAdapter.js';
import type { LieDecorationAndHoverManager } from '../ui/lieDecorationAndHover.js';
import type { StatusBarController } from '../ui/statusBarController.js';
import type { VisualCommentHider } from '../ui/visualCommentHider.js';
import type { ConfigCenterPanel } from '../webview/configCenterPanel.js';

export const DECLARED_COMMAND_IDS = [
  'ilovelie.lie.selection',
  'ilovelie.lie.document',
  'ilovelie.truth.toggle',
  'ilovelie.truth.restoreSingle',
  'ilovelie.visibility.toggle',
  'ilovelie.config.open',
  'ilovelie.ledger.manage',
  'ilovelie.ai.switchProfile',
] as const;

export interface CommandDeps {
  readonly orchestrator: LieOrchestrator;
  readonly ledgerStore: ILedgerStore;
  readonly profileManager: ProfileManager;
  readonly protocolRegistry: ProtocolRegistry;
  readonly statusBar: StatusBarController;
  readonly decorationManager: LieDecorationAndHoverManager;
  readonly visualHider: VisualCommentHider;
  readonly configPanel: ConfigCenterPanel;
  readonly editTracker: InternalEditTracker;
}

interface CommentQuickPickItem extends vscode.QuickPickItem {
  readonly comment: CommentNode;
}

function readEngineSettings() {
  const cfg = vscode.workspace.getConfiguration('ilovelie');
  return {
    style: cfg.get<LieStyle>('ai.style', 'plausible-tech'),
    outputLanguage: cfg.get<OutputLanguage>('ai.outputLanguage', 'auto'),
    batchChunkSize: cfg.get<number>('ai.batchChunkSize', 20),
    maxConcurrency: cfg.get<number>('ai.maxConcurrency', 2),
    customSystemPrompt: cfg.get<string>('ai.customSystemPrompt', ''),
    preserveDirectives: cfg.get<boolean>('parser.preserveDirectives', true),
    customDict: cfg.get<Record<string, string[]>>('dictionary.customEntries', {}),
  };
}

function findCommentsIntersectingSelection(
  editor: vscode.TextEditor,
  comments: readonly CommentNode[]
): CommentNode[] {
  const doc = editor.document;
  const sel = editor.selection;
  const selStart = doc.offsetAt(sel.start);
  const selEnd = doc.offsetAt(sel.end);

  if (sel.isEmpty) {
    // Cursor inside comment, or on the same line as a comment
    const direct = comments.filter(
      (c) => selStart >= c.span.startOffset && selStart <= c.span.endOffset
    );
    if (direct.length > 0) {
      return direct;
    }
    const cursorLine = sel.active.line;
    return comments.filter(
      (c) => cursorLine >= c.span.start.line && cursorLine <= c.span.end.line
    );
  }

  return comments.filter(
    (c) => c.span.startOffset < selEnd && c.span.endOffset > selStart
  );
}

async function runAIReplacement(
  deps: CommandDeps,
  editor: vscode.TextEditor,
  targets: readonly CommentNode[]
): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage(
      '当前处于受限工作区，已阻止向 AI 发送代码注释。请信任工作区或改用离线字典模式。'
    );
    return;
  }

  const settings = readEngineSettings();
  const profile = await deps.profileManager.resolveProfile();
  const adapter = deps.protocolRegistry.get(profile.protocol);
  const docPort = new VscodeDocumentAdapter(editor.document, deps.editTracker);

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `我爱撒谎 · AI (${profile.modelId}) 正在生成假话`,
      cancellable: true,
    },
    async (progress, token) => {
      const controller = new AbortController();
      const cancelSub = token.onCancellationRequested(() => controller.abort());

      try {
        const result = await deps.orchestrator.replaceWithAI({
          doc: docPort,
          targets,
          adapter,
          profile,
          style: settings.style,
          outputLanguage: settings.outputLanguage,
          customSystemPrompt: settings.customSystemPrompt,
          chunkSize: settings.batchChunkSize,
          maxConcurrency: settings.maxConcurrency,
          signal: controller.signal,
          onProgress: (done, total) => {
            const pct = Math.round((done / Math.max(1, total)) * 100);
            progress.report({ message: `${done}/${total} (${pct}%)` });
          },
        });

        if (result.versionConflict) {
          vscode.window.showWarningMessage(
            'AI 生成期间文档已被修改，为防止覆盖你的新代码已中止写入，请重试。'
          );
          return;
        }

        if (result.applied) {
          await deps.statusBar.refresh(editor);
          await deps.decorationManager.refreshEditor(editor);
          const failNote = result.failedCount > 0 ? `（${result.failedCount} 条解析失败已跳过）` : '';
          vscode.window.showInformationMessage(
            `已使用 ${result.modelUsed ?? profile.modelId} 替换 ${result.appliedCount} 条注释${failNote}`
          );
        } else {
          vscode.window.showWarningMessage('未能应用任何注释替换，请检查模型返回结果。');
        }
      } catch (err) {
        if (controller.signal.aborted) {
          vscode.window.showInformationMessage('已取消 AI 注释替换。');
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const action = await vscode.window.showErrorMessage(
          `AI 替换失败：${msg}`,
          '打开配置中心',
          '切换模型'
        );
        if (action === '打开配置中心') {
          await deps.configPanel.show();
        } else if (action === '切换模型') {
          await vscode.commands.executeCommand('ilovelie.ai.switchProfile');
        }
      } finally {
        cancelSub.dispose();
      }
    }
  );
}

export function registerAllCommands(deps: CommandDeps): vscode.Disposable[] {
  const disposables: vscode.Disposable[] = [];

  // 1. Replace selected / cursor comment
  disposables.push(
    vscode.commands.registerCommand('ilovelie.lie.selection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('请先打开一个代码文件。');
        return;
      }

      const settings = readEngineSettings();
      const docPort = new VscodeDocumentAdapter(editor.document, deps.editTracker);
      const allComments = deps.orchestrator.scanComments(docPort, settings.preserveDirectives);
      const targets = findCommentsIntersectingSelection(editor, allComments);

      if (targets.length === 0) {
        vscode.window.showInformationMessage('当前光标或选区内未检测到可替换注释（已自动跳过指令注释）。');
        return;
      }

      const mode = await vscode.window.showQuickPick(
        [
          { label: '$(sparkle) AI 生成假话', description: '使用当前激活的多模型 AI', id: 'ai' },
          { label: '$(book) 离线字典替换', description: '零网络延迟，纯本地词典', id: 'dict' },
          { label: '$(edit) 手动输入假话', description: '自定义替换内容', id: 'manual' },
        ],
        { placeHolder: `已定位 ${targets.length} 条注释，选择替换方式` }
      );
      if (!mode) {
        return;
      }

      if (mode.id === 'ai') {
        await runAIReplacement(deps, editor, targets);
        return;
      }

      if (mode.id === 'dict') {
        const generator = new DictionaryLieGenerator(settings.customDict);
        const res = await deps.orchestrator.replaceWithTextList(
          docPort,
          targets.map((comment) => ({
            comment,
            newBody: generator.generate(comment.cleanText),
            source: 'dictionary',
          }))
        );
        if (res.applied) {
          await deps.statusBar.refresh(editor);
          await deps.decorationManager.refreshEditor(editor);
          vscode.window.showInformationMessage(`已使用离线字典替换 ${res.appliedCount} 条注释。`);
        }
        return;
      }

      const first = targets[0]!;
      const manualInput = await vscode.window.showInputBox({
        prompt: '输入要替换的假话内容（无需输入注释符号 // 或 /*）',
        value: first.cleanText,
      });
      if (manualInput === undefined || !manualInput.trim()) {
        return;
      }

      const res = await deps.orchestrator.replaceWithTextList(
        docPort,
        targets.map((comment) => ({
          comment,
          newBody: manualInput.trim(),
          source: 'manual',
        }))
      );
      if (res.applied) {
        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);
      }
    })
  );

  // 2. Batch / Selective replace in document
  disposables.push(
    vscode.commands.registerCommand('ilovelie.lie.document', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('请先打开一个代码文件。');
        return;
      }

      const settings = readEngineSettings();
      const docPort = new VscodeDocumentAdapter(editor.document, deps.editTracker);
      const allComments = deps.orchestrator.scanComments(docPort, settings.preserveDirectives);

      if (allComments.length === 0) {
        vscode.window.showInformationMessage('当前文件中未检测到可替换注释。');
        return;
      }

      const strategy = await vscode.window.showQuickPick(
        [
          {
            label: '$(sparkle) 批量 · AI 替换全部注释',
            description: `共 ${allComments.length} 条（智能分片 + 可取消）`,
            id: 'ai-all',
          },
          {
            label: '$(checklist) 多选 · AI 替换勾选注释',
            description: '勾选指定注释交由 AI 生成',
            id: 'ai-select',
          },
          {
            label: '$(book) 批量 · 离线字典替换全部',
            description: `共 ${allComments.length} 条，瞬时完成`,
            id: 'dict-all',
          },
          {
            label: '$(list-selection) 多选 · 离线字典替换',
            description: '勾选指定注释用离线字典替换',
            id: 'dict-select',
          },
        ],
        { placeHolder: `检测到 ${allComments.length} 条可替换注释，选择执行模式` }
      );
      if (!strategy) {
        return;
      }

      let targets: readonly CommentNode[] = allComments;
      if (strategy.id === 'ai-select' || strategy.id === 'dict-select') {
        const items: CommentQuickPickItem[] = allComments.map((comment) => ({
          label: `第 ${comment.span.start.line + 1} 行 (${comment.kind})`,
          description: comment.cleanText.replace(/\r?\n/g, ' ').slice(0, 80),
          picked: true,
          comment,
        }));
        const selected = await vscode.window.showQuickPick(items, {
          canPickMany: true,
          placeHolder: '勾选需要替换为假话的注释（支持多选）',
        });
        if (!selected || selected.length === 0) {
          return;
        }
        // Direct object reference eliminates v1's same-line regex lookup bug
        targets = selected.map((s) => s.comment);
      }

      if (strategy.id === 'ai-all' || strategy.id === 'ai-select') {
        await runAIReplacement(deps, editor, targets);
        return;
      }

      const generator = new DictionaryLieGenerator(settings.customDict);
      const res = await deps.orchestrator.replaceWithTextList(
        docPort,
        targets.map((comment) => ({
          comment,
          newBody: generator.generate(comment.cleanText),
          source: 'dictionary',
        }))
      );
      if (res.applied) {
        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);
        vscode.window.showInformationMessage(`已使用离线字典替换 ${res.appliedCount} 条注释。`);
      }
    })
  );

  // 3. Toggle truth <-> lie
  disposables.push(
    vscode.commands.registerCommand('ilovelie.truth.toggle', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('请先打开一个代码文件。');
        return;
      }

      const docPort = new VscodeDocumentAdapter(editor.document, deps.editTracker);
      const res = await deps.orchestrator.toggleDocumentTruth(docPort);

      if (!res.applied) {
        if (res.driftedCount > 0) {
          vscode.window.showWarningMessage(
            `当前文件有 ${res.driftedCount} 条记录因人工改写已漂移，未做强制覆盖以保护你的代码。`
          );
        } else {
          vscode.window.showInformationMessage('当前文件没有可切换的真假注释记录。');
        }
        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);
        return;
      }

      await deps.statusBar.refresh(editor);
      await deps.decorationManager.refreshEditor(editor);
      const modeText = res.direction === 'to-truth' ? '真话模式' : '假话模式';
      const driftNote = res.driftedCount > 0 ? `（跳过 ${res.driftedCount} 条已手动改写的漂移注释）` : '';
      vscode.window.showInformationMessage(
        `已切换至${modeText}，更新 ${res.appliedCount} 条注释${driftNote}。`
      );
    })
  );

  // 4. Restore single comment (cursor or hover link args)
  disposables.push(
    vscode.commands.registerCommand(
      'ilovelie.truth.restoreSingle',
      async (rawArg?: { documentId?: string; entryId?: string } | Array<{ documentId?: string; entryId?: string }>) => {
        const arg = Array.isArray(rawArg) ? rawArg[0] : rawArg;
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          return;
        }
        if (arg?.documentId && editor.document.uri.toString() !== arg.documentId) {
          return;
        }

        const docPort = new VscodeDocumentAdapter(editor.document, deps.editTracker);
        const cursorOffset = editor.document.offsetAt(editor.selection.active);
        const res = await deps.orchestrator.restoreSingleComment(
          docPort,
          arg?.entryId ? { entryId: arg.entryId } : { cursorOffset }
        );

        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);

        if (res.applied) {
          vscode.window.showInformationMessage('已将该条注释还原为原始真话。');
        } else {
          vscode.window.showInformationMessage('当前位置没有处于假话状态的注释记录（或已还原）。');
        }
      }
    )
  );

  // 5. Toggle non-destructive visual comment hiding
  disposables.push(
    vscode.commands.registerCommand('ilovelie.visibility.toggle', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('请先打开一个代码文件。');
        return;
      }
      const hidden = await deps.visualHider.toggle(editor);
      vscode.window.showInformationMessage(
        hidden
          ? '已开启非破坏性视觉隐藏（折叠块注释 + 淡化单行注释，零源码改动）。'
          : '已恢复显示所有注释。'
      );
    })
  );

  // 6. Open strict-CSP multi-model Config Center
  disposables.push(
    vscode.commands.registerCommand('ilovelie.config.open', async () => {
      await deps.configPanel.show();
    })
  );

  // 7. Manage ledger & status
  disposables.push(
    vscode.commands.registerCommand('ilovelie.ledger.manage', async () => {
      const editor = vscode.window.activeTextEditor;
      const docId = editor?.document.uri.toString();
      const ledger = docId ? await deps.ledgerStore.get(docId) : undefined;
      const allDocs = await deps.ledgerStore.listDocumentIds();

      const lieCount = ledger?.entries.filter((e) => e.state === 'lie').length ?? 0;
      const truthCount = ledger?.entries.filter((e) => e.state === 'truth').length ?? 0;
      const driftedCount = ledger?.entries.filter((e) => e.state === 'drifted').length ?? 0;

      const picked = await vscode.window.showQuickPick(
        [
          {
            label: '$(info) 当前文件状态',
            description: ledger
              ? `假话 ${lieCount} · 真话 ${truthCount} · 漂移 ${driftedCount}（工作区共追踪 ${allDocs.length} 个文件）`
              : `无假话记录（工作区共追踪 ${allDocs.length} 个文件）`,
            id: 'status',
          },
          {
            label: '$(trash) 清除当前文件假话账本',
            description: '仅删除追踪记录，不改动当前源码文本',
            id: 'clear-current',
          },
          {
            label: '$(clear-all) 清空整个工作区假话账本',
            description: `移除全部 ${allDocs.length} 个文件的账本索引`,
            id: 'clear-all',
          },
          {
            label: '$(settings-gear) 打开全模型配置中心',
            description: '管理多模型 Profile、密钥与生成风格',
            id: 'config',
          },
        ],
        { placeHolder: '管理我爱撒谎账本与状态' }
      );
      if (!picked) {
        return;
      }

      if (picked.id === 'clear-current' && docId) {
        await deps.ledgerStore.delete(docId);
        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);
        vscode.window.showInformationMessage('已清除当前文件的假话账本记录。');
      } else if (picked.id === 'clear-all') {
        await deps.ledgerStore.clearAll();
        await deps.statusBar.refresh(editor);
        await deps.decorationManager.refreshEditor(editor);
        vscode.window.showInformationMessage('已清空当前工作区的所有假话账本。');
      } else if (picked.id === 'config') {
        await deps.configPanel.show();
      }
    })
  );

  // 8. Quick-switch AI profile
  disposables.push(
    vscode.commands.registerCommand('ilovelie.ai.switchProfile', async () => {
      const profiles = await deps.profileManager.listPublicProfiles();
      const activeId = deps.profileManager.getActiveProfileId();

      const items = [
        ...profiles.map((p) => ({
          label: `${p.id === activeId ? '$(check) ' : ''}${p.name}`,
          description: `${p.modelId} · ${p.protocol}`,
          detail: p.authType === 'none' ? '免 Key' : p.hasApiKey ? `密钥: ${p.apiKeyMask}` : '尚未配置 Key',
          profileId: p.id,
        })),
        {
          label: '$(settings-gear) 打开全模型配置中心...',
          description: '新增 OpenAI / Claude / Gemini / DeepSeek / Ollama / 自定义代理',
          detail: undefined,
          profileId: '__open_config__',
        },
      ];

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: '选择当前激活的 AI 模型配置',
      });
      if (!picked) {
        return;
      }
      if (picked.profileId === '__open_config__') {
        await deps.configPanel.show();
        return;
      }

      await deps.profileManager.setActiveProfileId(picked.profileId);
      await deps.statusBar.refresh();
      vscode.window.showInformationMessage(`已切换 AI 模型配置：${picked.label.replace('$(check) ', '')}`);
    })
  );

  return disposables;
}
