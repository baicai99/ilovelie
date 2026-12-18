import { createHash, randomUUID } from 'node:crypto';
import type { TextPosition, TextSpan } from '../domain/types.js';

export function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function generateEntryId(): string {
  return randomUUID();
}

export function computeContextFingerprint(
  fullText: string,
  startOffset: number,
  endOffset: number
): string {
  const windowSize = 96;
  const beforeRaw = fullText.slice(Math.max(0, startOffset - windowSize), startOffset);
  const afterRaw = fullText.slice(endOffset, Math.min(fullText.length, endOffset + windowSize));
  const beforeNorm = beforeRaw.replace(/\s+/g, ' ').trim().slice(-48);
  const afterNorm = afterRaw.replace(/\s+/g, ' ').trim().slice(0, 48);
  return hashText(`${beforeNorm}\u0000${afterNorm}`).slice(0, 12);
}

export function computeLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToPosition(lineStarts: readonly number[], offset: number): TextPosition {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const lineStart = lineStarts[mid] ?? 0;
    if (lineStart <= offset) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  const line = Math.max(0, high);
  const lineStart = lineStarts[line] ?? 0;
  return {
    line,
    character: offset - lineStart,
  };
}

export function createTextSpan(
  lineStarts: readonly number[],
  startOffset: number,
  endOffset: number
): TextSpan {
  return {
    startOffset,
    endOffset,
    start: offsetToPosition(lineStarts, startOffset),
    end: offsetToPosition(lineStarts, endOffset),
  };
}

export function extractLineIndentation(
  text: string,
  lineStarts: readonly number[],
  startLine: number,
  startOffset: number
): { indentation: string; isInlineTrailing: boolean } {
  const lineStart = lineStarts[startLine] ?? 0;
  const beforeComment = text.slice(lineStart, startOffset);
  if (/^[ \t]*$/.test(beforeComment)) {
    return { indentation: beforeComment, isInlineTrailing: false };
  }
  const leadingMatch = /^[ \t]*/.exec(beforeComment);
  return {
    indentation: leadingMatch ? leadingMatch[0] : '',
    isInlineTrailing: true,
  };
}
