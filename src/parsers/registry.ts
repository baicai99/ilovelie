import type { CommentNode } from '../core/domain/types.js';
import type { ICommentParser, ParseOptions } from '../core/ports/interfaces.js';
import { type CLikeLexerConfig, lexCLikeComments } from './fsm/cLikeLexer.js';
import { lexHashComments } from './fsm/hashLexer.js';
import { lexMarkupComments } from './fsm/markupLexer.js';
import { lexSqlLuaComments } from './fsm/sqlLuaLexer.js';

const JS_TS_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
  allowTemplateLiterals: true,
  allowRegexLiterals: true,
};

const JSX_TSX_CONFIG: CLikeLexerConfig = {
  ...JS_TS_CONFIG,
  allowJsxComments: true,
};

const STANDARD_C_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
};

const RUST_SWIFT_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
  nestedBlockComments: true,
  allowTripleSlashDoc: true,
};

const GO_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
  allowBacktickRawString: true,
};

const PHP_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
  allowHashLineComment: true,
};

const CSHARP_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
  allowTripleSlashDoc: true,
};

const CSS_CONFIG: CLikeLexerConfig = {
  allowLineComment: false,
  allowBlockComment: true,
};

const SCSS_LESS_CONFIG: CLikeLexerConfig = {
  allowLineComment: true,
  allowBlockComment: true,
};

/**
 * Multi-language comment parser registry routing VS Code language IDs to dedicated FSM lexers.
 * Zero vscode dependency — 100% unit-testable in pure Node.js.
 */
export class ParserRegistry implements ICommentParser {
  parse(text: string, languageId: string, options?: ParseOptions): CommentNode[] {
    const lang = languageId.toLowerCase();

    switch (lang) {
      // JavaScript / TypeScript family
      case 'javascript':
      case 'typescript':
        return lexCLikeComments(text, lang, JS_TS_CONFIG, options);
      case 'javascriptreact':
      case 'typescriptreact':
        return lexCLikeComments(text, lang, JSX_TSX_CONFIG, options);

      // C-like compiled & JVM languages
      case 'java':
      case 'c':
      case 'cpp':
      case 'objective-c':
      case 'objective-cpp':
      case 'kotlin':
      case 'scala':
      case 'dart':
      case 'groovy':
      case 'jsonc':
        return lexCLikeComments(text, lang, STANDARD_C_CONFIG, options);

      case 'csharp':
        return lexCLikeComments(text, lang, CSHARP_CONFIG, options);

      case 'go':
        return lexCLikeComments(text, lang, GO_CONFIG, options);

      case 'rust':
      case 'swift':
        return lexCLikeComments(text, lang, RUST_SWIFT_CONFIG, options);

      case 'php':
        return lexCLikeComments(text, lang, PHP_CONFIG, options);

      // Stylesheets
      case 'css':
        return lexCLikeComments(text, lang, CSS_CONFIG, options);
      case 'scss':
      case 'less':
      case 'stylus':
        return lexCLikeComments(text, lang, SCSS_LESS_CONFIG, options);

      // Hash-comment languages
      case 'python':
        return lexHashComments(text, lang, { allowTripleQuotes: true }, options);
      case 'ruby':
        return lexHashComments(text, lang, { rubyStyle: true }, options);
      case 'shellscript':
      case 'bash':
      case 'sh':
      case 'zsh':
        return lexHashComments(text, lang, { shellStyle: true }, options);
      case 'yaml':
      case 'toml':
      case 'dockerfile':
      case 'makefile':
      case 'perl':
      case 'r':
      case 'powershell':
      case 'properties':
      case 'ini':
        return lexHashComments(text, lang, {}, options);

      // Markup & SFC frameworks
      case 'html':
      case 'xml':
      case 'svg':
      case 'vue':
      case 'vue-html':
      case 'svelte':
      case 'astro':
      case 'markdown':
        return lexMarkupComments(text, lang, options);

      // SQL / Lua / Haskell
      case 'sql':
      case 'postgres':
      case 'mysql':
        return lexSqlLuaComments(text, lang, { allowSlashStarBlock: true }, options);
      case 'lua':
        return lexSqlLuaComments(text, lang, { allowLuaLongBracket: true }, options);
      case 'haskell':
        return lexSqlLuaComments(text, lang, {}, options);

      // Safe string-aware fallback for unknown C-style languages
      default:
        return lexCLikeComments(text, lang, STANDARD_C_CONFIG, options);
    }
  }
}
