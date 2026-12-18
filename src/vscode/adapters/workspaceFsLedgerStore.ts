import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import type { DocumentLedger } from '../../core/domain/types.js';
import type { ILedgerStore } from '../../core/ports/interfaces.js';
import { deserializeLedger, serializeLedger } from '../../storage/schema.js';

interface LedgerIndexFile {
  readonly version: 2;
  readonly map: Record<string, string>; // documentId -> filename
}

/**
 * Workspace-isolated persistent ledger store backed by `vscode.workspace.fs` under `storageUri`.
 * Avoids polluting `globalState` and supports local, Remote SSH, WSL, and Untitled URIs.
 */
export class WorkspaceFsLedgerStore implements ILedgerStore {
  private readonly dirUri: vscode.Uri;
  private readonly indexUri: vscode.Uri;
  private readonly cache = new Map<string, DocumentLedger>();
  private indexCache: LedgerIndexFile | undefined;

  constructor(baseStorageUri: vscode.Uri) {
    this.dirUri = vscode.Uri.joinPath(baseStorageUri, 'ledgers-v2');
    this.indexUri = vscode.Uri.joinPath(this.dirUri, '_index.json');
  }

  private fileNameFor(documentId: string): string {
    const hash = createHash('sha256').update(documentId, 'utf8').digest('hex').slice(0, 24);
    return `${hash}.json`;
  }

  private async ensureDir(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.dirUri);
  }

  private async loadIndex(): Promise<LedgerIndexFile> {
    if (this.indexCache) {
      return this.indexCache;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(this.indexUri);
      const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<LedgerIndexFile>;
      if (parsed && parsed.version === 2 && parsed.map && typeof parsed.map === 'object') {
        this.indexCache = { version: 2, map: { ...parsed.map } };
        return this.indexCache;
      }
    } catch {
      // Index does not exist yet
    }
    this.indexCache = { version: 2, map: {} };
    return this.indexCache;
  }

  private async saveIndex(index: LedgerIndexFile): Promise<void> {
    await this.ensureDir();
    this.indexCache = index;
    await vscode.workspace.fs.writeFile(
      this.indexUri,
      Buffer.from(JSON.stringify(index, null, 2), 'utf8')
    );
  }

  async get(documentId: string): Promise<DocumentLedger | undefined> {
    const cached = this.cache.get(documentId);
    if (cached) {
      return cached;
    }
    const fileUri = vscode.Uri.joinPath(this.dirUri, this.fileNameFor(documentId));
    try {
      const bytes = await vscode.workspace.fs.readFile(fileUri);
      const ledger = deserializeLedger(Buffer.from(bytes).toString('utf8'));
      if (ledger) {
        this.cache.set(documentId, ledger);
        return ledger;
      }
    } catch {
      // Not found
    }
    return undefined;
  }

  async save(ledger: DocumentLedger): Promise<void> {
    await this.ensureDir();
    const fileName = this.fileNameFor(ledger.documentId);
    const fileUri = vscode.Uri.joinPath(this.dirUri, fileName);
    const content = serializeLedger(ledger);
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf8'));
    this.cache.set(ledger.documentId, ledger);

    const index = await this.loadIndex();
    if (index.map[ledger.documentId] !== fileName) {
      await this.saveIndex({
        version: 2,
        map: { ...index.map, [ledger.documentId]: fileName },
      });
    }
  }

  async delete(documentId: string): Promise<void> {
    this.cache.delete(documentId);
    const fileName = this.fileNameFor(documentId);
    const fileUri = vscode.Uri.joinPath(this.dirUri, fileName);
    try {
      await vscode.workspace.fs.delete(fileUri, { useTrash: false });
    } catch {
      // Ignore if absent
    }
    const index = await this.loadIndex();
    if (documentId in index.map) {
      const nextMap = { ...index.map };
      delete nextMap[documentId];
      await this.saveIndex({ version: 2, map: nextMap });
    }
  }

  async listDocumentIds(): Promise<string[]> {
    const index = await this.loadIndex();
    return Object.keys(index.map);
  }

  async clearAll(): Promise<void> {
    this.cache.clear();
    this.indexCache = { version: 2, map: {} };
    try {
      await vscode.workspace.fs.delete(this.dirUri, { recursive: true, useTrash: false });
    } catch {
      // Ignore if absent
    }
  }
}
