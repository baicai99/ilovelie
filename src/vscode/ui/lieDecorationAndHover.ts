import * as vscode from 'vscode';
import type { ILedgerStore } from '../../core/ports/interfaces.js';

/**
 * Provides subtle dotted underline decorations on lied comments
 * and a HoverProvider that previews the original truth + one-click restore link.
 *
 * Ground-truth invariant: NEVER decorates or displays a truth hover unless the actual
 * document slice at `entry.lastSpan` strictly equals `entry.lieRaw`.
 */
export class LieDecorationAndHoverManager implements vscode.Disposable {
  private readonly decorationType: vscode.TextEditorDecorationType;
  private readonly hoverRegistration: vscode.Disposable;

  constructor(private readonly ledgerStore: ILedgerStore) {
    this.decorationType = vscode.window.createTextEditorDecorationType({
      textDecoration: 'underline dotted rgba(235, 160, 45, 0.75)',
      after: {
        contentText: ' 🎭',
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
      },
    });

    this.hoverRegistration = vscode.languages.registerHoverProvider(
      { scheme: '*' },
      {
        provideHover: (document, position) => this.provideTruthHover(document, position),
      }
    );
  }

  async refreshEditor(editor?: vscode.TextEditor): Promise<void> {
    const target = editor ?? vscode.window.activeTextEditor;
    if (!target) {
      return;
    }

    const cfg = vscode.workspace.getConfiguration('ilovelie');
    const enabled = cfg.get<boolean>('ui.showLieDecorations', true);
    if (!enabled) {
      target.setDecorations(this.decorationType, []);
      return;
    }

    const ledger = await this.ledgerStore.get(target.document.uri.toString());
    if (!ledger || ledger.entries.length === 0) {
      target.setDecorations(this.decorationType, []);
      return;
    }

    const fullText = target.document.getText();
    const docLen = fullText.length;
    const ranges: vscode.Range[] = [];
    for (const entry of ledger.entries) {
      if (entry.state !== 'lie') {
        continue;
      }
      const { startOffset, endOffset } = entry.lastSpan;
      if (startOffset < 0 || endOffset > docLen || endOffset <= startOffset) {
        continue;
      }
      if (fullText.slice(startOffset, endOffset) !== entry.lieRaw) {
        continue;
      }
      ranges.push(
        new vscode.Range(
          target.document.positionAt(startOffset),
          target.document.positionAt(endOffset)
        )
      );
    }

    target.setDecorations(this.decorationType, ranges);
  }

  private async provideTruthHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Hover | undefined> {
    const cfg = vscode.workspace.getConfiguration('ilovelie');
    if (!cfg.get<boolean>('ui.showTruthOnHover', true)) {
      return undefined;
    }

    const ledger = await this.ledgerStore.get(document.uri.toString());
    if (!ledger || ledger.entries.length === 0) {
      return undefined;
    }

    const fullText = document.getText();
    const offset = document.offsetAt(position);
    const matched = ledger.entries.find(
      (e) =>
        e.state === 'lie' &&
        offset >= e.lastSpan.startOffset &&
        offset <= e.lastSpan.endOffset &&
        fullText.slice(e.lastSpan.startOffset, e.lastSpan.endOffset) === e.lieRaw
    );
    if (!matched) {
      return undefined;
    }

    const args = encodeURIComponent(
      JSON.stringify([{ documentId: document.uri.toString(), entryId: matched.id }])
    );
    const restoreUri = `command:ilovelie.truth.restoreSingle?${args}`;
    const sourceLabel =
      matched.source === 'ai' && matched.providerMeta
        ? `AI (${matched.providerMeta.model})`
        : matched.source === 'dictionary'
          ? '离线字典'
          : '手动替换';

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = { enabledCommands: ['ilovelie.truth.restoreSingle'] };
    md.appendMarkdown(`**🎭 我爱撒谎 · 原始真话预览**\n\n`);
    md.appendCodeblock(matched.truthRaw, document.languageId);
    md.appendMarkdown(`\n来源：\`${sourceLabel}\` · [还原此条真话](${restoreUri})`);

    const range = new vscode.Range(
      document.positionAt(matched.lastSpan.startOffset),
      document.positionAt(matched.lastSpan.endOffset)
    );
    return new vscode.Hover(md, range);
  }

  dispose(): void {
    this.decorationType.dispose();
    this.hoverRegistration.dispose();
  }
}
