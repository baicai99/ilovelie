import type { CommentNode, DocumentEol } from '../domain/types.js';

function sanitizeSingleLine(text: string): string {
  return text
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeBlockBody(text: string, closeToken: string): string {
  if (closeToken === '*/') {
    return text.replace(/\*\//g, '* /');
  }
  if (closeToken === '-->') {
    return text.replace(/-->/g, '-- >');
  }
  if (closeToken === ']]') {
    return text.replace(/\]\]/g, '] ]');
  }
  return text;
}

/**
 * Formats a replacement comment body strictly matching the original comment's syntax.
 *
 * CRITICAL INVARIANT:
 * `node.span.startOffset` starts at the opening delimiter (never before leading indentation).
 * Therefore line 1 NEVER gets `node.indentation` prepended; `node.indentation` is ONLY used
 * to align continuation lines on multi-line comments. This prevents the v1.1.0 double-indent bug.
 */
export function formatCommentReplacement(
  node: CommentNode,
  newBody: string,
  eol: DocumentEol = '\n'
): string {
  const trimmedBody = newBody.trim();
  const { syntax, indentation, kind } = node;

  // 1. Line comment (//, #, --, ///, //!)
  if (kind === 'line') {
    const safeLine = sanitizeSingleLine(trimmedBody);
    return safeLine ? `${syntax.open} ${safeLine}` : syntax.open;
  }

  // 2. JSX comment ({/* ... */})
  if (kind === 'jsx') {
    const safeBody = sanitizeBlockBody(trimmedBody, '*/');
    const wasMultiline = node.rawText.includes('\n');
    if (!wasMultiline && !safeBody.includes('\n')) {
      return `{/* ${safeBody} */}`;
    }
    const lines = safeBody.split(/\r?\n/).map((line) => line.trim());
    const inner = lines.map((line) => `${indentation}  ${line}`).join(eol);
    return `{/*${eol}${inner}${eol}${indentation}*/}`;
  }

  // 3. HTML / XML comment (<!-- ... -->)
  if (kind === 'html') {
    const safeBody = sanitizeBlockBody(trimmedBody, '-->');
    const wasMultiline = node.rawText.includes('\n');
    if (!wasMultiline && !safeBody.includes('\n')) {
      return `<!-- ${safeBody} -->`;
    }
    const lines = safeBody.split(/\r?\n/).map((line) => line.trim());
    const inner = lines.map((line) => `${indentation}  ${line}`).join(eol);
    return `<!--${eol}${inner}${eol}${indentation}-->`;
  }

  // 4. Doc comment (/** ... */)
  if (kind === 'doc') {
    const safeBody = sanitizeBlockBody(trimmedBody, '*/');
    const wasMultiline = node.rawText.includes('\n');
    if (!wasMultiline && !safeBody.includes('\n')) {
      return `/** ${safeBody} */`;
    }
    const lines = safeBody.split(/\r?\n/).map((line) => line.trim());
    const prefix = syntax.linePrefix ?? ' * ';
    const inner = lines
      .map((line) => (line ? `${indentation}${prefix}${line}` : `${indentation} *`))
      .join(eol);
    return `/**${eol}${inner}${eol}${indentation} */`;
  }

  // 5. Generic block comment (/* ... */, --[[ ... ]], etc.)
  const closeToken = syntax.close ?? '*/';
  const safeBody = sanitizeBlockBody(trimmedBody, closeToken);
  const wasMultiline = node.rawText.includes('\n');
  if (!wasMultiline && !safeBody.includes('\n')) {
    return `${syntax.open} ${safeBody} ${closeToken}`;
  }
  const lines = safeBody.split(/\r?\n/).map((line) => line.trim());
  const useStarPrefix = syntax.open === '/*' && (syntax.linePrefix !== undefined || /\n[ \t]*\*/.test(node.rawText));
  if (useStarPrefix) {
    const inner = lines
      .map((line) => (line ? `${indentation} * ${line}` : `${indentation} *`))
      .join(eol);
    return `/*${eol}${inner}${eol}${indentation} */`;
  }
  const inner = lines.map((line) => `${indentation}  ${line}`).join(eol);
  return `${syntax.open}${eol}${inner}${eol}${indentation}${closeToken}`;
}
