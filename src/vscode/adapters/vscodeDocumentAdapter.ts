import * as vscode from 'vscode';
import type { DocumentEol, TextEditOp } from '../../core/domain/types.js';
import type { ITextDocumentPort } from '../../core/ports/interfaces.js';

/**
 * Tracks extension-initiated WorkspaceEdits so `onDidChangeTextDocument` does not race
 * with `LieOrchestrator.commitPlan`, while still catching every user edit, Undo (Cmd+Z), and Redo.
 */
export class InternalEditTracker {
  private readonly activeDocs = new Set<string>();
  private readonly lastInternalVersions = new Map<string, number>();

  begin(documentId: string): void {
    this.activeDocs.add(documentId);
  }

  markAppliedVersion(documentId: string, version: number): void {
    this.lastInternalVersions.set(documentId, version);
  }

  end(documentId: string): void {
    this.activeDocs.delete(documentId);
  }

  shouldIgnoreChange(documentId: string, documentVersion: number): boolean {
    if (this.activeDocs.has(documentId)) {
      return true;
    }
    const lastInternal = this.lastInternalVersions.get(documentId);
    if (lastInternal !== undefined && documentVersion === lastInternal) {
      this.lastInternalVersions.delete(documentId);
      return true;
    }
    return false;
  }
}

export class VscodeDocumentAdapter implements ITextDocumentPort {
  constructor(
    private readonly document: vscode.TextDocument,
    private readonly editTracker?: InternalEditTracker
  ) {}

  get id(): string {
    return this.document.uri.toString();
  }

  get languageId(): string {
    return this.document.languageId;
  }

  get version(): number {
    return this.document.version;
  }

  get eol(): DocumentEol {
    return this.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
  }

  getText(): string {
    return this.document.getText();
  }

  async applyEdits(expectedVersion: number, edits: readonly TextEditOp[]): Promise<boolean> {
    if (this.document.version !== expectedVersion) {
      return false;
    }
    if (edits.length === 0) {
      return true;
    }

    const fullText = this.document.getText();
    const workspaceEdit = new vscode.WorkspaceEdit();

    for (const op of edits) {
      const actual = fullText.slice(op.startOffset, op.endOffset);
      if (actual !== op.expectedOldText) {
        return false;
      }
      const startPos = this.document.positionAt(op.startOffset);
      const endPos = this.document.positionAt(op.endOffset);
      workspaceEdit.replace(this.document.uri, new vscode.Range(startPos, endPos), op.newText);
    }

    const docId = this.id;
    this.editTracker?.begin(docId);
    try {
      const ok = await vscode.workspace.applyEdit(workspaceEdit);
      if (ok) {
        this.editTracker?.markAppliedVersion(docId, this.document.version);
      }
      return ok;
    } finally {
      this.editTracker?.end(docId);
    }
  }
}
