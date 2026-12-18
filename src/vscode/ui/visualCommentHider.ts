import * as vscode from 'vscode';
import type { ICommentParser } from '../../core/ports/interfaces.js';

/**
 * Non-destructive Visual Comment Hider:
 * - Zero source code edits, zero git diff pollution, zero risk of data loss on close/edit!
 * - Multi-line & consecutive standalone comment blocks are folded via FoldingRangeProvider + editor.fold.
 * - Single-line & inline trailing comments are dimmed to near-invisible ghost opacity via TextEditorDecorationType.
 */
export class VisualCommentHider implements vscode.Disposable {
  private readonly hiddenDocs = new Set<string>();
  private readonly ghostDecoration: vscode.TextEditorDecorationType;
  private readonly foldingRegistration: vscode.Disposable;

  constructor(private readonly parser: ICommentParser) {
    this.ghostDecoration = vscode.window.createTextEditorDecorationType({
      opacity: '0.08',
      letterSpacing: '-0.02em',
    });

    this.foldingRegistration = vscode.languages.registerFoldingRangeProvider(
      { scheme: '*' },
      {
        provideFoldingRanges: (document) => this.provideCommentFoldingRanges(document),
      }
    );
  }

  isHidden(documentId: string): boolean {
    return this.hiddenDocs.has(documentId);
  }

  async toggle(editor: vscode.TextEditor): Promise<boolean> {
    const docId = editor.document.uri.toString();
    const nextHidden = !this.hiddenDocs.has(docId);

    if (nextHidden) {
      this.hiddenDocs.add(docId);
      await this.applyVisualHiding(editor, true);
    } else {
      this.hiddenDocs.delete(docId);
      editor.setDecorations(this.ghostDecoration, []);
      const foldLines = this.collectCommentFoldStartLines(editor.document);
      if (foldLines.length > 0) {
        await vscode.commands.executeCommand('editor.unfold', {
          levels: 1,
          direction: 'down',
          selectionLines: foldLines,
        });
      }
    }

    return nextHidden;
  }

  refreshEditor(editor?: vscode.TextEditor): void {
    const target = editor ?? vscode.window.activeTextEditor;
    if (!target) {
      return;
    }
    const docId = target.document.uri.toString();
    if (!this.hiddenDocs.has(docId)) {
      target.setDecorations(this.ghostDecoration, []);
      return;
    }
    void this.applyVisualHiding(target, false);
  }

  private async applyVisualHiding(editor: vscode.TextEditor, triggerFold: boolean): Promise<void> {
    const comments = this.parser.parse(editor.document.getText(), editor.document.languageId, {
      preserveDirectives: false,
    });

    const ranges = comments.map(
      (c) =>
        new vscode.Range(
          editor.document.positionAt(c.span.startOffset),
          editor.document.positionAt(c.span.endOffset)
        )
    );
    editor.setDecorations(this.ghostDecoration, ranges);

    if (triggerFold) {
      const foldLines = this.collectCommentFoldStartLines(editor.document);
      if (foldLines.length > 0) {
        await vscode.commands.executeCommand('editor.fold', {
          levels: 1,
          direction: 'down',
          selectionLines: foldLines,
        });
      }
    }
  }

  private provideCommentFoldingRanges(document: vscode.TextDocument): vscode.FoldingRange[] {
    const comments = this.parser.parse(document.getText(), document.languageId, {
      preserveDirectives: false,
    });
    const ranges: vscode.FoldingRange[] = [];
    let runStart = -1;
    let runEnd = -1;

    for (const c of comments) {
      const sLine = c.span.start.line;
      const eLine = c.span.end.line;
      if (eLine > sLine) {
        if (runEnd > runStart) {
          ranges.push(new vscode.FoldingRange(runStart, runEnd, vscode.FoldingRangeKind.Comment));
        }
        runStart = -1;
        runEnd = -1;
        ranges.push(new vscode.FoldingRange(sLine, eLine, vscode.FoldingRangeKind.Comment));
      } else if (!c.isInlineTrailing) {
        if (runStart === -1) {
          runStart = sLine;
          runEnd = eLine;
        } else if (sLine === runEnd + 1) {
          runEnd = eLine;
        } else {
          if (runEnd > runStart) {
            ranges.push(new vscode.FoldingRange(runStart, runEnd, vscode.FoldingRangeKind.Comment));
          }
          runStart = sLine;
          runEnd = eLine;
        }
      }
    }

    if (runEnd > runStart) {
      ranges.push(new vscode.FoldingRange(runStart, runEnd, vscode.FoldingRangeKind.Comment));
    }

    return ranges;
  }

  private collectCommentFoldStartLines(document: vscode.TextDocument): number[] {
    return this.provideCommentFoldingRanges(document).map((r) => r.start);
  }

  dispose(): void {
    this.ghostDecoration.dispose();
    this.foldingRegistration.dispose();
  }
}
