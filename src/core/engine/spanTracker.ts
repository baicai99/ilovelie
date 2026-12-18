import type {
  DocumentChangeDelta,
  DocumentLedger,
  LieEntry,
  OffsetSpan,
} from '../domain/types.js';
import type { ICommentParser } from '../ports/interfaces.js';
import { relocateEntries } from './anchorRelocator.js';
import { hashText } from './hash.js';

export type DocumentEditReason = 'edit' | 'undo' | 'redo';

/**
 * Applies a single text change delta to an offset span.
 * - Edits strictly before the span shift both start and end.
 * - Edits strictly after the span leave it unchanged.
 * - Edits overlapping the span adjust endOffset conservatively so reconciliation
 *   can verify content hash or mark the entry drifted.
 */
export function shiftSpan(span: OffsetSpan, delta: DocumentChangeDelta): OffsetSpan {
  const editStart = delta.rangeOffset;
  const editEnd = delta.rangeOffset + delta.rangeLength;
  const diff = delta.textLength - delta.rangeLength;

  if (editEnd <= span.startOffset) {
    return {
      startOffset: span.startOffset + diff,
      endOffset: span.endOffset + diff,
    };
  }

  if (editStart >= span.endOffset) {
    return span;
  }

  // Exact span replacement (e.g. Undo/Redo of a comment replacement)
  if (editStart === span.startOffset && editEnd === span.endOffset) {
    return {
      startOffset: editStart,
      endOffset: editStart + delta.textLength,
    };
  }

  // Partial overlap
  const newStart = editStart < span.startOffset ? editStart : span.startOffset;
  const newEnd = Math.max(newStart, span.endOffset + diff);
  return {
    startOffset: newStart,
    endOffset: newEnd,
  };
}

/**
 * Applies a sequence of document content changes to all entries in a ledger.
 */
export function applyDeltasToLedger(
  ledger: DocumentLedger,
  deltas: readonly DocumentChangeDelta[]
): DocumentLedger {
  if (deltas.length === 0 || ledger.entries.length === 0) {
    return ledger;
  }

  let changed = false;
  const nextEntries: LieEntry[] = ledger.entries.map((entry) => {
    let span = entry.lastSpan;
    for (const delta of deltas) {
      const shifted = shiftSpan(span, delta);
      if (shifted.startOffset !== span.startOffset || shifted.endOffset !== span.endOffset) {
        changed = true;
        span = shifted;
      }
    }
    if (span === entry.lastSpan) {
      return entry;
    }
    return { ...entry, lastSpan: span };
  });

  if (!changed) {
    return ledger;
  }

  return {
    ...ledger,
    entries: nextEntries,
  };
}

function classifySlice(entry: LieEntry, fullText: string, span: OffsetSpan): 'lie' | 'truth' | 'unknown' {
  if (span.startOffset < 0 || span.endOffset > fullText.length || span.endOffset < span.startOffset) {
    return 'unknown';
  }
  const slice = fullText.slice(span.startOffset, span.endOffset);
  if (slice === entry.lieRaw && hashText(slice) === entry.lieHash) {
    return 'lie';
  }
  if (slice === entry.truthRaw && hashText(slice) === entry.truthHash) {
    return 'truth';
  }
  return 'unknown';
}

/**
 * Reconciles a DocumentLedger after any editor edit, Undo (Cmd+Z), or Redo (Cmd+Shift+Z).
 *
 * - Shifts spans using the incoming change deltas.
 * - Verifies each entry's actual text against `lieRaw` and `truthRaw` to keep `state` accurate.
 * - On Undo/Redo (or if a shifted span doesn't match directly), uses the comment-aware
 *   `AnchorRelocator` to snap entries back to either `'truth'` or `'lie'` so `Cmd+Z` / `Cmd+Shift+Z`
 *   immediately synchronizes StatusBar, Decorations, Hover preview, and future toggles.
 */
export function reconcileLedgerAfterEdit(params: {
  readonly ledger: DocumentLedger;
  readonly fullText: string;
  readonly languageId: string;
  readonly deltas: readonly DocumentChangeDelta[];
  readonly reason: DocumentEditReason;
  readonly parser: ICommentParser;
  readonly now?: number;
}): { readonly ledger: DocumentLedger; readonly changed: boolean } {
  const { ledger, fullText, languageId, deltas, reason, parser } = params;
  if (ledger.entries.length === 0) {
    return { ledger, changed: false };
  }

  const now = params.now ?? Date.now();
  const shiftedLedger = applyDeltasToLedger(ledger, deltas);
  let changed = shiftedLedger !== ledger;

  const resolvedMap = new Map<string, LieEntry>();
  const unresolved: LieEntry[] = [];

  for (const entry of shiftedLedger.entries) {
    const match = classifySlice(entry, fullText, entry.lastSpan);
    if (match === 'lie' || match === 'truth') {
      if (entry.state !== match) {
        changed = true;
        resolvedMap.set(entry.id, { ...entry, state: match, updatedAt: now });
      } else {
        resolvedMap.set(entry.id, entry);
      }
    } else {
      unresolved.push(entry);
    }
  }

  // Relocate unresolved entries (handles multi-edit Undo/Redo or edits that shifted offsets non-linearly)
  if (unresolved.length > 0) {
    // Check truth first on undo, lie first on redo/edit
    const primaryTarget: 'truth' | 'lie' = reason === 'undo' ? 'truth' : 'lie';
    const secondaryTarget: 'truth' | 'lie' = primaryTarget === 'truth' ? 'lie' : 'truth';

    const pass1 = relocateEntries(fullText, languageId, unresolved, primaryTarget, parser);
    for (const loc of pass1.located) {
      changed = true;
      resolvedMap.set(loc.entry.id, {
        ...loc.entry,
        lastSpan: loc.span,
        state: primaryTarget,
        updatedAt: now,
      });
    }

    if (pass1.drifted.length > 0) {
      const pass2 = relocateEntries(fullText, languageId, pass1.drifted, secondaryTarget, parser);
      for (const loc of pass2.located) {
        changed = true;
        resolvedMap.set(loc.entry.id, {
          ...loc.entry,
          lastSpan: loc.span,
          state: secondaryTarget,
          updatedAt: now,
        });
      }
      for (const drifted of pass2.drifted) {
        if (drifted.state !== 'drifted') {
          changed = true;
          resolvedMap.set(drifted.id, { ...drifted, state: 'drifted', updatedAt: now });
        } else {
          resolvedMap.set(drifted.id, drifted);
        }
      }
    }
  }

  if (!changed) {
    return { ledger, changed: false };
  }

  const nextEntries = shiftedLedger.entries
    .map((e) => resolvedMap.get(e.id) ?? e)
    .sort((a, b) => a.lastSpan.startOffset - b.lastSpan.startOffset);

  return {
    ledger: {
      ...shiftedLedger,
      entries: nextEntries,
      updatedAt: now,
    },
    changed: true,
  };
}
