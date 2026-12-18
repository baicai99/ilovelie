import type { CommentKind, CommentNode, CommentSyntax } from '../../core/domain/types.js';
import { isDirectiveComment } from '../../core/engine/directiveGuard.js';
import {
  computeContextFingerprint,
  computeLineStarts,
  createTextSpan,
  extractLineIndentation,
} from '../../core/engine/hash.js';
import type { ParseOptions } from '../../core/ports/interfaces.js';

export interface CLikeLexerConfig {
  readonly allowLineComment: boolean;
  readonly allowBlockComment: boolean;
  readonly nestedBlockComments?: boolean;
  readonly allowTemplateLiterals?: boolean;
  readonly allowRegexLiterals?: boolean;
  readonly allowJsxComments?: boolean;
  readonly allowBacktickRawString?: boolean;
  readonly allowHashLineComment?: boolean;
  readonly allowTripleSlashDoc?: boolean;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'await',
  'yield',
  'new',
  'else',
  'do',
  'export',
  'default',
]);

const REGEX_PRECEDING_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '&',
  '|',
  '?',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '<',
  '>',
]);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function cleanBlockBody(rawInner: string, isDoc: boolean): string {
  const lines = rawInner.split(/\r?\n/);
  if (lines.length === 1) {
    return (lines[0] ?? '').trim();
  }
  const cleaned = lines.map((line) => {
    const trimmed = line.trim();
    if (isDoc || trimmed.startsWith('*')) {
      return trimmed.replace(/^\*\s?/, '');
    }
    return trimmed;
  });
  // Drop leading/trailing empty lines created by opening/closing delimiters
  while (cleaned.length > 0 && cleaned[0] === '') {
    cleaned.shift();
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '') {
    cleaned.pop();
  }
  return cleaned.join('\n').trim();
}

