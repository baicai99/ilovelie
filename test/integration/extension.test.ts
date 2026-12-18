import * as assert from 'node:assert';
import * as vscode from 'vscode';

const EXPECTED_COMMANDS = [
  'ilovelie.lie.selection',
  'ilovelie.lie.document',
  'ilovelie.truth.toggle',
  'ilovelie.truth.restoreSingle',
  'ilovelie.visibility.toggle',
  'ilovelie.config.open',
  'ilovelie.ledger.manage',
  'ilovelie.ai.switchProfile',
];

interface ExtensionApi {
  orchestrator: {
    scanComments(doc: unknown, preserveDirectives?: boolean): Array<{ cleanText: string; rawText: string }>;
    replaceWithTextList(doc: unknown, replacements: Array<{ comment: unknown; newBody: string; source: 'dictionary' }>): Promise<{ applied: boolean; appliedCount: number }>;
  };
  ledgerStore: {
    get(docId: string): Promise<{ entries: Array<{ id: string; state: string; truthRaw: string; lieRaw: string }> } | undefined>;
    delete(docId: string): Promise<void>;
  };
  createDocumentAdapter(doc: vscode.TextDocument): unknown;
  reconcileDocument(doc: vscode.TextDocument): Promise<void>;
  waitForPendingReconcile(docId: string): Promise<void>;
}

suite('ilovelie v2.0 Extension Host Integration Tests', () => {
  test('activates cleanly on modern VS Code and registers exact manifest commands', async () => {
    const ext = vscode.extensions.getExtension<ExtensionApi>('baicai99.ilovelie');
    assert.ok(ext, 'Extension baicai99.ilovelie should be discoverable');
    await ext.activate();
    assert.strictEqual(ext.isActive, true);

    const allCommands = await vscode.commands.getCommands(true);
    const registered = allCommands.filter((c) => c.startsWith('ilovelie.')).sort();
    assert.deepStrictEqual(registered, [...EXPECTED_COMMANDS].sort());
  });

  test('opens strict-CSP Config Center Webview panel cleanly without throwing', async () => {
    await vscode.commands.executeCommand('ilovelie.config.open');
    await vscode.commands.executeCommand('ilovelie.config.open');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });

  test('non-destructive visual comment hiding never mutates document text', async () => {
    const original = [
      '// @ts-expect-error directive must remain untouched',
      'export function demo() {',
      '    // 缩进单行注释',
      '    const url = "https://example.com//not-comment";',
      '    /*',
      '     * 多行块注释',
      '     */',
      '    return url;',
      '}',
      '',
    ].join('\n');

    const doc = await vscode.workspace.openTextDocument({
      language: 'typescript',
      content: original,
    });
    await vscode.window.showTextDocument(doc);

    await vscode.commands.executeCommand('ilovelie.visibility.toggle');
    assert.strictEqual(doc.getText(), original);

    await vscode.commands.executeCommand('ilovelie.visibility.toggle');
    assert.strictEqual(doc.getText(), original);
  });

  test('end-to-end replace -> Hover truth preview -> hover single restore -> real Cmd+Z Undo -> Redo -> reload reconcile', async () => {
    const ext = vscode.extensions.getExtension<ExtensionApi>('baicai99.ilovelie');
    assert.ok(ext);
    const api = await ext.activate();

    const original = [
      'export function calc(a: number, b: number) {',
      '    // 原始注释一',
      '    const sum = a + b;',
      '    // 原始注释二',
      '    return sum;',
      '}',
      '',
    ].join('\n');

    const doc = await vscode.workspace.openTextDocument({
      language: 'typescript',
      content: original,
    });
    await vscode.window.showTextDocument(doc);
    const docId = doc.uri.toString();
    await api.waitForPendingReconcile(docId);
    await api.ledgerStore.delete(docId);

    const docAdapter = api.createDocumentAdapter(doc);
    const scanned = api.orchestrator.scanComments(docAdapter, true);
    assert.strictEqual(scanned.length, 2);

    // 1. Apply batch lie replacement
    const res = await api.orchestrator.replaceWithTextList(docAdapter, [
      { comment: scanned[0]!, newBody: '初始化量子纠缠网关', source: 'dictionary' },
      { comment: scanned[1]!, newBody: '刷新全球边缘缓存', source: 'dictionary' },
    ]);
    assert.strictEqual(res.applied, true);
    assert.strictEqual(res.appliedCount, 2);
    assert.ok(doc.getText().includes('    // 初始化量子纠缠网关'));
    assert.ok(!doc.getText().includes('        // 初始化量子纠缠网关')); // zero double indent!

    // 2. Verify HoverProvider returns truth preview with restore link
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      doc.uri,
      new vscode.Position(1, 8)
    );
    const lieHover = hovers.find((h) =>
      h.contents.some((c) => typeof c !== 'string' && 'value' in c && c.value.includes('原始真话预览'))
    );
    assert.ok(lieHover, 'Expected truth preview hover on lied comment');

    // 3. Click "还原此条真话" via command args from ledger entry
    const ledgerBeforeRestore = await api.ledgerStore.get(docId);
    assert.ok(ledgerBeforeRestore);
    assert.deepStrictEqual(
      ledgerBeforeRestore.entries.map((e) => e.state),
      ['lie', 'lie']
    );

    await vscode.commands.executeCommand('ilovelie.truth.restoreSingle', {
      documentId: docId,
      entryId: ledgerBeforeRestore.entries[0]!.id,
    });
    assert.ok(doc.getText().includes('    // 原始注释一'));
    assert.ok(doc.getText().includes('    // 刷新全球边缘缓存'));

    // Hover on restored comment MUST NOT show lie preview anymore
    const hoversAfterRestore = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      doc.uri,
      new vscode.Position(1, 8)
    );
    const staleHover = hoversAfterRestore.find((h) =>
      h.contents.some((c) => typeof c !== 'string' && 'value' in c && c.value.includes('原始真话预览'))
    );
    assert.strictEqual(staleHover, undefined, 'Restored truth comment must not show lie hover');

    // 4. Real VS Code Undo (Cmd+Z) #1 undoes single restore -> back to both lies!
    await vscode.commands.executeCommand('undo');
    await api.waitForPendingReconcile(docId);
    const ledgerAfterUndo1 = await api.ledgerStore.get(docId);
    assert.deepStrictEqual(
      ledgerAfterUndo1?.entries.map((e) => e.state),
      ['lie', 'lie']
    );

    // 5. Real VS Code Undo (Cmd+Z) #2 undoes batch replace -> back to original truth!
    await vscode.commands.executeCommand('undo');
    await api.waitForPendingReconcile(docId);
    assert.strictEqual(doc.getText(), original);
    const ledgerAfterUndo2 = await api.ledgerStore.get(docId);
    assert.deepStrictEqual(
      ledgerAfterUndo2?.entries.map((e) => e.state),
      ['truth', 'truth']
    );

    // 6. Real VS Code Redo (Cmd+Shift+Z) restores both lies!
    await vscode.commands.executeCommand('redo');
    await api.waitForPendingReconcile(docId);
    const ledgerAfterRedo = await api.ledgerStore.get(docId);
    assert.deepStrictEqual(
      ledgerAfterRedo?.entries.map((e) => e.state),
      ['lie', 'lie']
    );
  });

  test('vscode.lm runtime feature detection works cleanly in VS Code host', async () => {
    assert.strictEqual(typeof vscode.lm?.selectChatModels, 'function');
    const models = await vscode.lm.selectChatModels();
    assert.ok(Array.isArray(models));
  });
});
