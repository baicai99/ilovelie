import type { CommentNode } from '../../core/domain/types.js';
import { isDirectiveComment } from '../../core/engine/directiveGuard.js';
import {
  computeContextFingerprint,
  computeLineStarts,
  createTextSpan,
  extractLineIndentation,
} from '../../core/engine/hash.js';
import type { ParseOptions } from '../../core/ports/interfaces.js';
import { type CLikeLexerConfig, lexCLikeComments } from './cLikeLexer.js';

function resolveScriptConfig(langAttr: string): { langId: string; config: CLikeLexerConfig } {
  const lower = langAttr.toLowerCase();
  const isJsx = lower === 'jsx' || lower === 'tsx';
  const langId =
    lower === 'ts' || lower === 'typescript'
      ? 'typescript'
      : lower === 'tsx'
        ? 'typescriptreact'
        : lower === 'jsx'
          ? 'javascriptreact'
          : 'javascript';
  return {
    langId,
    config: {
      allowLineComment: true,
      allowBlockComment: true,
      allowTemplateLiterals: true,
      allowRegexLiterals: true,
      allowJsxComments: isJsx,
    },
  };
}

function resolveStyleConfig(langAttr: string): { langId: string; config: CLikeLexerConfig } {
  const lower = langAttr.toLowerCase();
  if (lower === 'scss' || lower === 'less' || lower === 'stylus') {
    return {
      langId: lower,
      config: {
        allowLineComment: true,
        allowBlockComment: true,
      },
    };
  }
  return {
    langId: 'css',
    config: {
      allowLineComment: false,
      allowBlockComment: true,
    },
  };
}

/**
 * Region-routing lexer for HTML / XML / SVG / Vue SFC / Svelte / Astro.
 * - Ignores <script>/<style> tags inside HTML comments <!-- ... -->
 * - Routes embedded <script> and <style> regions to the appropriate C-like FSM lexer
 *   while preserving exact full-document offsets and strict offset ascending order.
 */
export function lexMarkupComments(
  source: string,
  languageId: string,
  options?: ParseOptions
): CommentNode[] {
  const lineStarts = computeLineStarts(source);
  const preserveDirectives = options?.preserveDirectives ?? true;
  const nodes: CommentNode[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    // 1. HTML comment: <!-- ... -->
    if (source.startsWith('<!--', i)) {
      const start = i;
      const closeIdx = source.indexOf('-->', i + 4);
      const end = closeIdx === -1 ? len : closeIdx + 3;
      const cleanText = source.slice(start + 4, closeIdx === -1 ? len : closeIdx).trim();
      const rawText = source.slice(start, end);
      const span = createTextSpan(lineStarts, start, end);
      const { indentation, isInlineTrailing } = extractLineIndentation(
        source,
        lineStarts,
        span.start.line,
        start
      );
      const directive = isDirectiveComment(rawText, cleanText, languageId);
      if (!(preserveDirectives && directive)) {
        nodes.push({
          span,
          rawText,
          cleanText,
          kind: 'html',
          languageId,
          syntax: { open: '<!--', close: '-->' },
          indentation,
          isInlineTrailing,
          isDirective: directive,
          contextFingerprint: computeContextFingerprint(source, start, end),
        });
      }
      i = end;
      continue;
    }

    // 2. Embedded <script ...> or <style ...> regions
    if (source[i] === '<') {
      const tagMatch = /^<(script|style)(\s[^>]*)?>/i.exec(source.slice(i));
      if (tagMatch) {
        const tagName = tagMatch[1]!.toLowerCase();
        const attrs = tagMatch[2] ?? '';
        const contentStart = i + tagMatch[0].length;
        const closeTagRegex = new RegExp(`</${tagName}\\s*>`, 'i');
        const closeMatch = closeTagRegex.exec(source.slice(contentStart));
        const contentEnd = closeMatch ? contentStart + closeMatch.index : len;
        const innerSource = source.slice(contentStart, contentEnd);

        const langMatch = /\blang\s*=\s*["']([^"']+)["']/i.exec(attrs);
        const langAttr = langMatch?.[1] ?? '';

        const resolved =
          tagName === 'script' ? resolveScriptConfig(langAttr) : resolveStyleConfig(langAttr);

        const subNodes = lexCLikeComments(innerSource, resolved.langId, resolved.config, options, {
          fullText: source,
          lineStarts,
          baseOffset: contentStart,
        });
        nodes.push(...subNodes);

        i = closeMatch ? contentEnd + closeMatch[0].length : len;
        continue;
      }
    }

    i++;
  }

  nodes.sort((a, b) => a.span.startOffset - b.span.startOffset);
  return nodes;
}
