import type { DocumentLedger } from '../core/domain/types.js';
import type { ILedgerStore } from '../core/ports/interfaces.js';

export class MemoryLedgerStore implements ILedgerStore {
  private readonly store = new Map<string, DocumentLedger>();

  async get(documentId: string): Promise<DocumentLedger | undefined> {
    return this.store.get(documentId);
  }

  async save(ledger: DocumentLedger): Promise<void> {
    this.store.set(ledger.documentId, ledger);
  }

  async delete(documentId: string): Promise<void> {
    this.store.delete(documentId);
  }

  async listDocumentIds(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async clearAll(): Promise<void> {
    this.store.clear();
  }
}
