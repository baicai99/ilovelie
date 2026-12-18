const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  // Shebang & encoding cookies
  /^#!/,
  /-\*-\s*coding\s*[:=]/i,
  /^coding[:=]\s*[-\w.]+/i,

  // TypeScript & JavaScript compiler / triple-slash directives
  /^@ts-(ignore|expect-error|nocheck|check)\b/i,
  /^\/<reference\b/i,
  /^\/<amd-/i,
  /^@jsx\b/i,
  /^@jsxImportSource\b/i,

  // Linters, formatters, coverage, bundlers
  /^eslint(-disable|-enable)?(\s|$|-)/i,
  /^global\s+/i,
  /^prettier-ignore\b/i,
  /^biome-ignore\b/i,
  /^stylelint-(disable|enable)\b/i,
  /^istanbul\s+ignore\b/i,
  /^(c8|v8)\s+ignore\b/i,
  /^webpack[A-Z]\w*:/,
  /^@?vite-ignore\b/i,
  /^@__PURE__$/,
  /^@__NO_SIDE_EFFECTS__$/,

  // Python / Go / Rust / Java / C# / IDE directives
  /^noqa\b/i,
  /^type:\s*ignore\b/i,
  /^pylint:/i,
  /^mypy:/i,
  /^pragma:/i,
  /^fmt:\s*(off|on|skip)\b/i,
  /^go:(generate|embed|build|noinline|nosplit|linkname)\b/,
  /^\+build\b/,
  /^nolint\b/i,
  /^clippy::/i,
  /^noinspection\b/i,
  /^#?(region|endregion)\b/i,
  /^TODO\s*\(critical\)/i,

  // License headers
  /SPDX-License-Identifier:/i,
  /@license\b/i,
  /@preserve\b/i,
];

export function isDirectiveComment(
  rawText: string,
  cleanText: string,
  _languageId: string
): boolean {
  const trimmedRaw = rawText.trim();
  // Important CSS/JS copyright comments /*! ... */
  if (trimmedRaw.startsWith('/*!')) {
    return true;
  }
  if (trimmedRaw.startsWith('#!')) {
    return true;
  }

  const normalized = cleanText.trim();
  if (!normalized) {
    return false;
  }

  // Check first line as well as full normalized text for multi-line directives
  const firstLine = normalized.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return DIRECTIVE_PATTERNS.some(
    (pattern) => pattern.test(firstLine) || pattern.test(normalized)
  );
}
