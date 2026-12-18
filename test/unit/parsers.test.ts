import { describe, expect, it } from 'vitest';
import { formatCommentReplacement } from '../../src/core/engine/commentFormatter.js';
import { ParserRegistry } from '../../src/parsers/registry.js';
import { DictionaryLieGenerator } from '../../src/providers/dictionary/liesDictionary.js';

const parser = new ParserRegistry();

describe('ParserRegistry & FSM Lexers', () => {
  it('parses JS/TS comments while protecting URLs in strings, regex literals, and template literals', () => {
    const code = [
      'const url = "https://example.com/a//b"; // trailing comment',
      "const single = '/* not a comment */';",
      'const regex1 = /https?:\\/\\//gi;',
      'const regex2 = /[\'"]/; // after regex',
      'const tpl = `hello // not comment ${/* inner real */ foo(`nested // nope`)} end`;',
      '    // indented standalone comment',
      '/**',
      ' * Calculates user score',
      ' * @param id user id',
      ' */',
      'export function score(id: string) { return id.length; }',
    ].join('\n');

    const comments = parser.parse(code, 'typescript');
    expect(comments.map((c) => c.cleanText)).toEqual([
      'trailing comment',
      'after regex',
      'inner real',
      'indented standalone comment',
      'Calculates user score\n@param id user id',
    ]);

    const indented = comments[3]!;
    expect(indented.indentation).toBe('    ');
    expect(indented.isInlineTrailing).toBe(false);
    // Span starts right at `//`, NOT before the 4 spaces
    expect(indented.rawText).toBe('// indented standalone comment');
    expect(indented.span.start.character).toBe(4);
  });

  it('parses JSX {/* ... */} comments and preserves braces', () => {
    const code = [
      'export function App() {',
      '  return (',
      '    <div>',
      '      {/* Render main header */}',
      '      <h1>Hello</h1>',
      '    </div>',
      '  );',
      '}',
    ].join('\n');

    const comments = parser.parse(code, 'typescriptreact');
    expect(comments).toHaveLength(1);
    expect(comments[0]!.kind).toBe('jsx');
    expect(comments[0]!.rawText).toBe('{/* Render main header */}');
    expect(comments[0]!.cleanText).toBe('Render main header');
    expect(formatCommentReplacement(comments[0]!, '同步量子渲染管线')).toBe(
      '{/* 同步量子渲染管线 */}'
    );
  });

  it('protects compiler, linter, license, and shebang directives by default', () => {
    const code = [
      '// @ts-expect-error legacy typing',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any',
      '/*! MIT License Header */',
      '// SPDX-License-Identifier: MIT',
      '// Normal business comment',
    ].join('\n');

    const filtered = parser.parse(code, 'typescript', { preserveDirectives: true });
    expect(filtered.map((c) => c.cleanText)).toEqual(['Normal business comment']);

    const all = parser.parse(code, 'typescript', { preserveDirectives: false });
    expect(all).toHaveLength(5);
    expect(all.filter((c) => c.isDirective)).toHaveLength(4);
  });

  it('handles Windows CRLF line endings without capturing \\r', () => {
    const code = 'const a = 1; // first\r\n  // second\r\nconst b = 2;\r\n';
    const comments = parser.parse(code, 'typescript');
    expect(comments).toHaveLength(2);
    expect(comments[0]!.rawText).toBe('// first');
    expect(comments[1]!.rawText).toBe('// second');
    expect(comments[0]!.rawText.includes('\r')).toBe(false);
    expect(comments[1]!.span.start.line).toBe(1);
  });

  it('handles Rust nested block comments and triple-slash doc comments', () => {
    const code = [
      '/// Outer doc comment',
      '/* outer /* nested inner */ still outer */',
      'fn main() {}',
    ].join('\n');

    const comments = parser.parse(code, 'rust');
    expect(comments).toHaveLength(2);
    expect(comments[0]!.syntax.open).toBe('///');
    expect(formatCommentReplacement(comments[0]!, '调度分布式光纤路由')).toBe(
      '/// 调度分布式光纤路由'
    );
    expect(comments[1]!.rawText).toBe('/* outer /* nested inner */ still outer */');
  });

  it('handles Go raw backtick strings safely', () => {
    const code = 's := `// not a comment /* nope */`\n// real go comment\n';
    const comments = parser.parse(code, 'go');
    expect(comments.map((c) => c.cleanText)).toEqual(['real go comment']);
  });

  it('handles Python triple-quoted strings, directives, and normal hash comments', () => {
    const code = [
      '# -*- coding: utf-8 -*-',
      'doc = """',
      '# inside triple quotes',
      '"""',
      'url = "http://x.y#anchor"  # real python comment',
      'x = 1  # noqa: E501',
    ].join('\n');

    const comments = parser.parse(code, 'python');
    expect(comments.map((c) => c.cleanText)).toEqual(['real python comment']);
  });

  it('handles Shell shebang, ${#arr}, $# without false positives', () => {
    const code = [
      '#!/usr/bin/env bash',
      'echo "count=${#arr[@]} args=$#" # real shell comment',
      "echo '# inside single quotes'",
    ].join('\n');

    const comments = parser.parse(code, 'shellscript');
    expect(comments.map((c) => c.cleanText)).toEqual(['real shell comment']);
  });

  it('handles Vue SFC with <script lang="ts">, <style lang="scss">, and commented-out tags in ascending order', () => {
    const code = [
      '<template>',
      '  <!-- header comment -->',
      '  <!-- <script> // ignored tag inside html comment </script> -->',
      '  <div>Hi</div>',
      '</template>',
      '<script lang="ts">',
      '  // ts comment in vue',
      '  const x = "https://example.com";',
      '</script>',
      '<style lang="scss">',
      '  // scss single line comment',
      '  /* scss block comment */',
      '  .a { color: red; }',
      '</style>',
    ].join('\n');

    const comments = parser.parse(code, 'vue');
    expect(comments.map((c) => c.cleanText)).toEqual([
      'header comment',
      '<script> // ignored tag inside html comment </script>',
      'ts comment in vue',
      'scss single line comment',
      'scss block comment',
    ]);

    // Strictly ascending by startOffset
    for (let i = 1; i < comments.length; i++) {
      expect(comments[i]!.span.startOffset).toBeGreaterThan(comments[i - 1]!.span.endOffset);
    }
  });

  it('handles SQL and Lua comments while protecting strings', () => {
    const sql = "SELECT '-- not comment' FROM users -- real sql\n/* sql block */";
    const sqlComments = parser.parse(sql, 'sql');
    expect(sqlComments.map((c) => c.cleanText)).toEqual(['real sql', 'sql block']);

    const lua = 'local s = [[-- not lua]]\n--[[ lua block ]]\n-- lua line';
    const luaComments = parser.parse(lua, 'lua');
    expect(luaComments.map((c) => c.cleanText)).toEqual(['lua block', 'lua line']);
  });

  it('prevents double indentation, preserves JSDoc multiline, and sanitizes closing delimiters', () => {
    const code = [
      '    // original indented comment',
      '    /**',
      '     * line one',
      '     * line two',
      '     */',
      '<!-- html note -->',
    ].join('\n');

    const comments = parser.parse(code, 'typescript');
    // Line comment: NO leading spaces prepended, newlines collapsed
    const lineOut = formatCommentReplacement(comments[0]!, '第一行\n第二行');
    expect(lineOut).toBe('// 第一行 第二行');

    // Multiline JSDoc: line 1 starts with `/**`, continuation lines use `    ` indentation, `*/` escaped
    const docOut = formatCommentReplacement(comments[1]!, '包含 */ 危险符\n第二行描述');
    expect(docOut).toBe('/**\n     * 包含 * / 危险符\n     * 第二行描述\n     */');

    const htmlComments = parser.parse('<!-- html note -->', 'html');
    expect(formatCommentReplacement(htmlComments[0]!, 'bad --> token')).toBe(
      '<!-- bad -- > token -->'
    );
  });

  it('merges duplicate dictionary keys instead of overwriting and supports custom entries', () => {
    const gen = new DictionaryLieGenerator({
      自定义测试键: ['专属自定义假话'],
    });
    expect(gen.generate('这是一个自定义测试键注释')).toBe('专属自定义假话');
    // Verify merged keys work deterministically across both early and late entries
    const first = gen.generate('优化算法性能', () => 0);
    const last = gen.generate('优化算法性能', () => 0.99);
    expect(first).not.toBe(last);
  });
});
