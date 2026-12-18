import type { CommentKind, CommentNode, CommentSyntax } from '../../core/domain/types.js';
import { isDirectiveComment } from '../../core/engine/directiveGuard.js';
import {
  computeContextFingerprint,
  computeLineStarts,
  createTextSpan,
  extractLineIndentation,
} from '../../core/engine/hash.js';
import type { ParseOptions } from '../../core/ports/interfaces.js';

export interface SqlLuaConfig {
  readonly allowSlashStarBlock?: boolean;
  readonly allowLuaLongBracket?: boolean;
}

/**
 * FSM lexer for `--` comment languages (SQL, Lua, Haskell).
 */
export function lexSqlLuaComments(
  source: string,
  languageId: string,
  config: SqlLuaConfig,
  options?: ParseOptions
): CommentNode[] {
  const lineStarts = computeLineStarts(source);
  const preserveDirectives = options?.preserveDirectives ?? true;
  const nodes: CommentNode[] = [];
  const len = source.length;
  let i = 0;

  const pushNode = (
    start: number,
    end: number,
    kind: CommentKind,
    syntax: CommentSyntax,
    cleanText: string
  ) => {
    const rawText = source.slice(start, end);
    const span = createTextSpan(lineStarts, start, end);
    const { indentation, isInlineTrailing } = extractLineIndentation(
      source,
      lineStarts,
      span.start.line,
      start
    );
    const directive = isDirectiveComment(rawText, cleanText, languageId);
    if (preserveDirectives && directive) {
      return;
    }
    nodes.push({
      span,
      rawText,
      cleanText,
      kind,
      languageId,
      syntax,
      indentation,
      isInlineTrailing,
      isDirective: directive,
      contextFingerprint: computeContextFingerprint(source, start, end),
    });
  };

  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1] ?? '';

    // 1. Single or double quoted strings (SQL uses '' escape; Lua uses \ escape)
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      while (i < len) {
        const c = source[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          if (source[i + 1] === quote) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // 2. Lua long bracket string [[ ... ]]
    if (config.allowLuaLongBracket && ch === '[' && (next === '[' || next === '=')) {
      let eqCount = 0;
      let j = i + 1;
      while (j < len && source[j] === '=') {
        eqCount++;
        j++;
      }
      if (source[j] === '[') {
        const closeSeq = `]${'='.repeat(eqCount)}]`;
        const closeIdx = source.indexOf(closeSeq, j + 1);
        i = closeIdx === -1 ? len : closeIdx + closeSeq.length;
        continue;
      }
    }

    // 3. Lua block comment: --[[ ... ]] or --[=[ ... ]=]
    if (config.allowLuaLongBracket && ch === '-' && next === '-' && source[i + 2] === '[') {
      let eqCount = 0;
      let j = i + 3;
      while (j < len && source[j] === '=') {
        eqCount++;
        j++;
      }
      if (source[j] === '[') {
        const start = i;
        const open = source.slice(start, j + 1);
        const close = `]${'='.repeat(eqCount)}]`;
        const closeIdx = source.indexOf(close, j + 1);
        const end = closeIdx === -1 ? len : closeIdx + close.length;
        const body = source.slice(j + 1, closeIdx === -1 ? len : closeIdx).trim();
        i = end;
        pushNode(start, end, 'block', { open, close }, body);
        continue;
      }
    }

    // 4. Line comment: --
    if (ch === '-' && next === '-') {
      const start = i;
      i += 2;
      const bodyStart = i;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
      }
      const body = source.slice(bodyStart, i).trim();
      pushNode(start, i, 'line', { open: '--' }, body);
      continue;
    }

    // 5. SQL block comment: /* ... */
    if (config.allowSlashStarBlock && ch === '/' && next === '*') {
      const start = i;
      i += 2;
      const bodyStart = i;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i++;
      }
      const bodyEnd = i;
      if (i < len) {
        i += 2;
      }
      const body = source.slice(bodyStart, bodyEnd).trim();
      pushNode(start, i, 'block', { open: '/*', close: '*/' }, body);
      continue;
    }

    i++;
  }

  return nodes;
}
