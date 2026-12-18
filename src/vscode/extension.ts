import * as vscode from 'vscode';
import {
  type DocumentEditReason,
  reconcileLedgerAfterEdit,
} from '../core/engine/spanTracker.js';
import type { DocumentChangeDelta } from '../core/domain/types.js';
import type { ILedgerStore } from '../core/ports/interfaces.js';
import { LieOrchestrator } from '../core/usecases/lieOrchestrator.js';
import { ParserRegistry } from '../parsers/registry.js';
import { HttpClient } from '../providers/http/httpClient.js';
import { AnthropicAdapter } from '../providers/protocols/anthropicAdapter.js';
import { GeminiAdapter } from '../providers/protocols/geminiAdapter.js';
import { OllamaAdapter } from '../providers/protocols/ollamaAdapter.js';
import { OpenAiChatAdapter } from '../providers/protocols/openaiChatAdapter.js';
import { OpenAiResponsesAdapter } from '../providers/protocols/openaiResponsesAdapter.js';
import { ProtocolRegistry } from '../providers/registry/protocolRegistry.js';
import {
  ProfileManager,
  VscodeSecretStorageAdapter,
} from './adapters/secretStorageAdapter.js';
import {
  InternalEditTracker,
  VscodeDocumentAdapter,
} from './adapters/vscodeDocumentAdapter.js';
import { VscodeLmAdapter } from './adapters/vscodeLmAdapter.js';
import { WorkspaceFsLedgerStore } from './adapters/workspaceFsLedgerStore.js';
import { registerAllCommands } from './commands/registerCommands.js';
import { LieDecorationAndHoverManager } from './ui/lieDecorationAndHover.js';
import { StatusBarController } from './ui/statusBarController.js';
import { VisualCommentHider } from './ui/visualCommentHider.js';
import { ConfigCenterPanel } from './webview/configCenterPanel.js';

export interface ExtensionTestApi {
  readonly orchestrator: LieOrchestrator;
  readonly ledgerStore: ILedgerStore;
  readonly editTracker: InternalEditTracker;
  createDocumentAdapter(doc: vscode.TextDocument): VscodeDocumentAdapter;
  reconcileDocument(doc: vscode.TextDocument): Promise<void>;
  waitForPendingReconcile(documentId: string): Promise<void>;
}

function mapChangeReason(reason: vscode.TextDocumentChangeReason | undefined): DocumentEditReason {
  if (reason === vscode.TextDocumentChangeReason.Undo) {
    return 'undo';
  }
  if (reason === vscode.TextDocumentChangeReason.Redo) {
    return 'redo';
  }
  return 'edit';
}

/**
 * Extension Composition Root (v2.0.0).
 * Every resource and event subscription is strictly pushed to `context.subscriptions` (0 leaks).
 */
