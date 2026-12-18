import type { CommentNode } from '../../core/domain/types.js';
import { isDirectiveComment } from '../../core/engine/directiveGuard.js';
import {
  computeContextFingerprint,
  computeLineStarts,
  createTextSpan,
  extractLineIndentation,
} from '../../core/engine/hash.js';
import type { ParseOptions } from '../../core/ports/interfaces.js';

export interface HashLexerConfig {
  readonly allowTripleQuotes?: boolean;
  readonly shellStyle?: boolean;
  readonly rubyStyle?: boolean;
}

/**
 * FSM lexer for hash-comment languages (Python, Ruby, Shell/Bash, YAML, TOML, Dockerfile, Makefile, Perl, R).
 * Protects single/double strings, Python triple-quoted strings (""" / '''),
 * Shell parameter expansions (${#var}, $#), Ruby interpolation (#{...}), and CRLF endings.
 */
export function lexHashComments(
  source: string,
  languageId: string,
  config: HashLexerConfig,
  options?: ParseOptions
): CommentNode[] {
  const lineStarts = computeLineStarts(source);
  const preserveDirectives = options?.preserveDirectives ?? true;
  const nodes: CommentNode[] = [];
  const len = source.length;
  let i = 0;

  const pushLineComment = (start: number, end: number) => {
    const rawText = source.slice(start, end);
    const cleanText = rawText.slice(1).trim();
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
      kind: 'line',
      languageId,
      syntax: { open: '#' },
      indentation,
      isInlineTrailing,
      isDirective: directive,
      contextFingerprint: computeContextFingerprint(source, start, end),
    });
  };

  while (i < len) {
    const ch = source[i]!;

    // 1. Python triple-quoted strings (with optional r/f/b/u prefix)
    if (config.allowTripleQuotes) {
      if (
        (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') ||
        (ch === "'" && source[i + 1] === "'" && source[i + 2] === "'")
      ) {
        const q = ch;
        i += 3;
        while (i < len) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === q && source[i + 1] === q && source[i + 2] === q) {
            i += 3;
            break;
          }
          i++;
        }
        continue;
      }
    }

    // 2. Single / double quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const allowEscape = !(config.shellStyle && quote === "'");
      i++;
      while (i < len) {
        const c = source[i]!;
        if (allowEscape && c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        if (c === '\n' && !config.shellStyle) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // 3. Shell parameter expansions: ${#arr}, $#, etc.
    if (config.shellStyle && ch === '$') {
      if (source[i + 1] === '#') {
        i += 2;
        continue;
      }
      if (source[i + 1] === '{') {
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === '{') {
            depth++;
          } else if (source[i] === '}') {
            depth--;
          }
          i++;
        }
        continue;
      }
    }

    // 4. Ruby string interpolation outside quotes / edge safety
    if (config.rubyStyle && ch === '#' && source[i + 1] === '{') {
      i += 2;
      continue;
    }

    // 5. Hash comment
    if (ch === '#') {
      // In Shell/YAML, a `#` immediately glued after a non-whitespace character (e.g. `foo#bar` or `http://a#b`) is not a comment unless at line start or preceded by whitespace/operator
      const prev = i > 0 ? source[i - 1]! : '\n';
      if (
        (config.shellStyle || languageId === 'yaml') &&
        !/[\s;()[\]{}|&,]/.test(prev) &&
        !(i === 0 && source[1] === '!')
      ) {
        i++;
        continue;
      }
      const start = i;
      i++;
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
      }
      pushLineComment(start, i);
      continue;
    }

    i++;
  }

  return nodes;
}
