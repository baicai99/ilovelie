/**
 * Zero-dependency, fault-tolerant structured JSON response parser & sanitizer.
 * - Strips <think>...</think> / <reasoning>...</reasoning> blocks from reasoning models
 * - Extracts JSON from Markdown fences or outermost JSON structure
 * - Validates items with lightweight type guards so one malformed item never ruins valid items
 * - Cleans stray outer delimiters without mangling valid URLs (e.g. https://) inside text
 */

export function sanitizeLieText(raw: string, allowMultiline = false): string {
  let text = raw.trim();

  // Strip matching outer quotes/backticks
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('`') && text.endsWith('`'))
  ) {
    text = text.slice(1, -1).trim();
  }

  // Strip leading comment openers ONLY at the start of text (never touch middle `https://`)
  text = text
    .replace(/^(\{\/\*|\/\*\*|\/\*|\/\/\/|\/\/!|\/\/|<!--|--\[\[|--|#)\s*/, '')
    .replace(/\s*(\*\/\}|\*\/|-->|\]\])$/, '')
    .trim();

  if (!allowMultiline) {
    text = text.replace(/\r?\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  return text;
}

function stripReasoningBlocks(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .trim();
}

function extractJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) {
    return candidates;
  }

  // 1. Markdown fenced JSON blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const body = match[1]?.trim();
    if (body) {
      candidates.push(body);
    }
  }

  // 2. Raw text as-is
  candidates.push(trimmed);

  // 3. Outermost {...} slice
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  // 4. Outermost [...] slice (some models emit array directly)
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  return candidates;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function parseLieBatchOutput(
  rawText: string,
  expectedItems: ReadonlyArray<{ readonly id: number; readonly multiline: boolean }>
): Map<number, string> {
  const result = new Map<number, string>();
  const expectedMap = new Map<number, boolean>(
    expectedItems.map((item) => [item.id, item.multiline])
  );

  const cleaned = stripReasoningBlocks(rawText);
  const candidates = extractJsonCandidates(cleaned);

  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }

    let rawArray: unknown[] | undefined;
    if (Array.isArray(parsed)) {
      rawArray = parsed;
    } else if (isRecord(parsed) && Array.isArray(parsed.items)) {
      rawArray = parsed.items;
    } else if (isRecord(parsed) && Array.isArray(parsed.lies)) {
      rawArray = parsed.lies;
    }

    if (!rawArray) {
      continue;
    }

    for (const item of rawArray) {
      if (!isRecord(item)) {
        continue;
      }
      const idVal = typeof item.id === 'number' ? item.id : Number(item.id);
      if (!Number.isInteger(idVal) || !expectedMap.has(idVal)) {
        continue;
      }
      const lieVal =
        typeof item.lie === 'string'
          ? item.lie
          : typeof item.text === 'string'
            ? item.text
            : typeof item.content === 'string'
              ? item.content
              : undefined;
      if (!lieVal) {
        continue;
      }
      const sanitized = sanitizeLieText(lieVal, expectedMap.get(idVal) ?? false);
      if (sanitized) {
        result.set(idVal, sanitized);
      }
    }

    if (result.size > 0) {
      return result;
    }
  }

  // Fallback for single-item requests if a weak model returned plain text instead of JSON
  if (expectedItems.length === 1 && cleaned && !cleaned.startsWith('{') && !cleaned.startsWith('[')) {
    const only = expectedItems[0]!;
    const fallbackText = sanitizeLieText(cleaned, only.multiline);
    if (fallbackText) {
      result.set(only.id, fallbackText);
    }
  }

  return result;
}