export function activate(context: vscode.ExtensionContext): ExtensionTestApi {
  const parser = new ParserRegistry();
  const baseStorageUri = context.storageUri ?? context.globalStorageUri;
  const ledgerStore = new WorkspaceFsLedgerStore(baseStorageUri);
  const orchestrator = new LieOrchestrator(parser, ledgerStore);
  const editTracker = new InternalEditTracker();

  const secretStore = new VscodeSecretStorageAdapter(context.secrets);
  const profileManager = new ProfileManager(context.globalState, secretStore);

  const timeoutMs = vscode.workspace
    .getConfiguration('ilovelie')
    .get<number>('ai.requestTimeoutMs', 45_000);
  const httpClient = new HttpClient({ defaultTimeoutMs: timeoutMs });

  const protocolRegistry = new ProtocolRegistry();
  const openAiChat = new OpenAiChatAdapter(httpClient);
  protocolRegistry.register(new VscodeLmAdapter());
  protocolRegistry.register(openAiChat);
  protocolRegistry.register(new OpenAiResponsesAdapter(httpClient, openAiChat));
  protocolRegistry.register(new AnthropicAdapter(httpClient));
  protocolRegistry.register(new GeminiAdapter(httpClient));
  protocolRegistry.register(new OllamaAdapter(httpClient));

  const statusBar = new StatusBarController(ledgerStore, profileManager);
  const decorationManager = new LieDecorationAndHoverManager(ledgerStore);
  const visualHider = new VisualCommentHider(parser);

  const refreshAllUI = (editor?: vscode.TextEditor) => {
    void statusBar.refresh(editor);
    void decorationManager.refreshEditor(editor);
    visualHider.refreshEditor(editor);
  };

  // Serialize per-document reconciliation across edits, Undo/Redo, open, reload, and tab switches
  const reconcileQueues = new Map<string, Promise<void>>();

  const enqueueReconcile = (
    doc: vscode.TextDocument,
    deltas: readonly DocumentChangeDelta[],
    reason: DocumentEditReason
  ): Promise<void> => {
    const docId = doc.uri.toString();
    const fullText = doc.getText();
    const languageId = doc.languageId;

    const prev = reconcileQueues.get(docId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        const ledger = await ledgerStore.get(docId);
        if (!ledger || ledger.entries.length === 0) {
          return;
        }
        const reconciled = reconcileLedgerAfterEdit({
          ledger,
          fullText,
          languageId,
          deltas,
          reason,
          parser,
        });
        if (reconciled.changed) {
          // Guard against resurrecting a ledger deleted while this async reconcile was in-flight
          const stillExists = await ledgerStore.get(docId);
          if (!stillExists) {
            return;
          }
          await ledgerStore.save(reconciled.ledger);
        }
        const active = vscode.window.activeTextEditor;
        if (active && active.document.uri.toString() === docId) {
          await statusBar.refresh(active);
          await decorationManager.refreshEditor(active);
          visualHider.refreshEditor(active);
        }
      })
      .catch(() => {
        // Ignore transient close/dispose races
      });
    reconcileQueues.set(docId, next);
    return next;
  };

  const configPanel = new ConfigCenterPanel(profileManager, protocolRegistry, () => {
    refreshAllUI();
  });

  const commandDisposables = registerAllCommands({
    orchestrator,
    ledgerStore,
    profileManager,
    protocolRegistry,
    statusBar,
    decorationManager,
    visualHider,
    configPanel,
    editTracker,
  });

  const docChangeSub = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.contentChanges.length === 0) {
      return;
    }
    const doc = event.document;
    const docId = doc.uri.toString();

    if (editTracker.shouldIgnoreChange(docId, doc.version)) {
      return;
    }

    const deltas = event.contentChanges.map((c) => ({
      rangeOffset: c.rangeOffset,
      rangeLength: c.rangeLength,
      textLength: c.text.length,
    }));
    void enqueueReconcile(doc, deltas, mapChangeReason(event.reason));
  });

  const docOpenSub = vscode.workspace.onDidOpenTextDocument((doc) => {
    void enqueueReconcile(doc, [], 'undo');
  });

  const activeEditorSub = vscode.window.onDidChangeActiveTextEditor((editor) => {
    if (editor) {
      void enqueueReconcile(editor.document, [], 'undo').then(() => {
        refreshAllUI(editor);
      });
    } else {
      refreshAllUI(undefined);
    }
  });

  const configChangeSub = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('ilovelie')) {
      refreshAllUI();
    }
  });

  context.subscriptions.push(
    statusBar,
    decorationManager,
    visualHider,
    configPanel,
    docChangeSub,
    docOpenSub,
    activeEditorSub,
    configChangeSub,
    ...commandDisposables
  );

  // Reconcile any already-visible editors immediately on startup / Reload Window
  for (const editor of vscode.window.visibleTextEditors) {
    void enqueueReconcile(editor.document, [], 'undo').then(() => {
      refreshAllUI(editor);
    });
  }
  refreshAllUI(vscode.window.activeTextEditor);

  // Prompt one-time safe migration if user upgraded from v1 with a plain-text API key
  void profileManager.promptLegacyPlaintextMigration();

  return {
    orchestrator,
    ledgerStore,
    editTracker,
    createDocumentAdapter: (doc) => new VscodeDocumentAdapter(doc, editTracker),
    reconcileDocument: (doc) => enqueueReconcile(doc, [], 'undo'),
    waitForPendingReconcile: async (documentId) => {
      await (reconcileQueues.get(documentId) ?? Promise.resolve());
    },
  };
}

export function deactivate(): void {
  // All resources are cleaned up deterministically via context.subscriptions
}
