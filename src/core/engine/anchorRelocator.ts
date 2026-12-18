import type { CommentNode, LieEntry, OffsetSpan } from '../domain/types.js';
import type { ICommentParser } from '../ports/interfaces.js';
import { hashText } from './hash.js';

export interface RelocatedEntry {
  readonly entry: LieEntry;
  readonly span: OffsetSpan;
  readonly currentText: string;
  readonly matchedStage: 1 | 2 | 3;
}

export interface RelocationResult {
  readonly located: readonly RelocatedEntry[];
  readonly drifted: readonly LieEntry[];
}

function overlapsAny(span: OffsetSpan, used: readonly OffsetSpan[]): boolean {
  return used.some(
    (other) => span.startOffset < other.endOffset && span.endOffset > other.startOffset
  );
}

/**
 * 3-stage anchor relocation:
 *   Stage 1: O(1) hash verification at `entry.lastSpan`
 *   Stage 2: Re-parse comments and match ONLY within valid comment nodes by content hash
 *   Stage 3: Disambiguate identical comments via `contextFingerprint` + nearest offset distance
 *
 * Guarantees strict 1-to-1 non-overlapping assignment and NEVER matches inside strings or code.
 */
export function relocateEntries(
  fullText: string,
  languageId: string,
  entries: readonly LieEntry[],
  expectedTarget: 'lie' | 'truth',
  parser: ICommentParser
): RelocationResult {
  const located: RelocatedEntry[] = [];
  const drifted: LieEntry[] = [];
  const usedSpans: OffsetSpan[] = [];
  const unresolved: LieEntry[] = [];

  // Stage 1: direct span verification
  for (const entry of entries) {
    const expectedHash = expectedTarget === 'lie' ? entry.lieHash : entry.truthHash;
    const expectedRaw = expectedTarget === 'lie' ? entry.lieRaw : entry.truthRaw;
    const { startOffset, endOffset } = entry.lastSpan;

    if (
      startOffset >= 0 &&
      endOffset >= startOffset &&
      endOffset <= fullText.length &&
      !overlapsAny(entry.lastSpan, usedSpans)
    ) {
      const slice = fullText.slice(startOffset, endOffset);
      if (slice === expectedRaw && hashText(slice) === expectedHash) {
        usedSpans.push(entry.lastSpan);
        located.push({
          entry,
          span: entry.lastSpan,
          currentText: slice,
          matchedStage: 1,
        });
        continue;
      }
    }
    unresolved.push(entry);
  }

  if (unresolved.length === 0) {
    return { located, drifted };
  }

  // Stage 2 & 3: parse document comments (include directives too in case user toggled preserveDirectives)
  const parsedComments = parser.parse(fullText, languageId, { preserveDirectives: false });
  const hashBuckets = new Map<string, CommentNode[]>();
  for (const node of parsedComments) {
    if (overlapsAny(node.span, usedSpans)) {
      continue;
    }
    const h = hashText(node.rawText);
    const list = hashBuckets.get(h);
    if (list) {
      list.push(node);
    } else {
      hashBuckets.set(h, [node]);
    }
  }

  const claimedNodeSpans = new Set<number>();

  for (const entry of unresolved) {
    const expectedHash = expectedTarget === 'lie' ? entry.lieHash : entry.truthHash;
    const expectedRaw = expectedTarget === 'lie' ? entry.lieRaw : entry.truthRaw;
    const candidates = (hashBuckets.get(expectedHash) ?? []).filter(
      (node) =>
        !claimedNodeSpans.has(node.span.startOffset) &&
        node.rawText === expectedRaw &&
        !overlapsAny(node.span, usedSpans)
    );

    if (candidates.length === 0) {
      drifted.push(entry);
      continue;
    }

    if (candidates.length === 1) {
      const matched = candidates[0]!;
      claimedNodeSpans.add(matched.span.startOffset);
      usedSpans.push(matched.span);
      located.push({
        entry,
        span: { startOffset: matched.span.startOffset, endOffset: matched.span.endOffset },
        currentText: matched.rawText,
        matchedStage: 2,
      });
      continue;
    }

    // Stage 3: multiple identical comments -> prefer matching contextFingerprint, then closest offset
    const scored = candidates
      .map((node) => ({
        node,
        fpMatch: node.contextFingerprint === entry.contextFingerprint ? 0 : 1,
        distance: Math.abs(node.span.startOffset - entry.lastSpan.startOffset),
      }))
      .sort((a, b) => a.fpMatch - b.fpMatch || a.distance - b.distance);

    const best = scored[0]!.node;
    claimedNodeSpans.add(best.span.startOffset);
    usedSpans.push(best.span);
    located.push({
      entry,
      span: { startOffset: best.span.startOffset, endOffset: best.span.endOffset },
      currentText: best.rawText,
      matchedStage: 3,
    });
  }

  return { located, drifted };
}
