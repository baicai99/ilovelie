export interface TextPosition {
  readonly line: number;
  readonly character: number;
}

export interface TextSpan {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly start: TextPosition;
  readonly end: TextPosition;
}

export type CommentKind = 'line' | 'block' | 'doc' | 'html' | 'jsx';

export interface CommentSyntax {
  readonly open: string;
  readonly close?: string;
  readonly linePrefix?: string;
}

export interface CommentNode {
  readonly span: TextSpan;
  readonly rawText: string;
  readonly cleanText: string;
  readonly kind: CommentKind;
  readonly languageId: string;
  readonly syntax: CommentSyntax;
  readonly indentation: string;
  readonly isInlineTrailing: boolean;
  readonly isDirective: boolean;
  readonly contextFingerprint: string;
}

export type LieSource = 'manual' | 'dictionary' | 'ai';

export type LieEntryState = 'lie' | 'truth' | 'drifted';

export interface LieProviderMeta {
  readonly providerId: string;
  readonly model: string;
  readonly style?: string;
}

export interface OffsetSpan {
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface LieEntry {
  readonly id: string;
  readonly truthRaw: string;
  readonly truthHash: string;
  readonly lieRaw: string;
  readonly lieHash: string;
  readonly lastSpan: OffsetSpan;
  readonly contextFingerprint: string;
  readonly state: LieEntryState;
  readonly source: LieSource;
  readonly providerMeta?: LieProviderMeta;
  readonly updatedAt: number;
}

export interface DocumentLedger {
  readonly schemaVersion: 2;
  readonly documentId: string;
  readonly entries: readonly LieEntry[];
  readonly updatedAt: number;
}

export interface TextEditOp {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly newText: string;
  readonly expectedOldText: string;
}

export interface EditPlan {
  readonly documentId: string;
  readonly baseVersion: number;
  readonly edits: readonly TextEditOp[];
  readonly nextLedger: DocumentLedger;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly driftedIds: readonly string[];
}

export interface DocumentChangeDelta {
  readonly rangeOffset: number;
  readonly rangeLength: number;
  readonly textLength: number;
}

export type DocumentEol = '\n' | '\r\n';

export type ToggleDirection = 'to-truth' | 'to-lie';
