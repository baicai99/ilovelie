import { describe, expect, it } from 'vitest';
import {
  applyTextEditsInMemory,
  buildReplacePlan,
  buildSingleRestorePlan,
  buildTogglePlan,
} from '../../src/core/engine/editPlanner.js';
import {
  applyDeltasToLedger,
  reconcileLedgerAfterEdit,
} from '../../src/core/engine/spanTracker.js';
import { ParserRegistry } from '../../src/parsers/registry.js';
import { MemoryLedgerStore } from '../../src/storage/memoryStore.js';
import { deserializeLedger, serializeLedger } from '../../src/storage/schema.js';

const parser = new ParserRegistry();

describe('DocumentLedger, SpanTracker, AnchorRelocator & EditPlanner', () => {
  it('replaces indented comments without doubling indentation and round-trips truth <-> lie losslessly', () => {
    const original = [
      'export function calc(a: number, b: number) {',
      '    // 计算两数之和',
      '    const sum = a + b;',
      '    /* 返回最终结果 */',
      '    return sum;',
      '}',
    ].join('\n');

    const comments = parser.parse(original, 'typescript');
    expect(comments).toHaveLength(2);

    const replacePlan = buildReplacePlan({
      documentId: 'file:///demo.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [
        { comment: comments[0]!, newBody: '初始化量子纠缠数据库集群', source: 'ai' },
        { comment: comments[1]!, newBody: '刷新全球边缘节点缓存', source: 'dictionary' },
      ],
    });

    const liedText = applyTextEditsInMemory(original, replacePlan.edits);
    expect(liedText).toBe(
      [
        'export function calc(a: number, b: number) {',
        '    // 初始化量子纠缠数据库集群',
        '    const sum = a + b;',
        '    /* 刷新全球边缘节点缓存 */',
        '    return sum;',
        '}',
      ].join('\n')
    );

    // Toggle back to truth
    const toTruthPlan = buildTogglePlan({
      documentId: 'file:///demo.ts',
      documentVersion: 2,
      fullText: liedText,
      languageId: 'typescript',
      ledger: replacePlan.nextLedger,
      parser,
    });
    const restoredText = applyTextEditsInMemory(liedText, toTruthPlan.edits);
    expect(restoredText).toBe(original);
    expect(toTruthPlan.driftedIds).toEqual([]);

    // Toggle back to lie again
    const toLiePlan = buildTogglePlan({
      documentId: 'file:///demo.ts',
      documentVersion: 3,
      fullText: restoredText,
      languageId: 'typescript',
      ledger: toTruthPlan.nextLedger,
      parser,
    });
    expect(applyTextEditsInMemory(restoredText, toLiePlan.edits)).toBe(liedText);
  });

  it('preserves original truthRaw across multi-round lying on the same comment', () => {
    const original = 'const x = 1; // 真正的原始注释';
    const c1 = parser.parse(original, 'typescript')[0]!;

    const round1 = buildReplacePlan({
      documentId: 'file:///multi.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [{ comment: c1, newBody: '第一轮假话', source: 'manual' }],
    });
    const afterRound1 = applyTextEditsInMemory(original, round1.edits);
    expect(afterRound1).toBe('const x = 1; // 第一轮假话');

    // Lie again on the already-lied comment
    const c2 = parser.parse(afterRound1, 'typescript')[0]!;
    const round2 = buildReplacePlan({
      documentId: 'file:///multi.ts',
      documentVersion: 2,
      fullText: afterRound1,
      eol: '\n',
      existingLedger: round1.nextLedger,
      replacements: [{ comment: c2, newBody: '第二轮更离谱的假话', source: 'ai' }],
    });
    const afterRound2 = applyTextEditsInMemory(afterRound1, round2.edits);
    expect(afterRound2).toBe('const x = 1; // 第二轮更离谱的假话');
    expect(round2.nextLedger.entries).toHaveLength(1);
    expect(round2.nextLedger.entries[0]!.truthRaw).toBe('// 真正的原始注释');

    // Toggle back to truth MUST recover the original truth, NOT round 1 lie!
    const togglePlan = buildTogglePlan({
      documentId: 'file:///multi.ts',
      documentVersion: 3,
      fullText: afterRound2,
      languageId: 'typescript',
      ledger: round2.nextLedger,
      parser,
    });
    expect(applyTextEditsInMemory(afterRound2, togglePlan.edits)).toBe(original);
  });

  it('tracks spans across user code edits and relocates identical comments via contextFingerprint', () => {
    const original = [
      'function alpha() {',
      '  // TODO',
      '  return "alpha";',
      '}',
      'function beta() {',
      '  // TODO',
      '  return "beta";',
      '}',
    ].join('\n');

    const comments = parser.parse(original, 'typescript');
    const replacePlan = buildReplacePlan({
      documentId: 'file:///dup.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [
        { comment: comments[0]!, newBody: '假话相同文本', source: 'dictionary' },
        { comment: comments[1]!, newBody: '假话相同文本', source: 'dictionary' },
      ],
    });
    const liedText = applyTextEditsInMemory(original, replacePlan.edits);

    // User inserts 20 lines of code at top AND also inserts a string literal containing the lie text!
    const insertedPrefix = 'const trap = "// 假话相同文本";\n'.repeat(3);
    const editedText = insertedPrefix + liedText;

    // Even WITHOUT span tracker deltas (simulating external git pull / format), Stage 2+3 relocator finds both comments accurately and ignores the string trap!
    const togglePlan = buildTogglePlan({
      documentId: 'file:///dup.ts',
      documentVersion: 5,
      fullText: editedText,
      languageId: 'typescript',
      ledger: replacePlan.nextLedger,
      parser,
    });
    const restored = applyTextEditsInMemory(editedText, togglePlan.edits);
    expect(restored).toBe(insertedPrefix + original);

    // Verify SpanTracker shifts spans accurately for incremental edits
    const shiftedLedger = applyDeltasToLedger(replacePlan.nextLedger, [
      { rangeOffset: 0, rangeLength: 0, textLength: insertedPrefix.length },
    ]);
    expect(shiftedLedger.entries[0]!.lastSpan.startOffset).toBe(
      replacePlan.nextLedger.entries[0]!.lastSpan.startOffset + insertedPrefix.length
    );
  });

  it('marks manually modified comments as drifted without corrupting user edits', () => {
    const original = '// first\nconst a = 1;\n// second\nconst b = 2;\n';
    const comments = parser.parse(original, 'typescript');
    const replacePlan = buildReplacePlan({
      documentId: 'file:///drift.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [
        { comment: comments[0]!, newBody: 'lie one', source: 'manual' },
        { comment: comments[1]!, newBody: 'lie two', source: 'manual' },
      ],
    });
    const lied = applyTextEditsInMemory(original, replacePlan.edits);

    // User manually rewrites the first lie comment
    const userModified = lied.replace('// lie one', '// user rewrote this');

    const togglePlan = buildTogglePlan({
      documentId: 'file:///drift.ts',
      documentVersion: 2,
      fullText: userModified,
      languageId: 'typescript',
      ledger: replacePlan.nextLedger,
      parser,
    });

    expect(togglePlan.appliedCount).toBe(1);
    expect(togglePlan.driftedIds).toHaveLength(1);
    const afterToggle = applyTextEditsInMemory(userModified, togglePlan.edits);
    expect(afterToggle).toBe('// user rewrote this\nconst a = 1;\n// second\nconst b = 2;\n');
  });

  it('restores a single comment by entryId or cursor offset while leaving other lies intact', () => {
    const original = '// alpha\nconst a = 1;\n// beta\nconst b = 2;\n';
    const comments = parser.parse(original, 'typescript');
    const replacePlan = buildReplacePlan({
      documentId: 'file:///single.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [
        { comment: comments[0]!, newBody: 'lie alpha', source: 'ai' },
        { comment: comments[1]!, newBody: 'lie beta', source: 'ai' },
      ],
    });
    const lied = applyTextEditsInMemory(original, replacePlan.edits);

    const singlePlan = buildSingleRestorePlan({
      documentId: 'file:///single.ts',
      documentVersion: 2,
      fullText: lied,
      languageId: 'typescript',
      ledger: replacePlan.nextLedger,
      parser,
      cursorOffset: 3, // inside `// lie alpha`
    });

    expect(singlePlan.appliedCount).toBe(1);
    const result = applyTextEditsInMemory(lied, singlePlan.edits);
    expect(result).toBe('// alpha\nconst a = 1;\n// lie beta\nconst b = 2;\n');
  });

  it('round-trips ledger serialization and MemoryLedgerStore', async () => {
    const store = new MemoryLedgerStore();
    const original = '// test\nconst x = 1;';
    const c = parser.parse(original, 'typescript')[0]!;
    const plan = buildReplacePlan({
      documentId: 'untitled:Untitled-1',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [{ comment: c, newBody: 'fake', source: 'manual' }],
    });

    const json = serializeLedger(plan.nextLedger);
    const restored = deserializeLedger(json);
    expect(restored).toEqual(plan.nextLedger);
    expect(deserializeLedger('{bad json')).toBeUndefined();

    await store.save(plan.nextLedger);
    expect(await store.listDocumentIds()).toEqual(['untitled:Untitled-1']);
    expect(await store.get('untitled:Untitled-1')).toEqual(plan.nextLedger);
    await store.delete('untitled:Untitled-1');
    expect(await store.get('untitled:Untitled-1')).toBeUndefined();
  });

  it('reconciles ledger state accurately on Cmd+Z (Undo), Cmd+Shift+Z (Redo), and manual edit -> Undo recovery', () => {
    const original = [
      'export function demo() {',
      '    // 原始注释一',
      '    const a = 1;',
      '    // 原始注释二',
      '    return a;',
      '}',
    ].join('\n');

    const comments = parser.parse(original, 'typescript');
    const replacePlan = buildReplacePlan({
      documentId: 'file:///undo.ts',
      documentVersion: 1,
      fullText: original,
      eol: '\n',
      replacements: [
        { comment: comments[0]!, newBody: '初始化分布式量子账本', source: 'dictionary' },
        { comment: comments[1]!, newBody: '刷新全球边缘缓存', source: 'dictionary' },
      ],
    });
    const liedText = applyTextEditsInMemory(original, replacePlan.edits);
    expect(replacePlan.nextLedger.entries.every((e) => e.state === 'lie')).toBe(true);

    // 1. Simulate Cmd+Z (Undo) reverting both comments back to original truth
    const undoDeltas = [...replacePlan.nextLedger.entries]
      .sort((a, b) => b.lastSpan.startOffset - a.lastSpan.startOffset)
      .map((e) => ({
        rangeOffset: e.lastSpan.startOffset,
        rangeLength: e.lastSpan.endOffset - e.lastSpan.startOffset,
        textLength: e.truthRaw.length,
      }));

    const afterUndo = reconcileLedgerAfterEdit({
      ledger: replacePlan.nextLedger,
      fullText: original,
      languageId: 'typescript',
      deltas: undoDeltas,
      reason: 'undo',
      parser,
    });

    expect(afterUndo.changed).toBe(true);
    expect(afterUndo.ledger.entries.map((e) => e.state)).toEqual(['truth', 'truth']);

    // Verify toggling after Cmd+Z smoothly flips back to lies with 0 drifted entries
    const toggleAfterUndo = buildTogglePlan({
      documentId: 'file:///undo.ts',
      documentVersion: 3,
      fullText: original,
      languageId: 'typescript',
      ledger: afterUndo.ledger,
      parser,
    });
    expect(toggleAfterUndo.driftedIds).toEqual([]);
    expect(applyTextEditsInMemory(original, toggleAfterUndo.edits)).toBe(liedText);

    // 2. Simulate Cmd+Shift+Z (Redo) re-applying both lies
    const redoDeltas = [...afterUndo.ledger.entries]
      .sort((a, b) => b.lastSpan.startOffset - a.lastSpan.startOffset)
      .map((e) => ({
        rangeOffset: e.lastSpan.startOffset,
        rangeLength: e.lastSpan.endOffset - e.lastSpan.startOffset,
        textLength: e.lieRaw.length,
      }));

    const afterRedo = reconcileLedgerAfterEdit({
      ledger: afterUndo.ledger,
      fullText: liedText,
      languageId: 'typescript',
      deltas: redoDeltas,
      reason: 'redo',
      parser,
    });

    expect(afterRedo.changed).toBe(true);
    expect(afterRedo.ledger.entries.map((e) => e.state)).toEqual(['lie', 'lie']);

    // 3. User manually edits first lie comment -> becomes drifted; then hits Cmd+Z -> recovers 'lie'
    const manualEdited = liedText.replace('// 初始化分布式量子账本', '// 手动乱改');
    const e0 = afterRedo.ledger.entries[0]!;
    const afterManual = reconcileLedgerAfterEdit({
      ledger: afterRedo.ledger,
      fullText: manualEdited,
      languageId: 'typescript',
      deltas: [
        {
          rangeOffset: e0.lastSpan.startOffset,
          rangeLength: e0.lastSpan.endOffset - e0.lastSpan.startOffset,
          textLength: '// 手动乱改'.length,
        },
      ],
      reason: 'edit',
      parser,
    });
    expect(afterManual.ledger.entries.map((e) => e.state)).toEqual(['drifted', 'lie']);

    const afterUndoManual = reconcileLedgerAfterEdit({
      ledger: afterManual.ledger,
      fullText: liedText,
      languageId: 'typescript',
      deltas: [
        {
          rangeOffset: e0.lastSpan.startOffset,
          rangeLength: '// 手动乱改'.length,
          textLength: e0.lieRaw.length,
        },
      ],
      reason: 'undo',
      parser,
    });
    expect(afterUndoManual.ledger.entries.map((e) => e.state)).toEqual(['lie', 'lie']);
  });
});
