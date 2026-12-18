import type {
  CommentNode,
  DocumentEol,
  DocumentLedger,
  EditPlan,
  LieEntry,
  LieProviderMeta,
  LieSource,
  TextEditOp,
  ToggleDirection,
} from '../domain/types.js';
import type { ICommentParser } from '../ports/interfaces.js';
import { relocateEntries } from './anchorRelocator.js';
import { formatCommentReplacement } from './commentFormatter.js';
import { computeContextFingerprint, generateEntryId, hashText } from './hash.js';
import { shiftSpan } from './spanTracker.js';

export interface CommentReplacementInput {
  readonly comment: CommentNode;
  readonly newBody: string;
  readonly source: LieSource;
  readonly providerMeta?: LieProviderMeta;
}

/**
 * Pure helper that applies non-overlapping TextEditOps to a string in memory.
 * Useful for verifying post-edit text and running unit tests without VS Code.
 */
export function applyTextEditsInMemory(
  sourceText: string,
  edits: readonly TextEditOp[]
): string {
  const sorted = [...edits].sort((a, b) => b.startOffset - a.startOffset);
  let result = sourceText;
  for (const edit of sorted) {
    const actual = result.slice(edit.startOffset, edit.endOffset);
    if (actual !== edit.expectedOldText) {
      throw new Error(
        `Edit precondition failed at [${edit.startOffset}, ${edit.endOffset}]: expected "${edit.expectedOldText}", got "${actual}"`
      );
    }
    result = result.slice(0, edit.startOffset) + edit.newText + result.slice(edit.endOffset);
  }
  return result;
}

/**
 * Computes exact post-edit offset spans for a set of edits applied simultaneously.
 */
function computePostEditSpans(
  editsAscending: readonly TextEditOp[]
): Map<number, { startOffset: number; endOffset: number }> {
  const result = new Map<number, { startOffset: number; endOffset: number }>();
  let cumulativeDelta = 0;
  for (const edit of editsAscending) {
    const newStart = edit.startOffset + cumulativeDelta;
    const newEnd = newStart + edit.newText.length;
    result.set(edit.startOffset, { startOffset: newStart, endOffset: newEnd });
    cumulativeDelta += edit.newText.length - (edit.endOffset - edit.startOffset);
  }
  return result;
}

/**
 * Builds an atomic EditPlan for applying one or more lie replacements.
 *
 * Key guarantees:
 * - Multi-round lying on an already-lied comment preserves its original `truthRaw`!
 * - Existing entries in the same ledger have their `lastSpan` accurately shifted by all edits.
 * - Overlapping replacement requests are deduplicated safely.
 */