export function lexCLikeComments(
  source: string,
  languageId: string,
  config: CLikeLexerConfig,
  options?: ParseOptions,
  regionContext?: {
    readonly fullText: string;
    readonly lineStarts: readonly number[];
    readonly baseOffset: number;
  }
): CommentNode[] {
  const fullText = regionContext?.fullText ?? source;
  const lineStarts = regionContext?.lineStarts ?? computeLineStarts(fullText);
  const baseOffset = regionContext?.baseOffset ?? 0;
  const preserveDirectives = options?.preserveDirectives ?? true;

  const nodes: CommentNode[] = [];
  const len = source.length;
  let i = 0;

  // Stack for JS/TS template literal `${ ... }` brace nesting depth
  const templateBraceStack: number[] = [];
  // Track previous significant token to distinguish regex literal from division
  let canStartRegex = true;

  const pushNode = (
    localStart: number,
    localEnd: number,
    kind: CommentKind,
    syntax: CommentSyntax,
    cleanText: string
  ) => {
    const startOffset = baseOffset + localStart;
    const endOffset = baseOffset + localEnd;
    const rawText = source.slice(localStart, localEnd);
    const span = createTextSpan(lineStarts, startOffset, endOffset);
    const { indentation, isInlineTrailing } = extractLineIndentation(
      fullText,
      lineStarts,
      span.start.line,
      startOffset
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
      contextFingerprint: computeContextFingerprint(fullText, startOffset, endOffset),
    });
  };

  while (i < len) {
    const ch = source[i]!;
    const next = source[i + 1] ?? '';

    // 1. Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    // 2. JSX comment: {/* ... */}
    if (config.allowJsxComments && ch === '{' && next === '/' && source[i + 2] === '*') {
      const start = i;
      i += 3;
      let closed = false;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          const closeBlockEnd = i + 2;
          let k = closeBlockEnd;
          while (k < len && (source[k] === ' ' || source[k] === '\t' || source[k] === '\r' || source[k] === '\n')) {
            k++;
          }
          if (source[k] === '}') {
            const inner = source.slice(start + 3, i);
            i = k + 1;
            pushNode(
              start,
              i,
              'jsx',
              { open: '{/*', close: '*/}' },
              cleanBlockBody(inner, false)
            );
            closed = true;
            break;
          }
          i += 2;
          continue;
        }
        i++;
      }
      if (closed) {
        continue;
      }
      // Unclosed JSX block: backtrack to normal '{'
      i = start + 1;
      canStartRegex = true;
      continue;
    }

    // 3. Single-quoted or double-quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len) {
        const c = source[i]!;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === '\n') {
          // Unterminated string on line; avoid swallowing rest of file
          i++;
          break;
        }
        i++;
      }
      canStartRegex = false;
      continue;
    }

    // 4. Backtick raw string (Go) or JS/TS template literal
    if (ch === '`') {
      if (config.allowBacktickRawString) {
        i++;
        while (i < len && source[i] !== '`') {
          i++;
        }
        if (i < len) {
          i++;
        }
        canStartRegex = false;
        continue;
      }
      if (config.allowTemplateLiterals) {
        i++;
        while (i < len) {
          const c = source[i]!;
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === '`') {
            i++;
            canStartRegex = false;
            break;
          }
          if (c === '$' && source[i + 1] === '{') {
            i += 2;
            templateBraceStack.push(0);
            canStartRegex = true;
            break;
          }
          i++;
        }
        continue;
      }
    }

    // 5. Template literal brace tracking
    if (config.allowTemplateLiterals && templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1] =
          (templateBraceStack[templateBraceStack.length - 1] ?? 0) + 1;
        i++;
        canStartRegex = true;
        continue;
      }
      if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1] ?? 0;
        if (depth === 0) {
          templateBraceStack.pop();
          i++;
          // Resume scanning template literal body
          while (i < len) {
            const c = source[i]!;
            if (c === '\\') {
              i += 2;
              continue;
            }
            if (c === '`') {
              i++;
              canStartRegex = false;
              break;
            }
            if (c === '$' && source[i + 1] === '{') {
              i += 2;
              templateBraceStack.push(0);
              canStartRegex = true;
              break;
            }
            i++;
          }
          continue;
        } else {
          templateBraceStack[templateBraceStack.length - 1] = depth - 1;
          i++;
          canStartRegex = false;
          continue;
        }
      }
    }

    // 6. Line comments: // (or ///, //!)
    if (config.allowLineComment && ch === '/' && next === '/') {
      const start = i;
      let open = '//';
      if (config.allowTripleSlashDoc && (source[i + 2] === '/' || source[i + 2] === '!')) {
        open = source.slice(i, i + 3);
        i += 3;
      } else {
        i += 2;
      }
      const bodyStart = i;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
      }
      const body = source.slice(bodyStart, i).trim();
      pushNode(start, i, 'line', { open }, body);
      continue;
    }

    // 7. PHP-style # line comment
    if (config.allowHashLineComment && ch === '#') {
      const start = i;
      i++;
      const bodyStart = i;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
      }
      const body = source.slice(bodyStart, i).trim();
      pushNode(start, i, 'line', { open: '#' }, body);
      continue;
    }

    // 8. Block & Doc comments: /* ... */ or /** ... */
    if (config.allowBlockComment && ch === '/' && next === '*') {
      const start = i;
      const isDoc = source[i + 2] === '*' && source[i + 3] !== '/';
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (config.nestedBlockComments && source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
          continue;
        }
        if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
          continue;
        }
        i++;
      }
      const rawInner = source.slice(start + (isDoc ? 3 : 2), Math.max(start + 2, i - 2));
      const clean = cleanBlockBody(rawInner, isDoc);
      const syntax: CommentSyntax = isDoc
        ? { open: '/**', close: '*/', linePrefix: ' * ' }
        : { open: '/*', close: '*/' };
      pushNode(start, i, isDoc ? 'doc' : 'block', syntax, clean);
      continue;
    }

    // 9. JS/TS Regex literal: /pattern/flags
    if (config.allowRegexLiterals && ch === '/' && canStartRegex) {
      let j = i + 1;
      let inCharClass = false;
      let validRegex = false;
      while (j < len) {
        const c = source[j]!;
        if (c === '\n' || c === '\r') {
          break;
        }
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '[') {
          inCharClass = true;
          j++;
          continue;
        }
        if (c === ']' && inCharClass) {
          inCharClass = false;
          j++;
          continue;
        }
        if (c === '/' && !inCharClass) {
          j++;
          while (j < len && /[a-z]/i.test(source[j]!)) {
            j++;
          }
          validRegex = true;
          break;
        }
        j++;
      }
      if (validRegex) {
        i = j;
        canStartRegex = false;
        continue;
      }
    }

    // 10. Identifiers / keywords (to track regex context)
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(source[i]!)) {
        i++;
      }
      const word = source.slice(start, i);
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word);
      continue;
    }

    // 11. Numbers
    if (ch >= '0' && ch <= '9') {
      i++;
      while (i < len && /[0-9a-fA-FxXoObB_.]/.test(source[i]!)) {
        i++;
      }
      canStartRegex = false;
      continue;
    }

    // 12. Punctuation / operators
    if (ch === ')' || ch === ']' || ch === '}') {
      canStartRegex = false;
    } else if (REGEX_PRECEDING_PUNCT.has(ch)) {
      canStartRegex = true;
    }
    i++;
  }

  return nodes;
}
