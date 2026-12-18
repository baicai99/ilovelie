const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const BUNDLE_BUDGET_BYTES = 160 * 1024; // 160 KB production budget (v1.1.0 was 586 KB)

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
  name: 'esbuild-problem-matcher',

  setup(build) {
    build.onStart(() => {
      if (watch) {
        console.log('[watch] build started');
      }
    });
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      for (const { text, location } of result.warnings) {
        console.warn(`▲ [WARN] ${text}`);
        if (location) {
          console.warn(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      if (watch) {
        console.log('[watch] build finished');
      }
    });
  },
};

async function main() {
  const outfile = path.resolve(__dirname, 'dist/extension.js');
  const ctx = await esbuild.context({
    entryPoints: ['src/vscode/extension.ts'],
    bundle: true,
    format: 'cjs',
    target: 'node20',
    platform: 'node',
    mainFields: ['module', 'main'],
    minify: production,
    sourcemap: production ? 'external' : true,
    sourcesContent: false,
    metafile: true,
    outfile,
    external: ['vscode'],
    logLevel: 'warning',
    plugins: [esbuildProblemMatcherPlugin],
  });

  if (watch) {
    await ctx.watch();
    return;
  }

  const result = await ctx.rebuild();
  await ctx.dispose();

  if (result.errors.length > 0) {
    process.exit(1);
  }

  if (fs.existsSync(outfile)) {
    const sizeBytes = fs.statSync(outfile).size;
    const sizeKB = (sizeBytes / 1024).toFixed(2);
    console.log(`[esbuild] dist/extension.js -> ${sizeKB} KB (${production ? 'production' : 'development'})`);
    if (production && sizeBytes > BUNDLE_BUDGET_BYTES) {
      console.error(
        `✘ [BUDGET EXCEEDED] dist/extension.js is ${sizeKB} KB, exceeding the ${(BUNDLE_BUDGET_BYTES / 1024).toFixed(0)} KB production budget.`
      );
      process.exit(1);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