export function buildReplacePlan(params: {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly fullText: string;
  readonly eol: DocumentEol;
  readonly existingLedger?: DocumentLedger;
  readonly replacements: readonly CommentReplacementInput[];
  readonly now?: number;
}): EditPlan {
  const now = params.now ?? Date.now();
  const existingEntries = params.existingLedger?.entries ?? [];

  // Deduplicate and filter overlapping targets, ascending by startOffset
  const sortedInputs = [...params.replacements].sort(
    (a, b) => a.comment.span.startOffset - b.comment.span.startOffset
  );

  const nonOverlapping: CommentReplacementInput[] = [];
  let lastEnd = -1;
  let skippedCount = 0;

  for (const item of sortedInputs) {
    const { startOffset, endOffset } = item.comment.span;
    if (startOffset < lastEnd || startOffset < 0 || endOffset > params.fullText.length) {
      skippedCount++;
      continue;
    }
    const actualSlice = params.fullText.slice(startOffset, endOffset);
    if (actualSlice !== item.comment.rawText) {
      skippedCount++;
      continue;
    }
    nonOverlapping.push(item);
    lastEnd = endOffset;
  }

  const editsAscending: TextEditOp[] = [];
  const inputByStartOffset = new Map<number, { item: CommentReplacementInput; formatted: string }>();

  for (const item of nonOverlapping) {
    const formatted = formatCommentReplacement(item.comment, item.newBody, params.eol);
    if (formatted === item.comment.rawText) {
      skippedCount++;
      continue;
    }
    const edit: TextEditOp = {
      startOffset: item.comment.span.startOffset,
      endOffset: item.comment.span.endOffset,
      newText: formatted,
      expectedOldText: item.comment.rawText,
    };
    editsAscending.push(edit);
    inputByStartOffset.set(edit.startOffset, { item, formatted });
  }

  const postEditSpans = computePostEditSpans(editsAscending);

  // Build deltas sorted descending so shifting existing untouched entries is exact
  const descendingDeltas = [...editsAscending]
    .sort((a, b) => b.startOffset - a.startOffset)
    .map((e) => ({
      rangeOffset: e.startOffset,
      rangeLength: e.endOffset - e.startOffset,
      textLength: e.newText.length,
    }));

  // Map existing entries by their current startOffset if they match an edited comment
  const nextEntriesMap = new Map<string, LieEntry>();
  const matchedExistingIds = new Set<string>();

  for (const edit of editsAscending) {
    const info = inputByStartOffset.get(edit.startOffset)!;
    const newSpan = postEditSpans.get(edit.startOffset)!;
    const currentRaw = info.item.comment.rawText;
    const currentHash = hashText(currentRaw);

    // Check if an existing entry corresponds to this exact comment (either currently lie or truth)
    const existing = existingEntries.find(
      (e) =>
        !matchedExistingIds.has(e.id) &&
        e.lastSpan.startOffset === edit.startOffset &&
        e.lastSpan.endOffset === edit.endOffset &&
        (e.lieHash === currentHash || e.truthHash === currentHash)
    );

    const truthRaw = existing ? existing.truthRaw : currentRaw;
    const truthHash = existing ? existing.truthHash : currentHash;
    const id = existing ? existing.id : generateEntryId();
    if (existing) {
      matchedExistingIds.add(existing.id);
    }

    const entry: LieEntry = {
      id,
      truthRaw,
      truthHash,
      lieRaw: info.formatted,
      lieHash: hashText(info.formatted),
      lastSpan: newSpan,
      contextFingerprint: info.item.comment.contextFingerprint,
      state: 'lie',
      source: info.item.source,
      providerMeta: info.item.providerMeta,
      updatedAt: now,
    };
    nextEntriesMap.set(id, entry);
  }

  // Keep untouched existing entries with shifted spans
  for (const existing of existingEntries) {
    if (matchedExistingIds.has(existing.id)) {
      continue;
    }
    let shifted = existing.lastSpan;
    for (const delta of descendingDeltas) {
      shifted = shiftSpan(shifted, delta);
    }
    nextEntriesMap.set(existing.id, {
      ...existing,
      lastSpan: shifted,
    });
  }

  const nextEntries = [...nextEntriesMap.values()].sort(
    (a, b) => a.lastSpan.startOffset - b.lastSpan.startOffset
  );

  // Return edits in descending order for safe application
  const editsDescending = [...editsAscending].sort((a, b) => b.startOffset - a.startOffset);

  return {
    documentId: params.documentId,
    baseVersion: params.documentVersion,
    edits: editsDescending,
    nextLedger: {
      schemaVersion: 2,
      documentId: params.documentId,
      entries: nextEntries,
      updatedAt: now,
    },
    appliedCount: editsAscending.length,
    skippedCount,
    driftedIds: [],
  };
}

/**
 * Determines the natural toggle direction for a ledger:
 * if any active entry is currently in 'lie' state, toggle to 'truth'; otherwise toggle to 'lie'.
 */
export function inferToggleDirection(ledger: DocumentLedger): ToggleDirection {
  const hasActiveLie = ledger.entries.some((e) => e.state === 'lie');
  return hasActiveLie ? 'to-truth' : 'to-lie';
}

/**
 * Builds an atomic EditPlan to toggle all eligible entries between truth and lie.
 */
