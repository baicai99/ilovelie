import type { DocumentLedger, LieEntry } from '../core/domain/types.js';

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isValidLieEntry(val: unknown): val is LieEntry {
  if (!isRecord(val)) {
    return false;
  }
  if (
    typeof val.id !== 'string' ||
    typeof val.truthRaw !== 'string' ||
    typeof val.truthHash !== 'string' ||
    typeof val.lieRaw !== 'string' ||
    typeof val.lieHash !== 'string' ||
    typeof val.contextFingerprint !== 'string' ||
    typeof val.updatedAt !== 'number'
  ) {
    return false;
  }
  if (val.state !== 'lie' && val.state !== 'truth' && val.state !== 'drifted') {
    return false;
  }
  if (val.source !== 'manual' && val.source !== 'dictionary' && val.source !== 'ai') {
    return false;
  }
  if (!isRecord(val.lastSpan)) {
    return false;
  }
  if (
    typeof val.lastSpan.startOffset !== 'number' ||
    typeof val.lastSpan.endOffset !== 'number'
  ) {
    return false;
  }
  return true;
}

export function serializeLedger(ledger: DocumentLedger): string {
  return JSON.stringify(ledger, null, 2);
}

export function deserializeLedger(raw: string): DocumentLedger | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  if (parsed.schemaVersion !== 2 || typeof parsed.documentId !== 'string') {
    return undefined;
  }
  if (!Array.isArray(parsed.entries) || typeof parsed.updatedAt !== 'number') {
    return undefined;
  }
  const entries = parsed.entries.filter(isValidLieEntry);
  return {
    schemaVersion: 2,
    documentId: parsed.documentId,
    entries,
    updatedAt: parsed.updatedAt,
  };
}
