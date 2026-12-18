import type {
  CommentNode,
  DocumentEol,
  DocumentLedger,
  TextEditOp,
} from '../domain/types.js';

export interface ParseOptions {
  readonly preserveDirectives?: boolean;
}

export interface ICommentParser {
  parse(text: string, languageId: string, options?: ParseOptions): CommentNode[];
}

export interface ILedgerStore {
  get(documentId: string): Promise<DocumentLedger | undefined>;
  save(ledger: DocumentLedger): Promise<void>;
  delete(documentId: string): Promise<void>;
  listDocumentIds(): Promise<string[]>;
  clearAll(): Promise<void>;
}

export interface ISecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ITextDocumentPort {
  readonly id: string;
  readonly languageId: string;
  readonly version: number;
  readonly eol: DocumentEol;
  getText(): string;
  applyEdits(expectedVersion: number, edits: readonly TextEditOp[]): Promise<boolean>;
}