export function buildTogglePlan(params: {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly fullText: string;
  readonly languageId: string;
  readonly ledger: DocumentLedger;
  readonly parser: ICommentParser;
  readonly direction?: ToggleDirection;
  readonly now?: number;
}): EditPlan {
  const now = params.now ?? Date.now();
  const direction = params.direction ?? inferToggleDirection(params.ledger);
  const expectedCurrent: 'lie' | 'truth' = direction === 'to-truth' ? 'lie' : 'truth';
  const nextState: 'truth' | 'lie' = direction === 'to-truth' ? 'truth' : 'lie';

  // Candidate entries: entries matching the state we are transitioning from (or previously drifted that may have reappeared)
  const candidates = params.ledger.entries.filter(
    (e) => e.state === expectedCurrent || e.state === 'drifted'
  );
  const untouched = params.ledger.entries.filter(
    (e) => e.state !== expectedCurrent && e.state !== 'drifted'
  );

  const { located, drifted } = relocateEntries(
    params.fullText,
    params.languageId,
    candidates,
    expectedCurrent,
    params.parser
  );

  const locatedAscending = [...located].sort(
    (a, b) => a.span.startOffset - b.span.startOffset
  );

  const editsAscending: TextEditOp[] = locatedAscending.map((item) => ({
    startOffset: item.span.startOffset,
    endOffset: item.span.endOffset,
    newText: direction === 'to-truth' ? item.entry.truthRaw : item.entry.lieRaw,
    expectedOldText: item.currentText,
  }));

  const postEditSpans = computePostEditSpans(editsAscending);
  const descendingDeltas = [...editsAscending]
    .sort((a, b) => b.startOffset - a.startOffset)
    .map((e) => ({
      rangeOffset: e.startOffset,
      rangeLength: e.endOffset - e.startOffset,
      textLength: e.newText.length,
    }));

  const nextEntries: LieEntry[] = [];

  for (const item of locatedAscending) {
    const newSpan = postEditSpans.get(item.span.startOffset)!;
    const updatedFp = computeContextFingerprint(
      params.fullText,
      item.span.startOffset,
      item.span.endOffset
    );
    nextEntries.push({
      ...item.entry,
      lastSpan: newSpan,
      contextFingerprint: updatedFp,
      state: nextState,
      updatedAt: now,
    });
  }

  for (const d of drifted) {
    let shifted = d.lastSpan;
    for (const delta of descendingDeltas) {
      shifted = shiftSpan(shifted, delta);
    }
    nextEntries.push({
      ...d,
      lastSpan: shifted,
      state: 'drifted',
      updatedAt: now,
    });
  }

  for (const u of untouched) {
    let shifted = u.lastSpan;
    for (const delta of descendingDeltas) {
      shifted = shiftSpan(shifted, delta);
    }
    nextEntries.push({
      ...u,
      lastSpan: shifted,
    });
  }

  nextEntries.sort((a, b) => a.lastSpan.startOffset - b.lastSpan.startOffset);

  return {
    documentId: params.documentId,
    baseVersion: params.documentVersion,
    edits: [...editsAscending].sort((a, b) => b.startOffset - a.startOffset),
    nextLedger: {
      schemaVersion: 2,
      documentId: params.documentId,
      entries: nextEntries,
      updatedAt: now,
    },
    appliedCount: editsAscending.length,
    skippedCount: drifted.length,
    driftedIds: drifted.map((d) => d.id),
  };
}

/**
 * Restores a single lie entry (identified by entryId or cursor offset) back to its original truth.
 */
export function buildSingleRestorePlan(params: {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly fullText: string;
  readonly languageId: string;
  readonly ledger: DocumentLedger;
  readonly parser: ICommentParser;
  readonly entryId?: string;
  readonly cursorOffset?: number;
  readonly now?: number;
}): EditPlan {
  const now = params.now ?? Date.now();
  let targetEntry: LieEntry | undefined;

  if (params.entryId) {
    targetEntry = params.ledger.entries.find((e) => e.id === params.entryId);
  } else if (params.cursorOffset !== undefined) {
    const offset = params.cursorOffset;
    targetEntry = params.ledger.entries.find(
      (e) =>
        e.state === 'lie' &&
        offset >= e.lastSpan.startOffset &&
        offset <= e.lastSpan.endOffset
    );
  }

  if (!targetEntry || targetEntry.state !== 'lie') {
    return {
      documentId: params.documentId,
      baseVersion: params.documentVersion,
      edits: [],
      nextLedger: params.ledger,
      appliedCount: 0,
      skippedCount: 0,
      driftedIds: [],
    };
  }

  const { located, drifted } = relocateEntries(
    params.fullText,
    params.languageId,
    [targetEntry],
    'lie',
    params.parser
  );

  if (located.length === 0) {
    const nextEntries = params.ledger.entries.map((e) =>
      e.id === targetEntry!.id ? { ...e, state: 'drifted' as const, updatedAt: now } : e
    );
    return {
      documentId: params.documentId,
      baseVersion: params.documentVersion,
      edits: [],
      nextLedger: { ...params.ledger, entries: nextEntries, updatedAt: now },
      appliedCount: 0,
      skippedCount: 1,
      driftedIds: drifted.map((d) => d.id),
    };
  }

  const matched = located[0]!;
  const edit: TextEditOp = {
    startOffset: matched.span.startOffset,
    endOffset: matched.span.endOffset,
    newText: targetEntry.truthRaw,
    expectedOldText: matched.currentText,
  };
  const delta = {
    rangeOffset: edit.startOffset,
    rangeLength: edit.endOffset - edit.startOffset,
    textLength: edit.newText.length,
  };

  const nextEntries = params.ledger.entries.map((e) => {
    if (e.id === targetEntry!.id) {
      return {
        ...e,
        lastSpan: {
          startOffset: edit.startOffset,
          endOffset: edit.startOffset + edit.newText.length,
        },
        state: 'truth' as const,
        updatedAt: now,
      };
    }
    return {
      ...e,
      lastSpan: shiftSpan(e.lastSpan, delta),
    };
  });

  return {
    documentId: params.documentId,
    baseVersion: params.documentVersion,
    edits: [edit],
    nextLedger: {
      schemaVersion: 2,
      documentId: params.documentId,
      entries: nextEntries,
      updatedAt: now,
    },
    appliedCount: 1,
    skippedCount: 0,
    driftedIds: [],
  };
}
