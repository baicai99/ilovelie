import * as vscode from 'vscode';
import type { ILedgerStore } from '../../core/ports/interfaces.js';
import type { ProfileManager } from '../adapters/secretStorageAdapter.js';

export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;

  constructor(
    private readonly ledgerStore: ILedgerStore,
    private readonly profileManager: ProfileManager
  ) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
    this.item.command = 'ilovelie.ai.switchProfile';
  }

  async refresh(editor?: vscode.TextEditor): Promise<void> {
    const activeEditor = editor ?? vscode.window.activeTextEditor;
    if (!activeEditor) {
      this.item.hide();
      return;
    }

    const docId = activeEditor.document.uri.toString();
    const ledger = await this.ledgerStore.get(docId);
    const profiles = this.profileManager.listProfiles();
    const activeId = this.profileManager.getActiveProfileId();
    const activeProfile = profiles.find((p) => p.id === activeId) ?? profiles[0];
    const modelLabel = activeProfile ? activeProfile.modelId : '未配置';

    if (!ledger || ledger.entries.length === 0) {
      this.item.text = `$(comment) 我爱撒谎 · ${modelLabel}`;
      this.item.tooltip = `当前文件无假话记录\n当前模型: ${activeProfile?.name ?? '未知'} (${modelLabel})\n点击快速切换 AI 模型配置`;
      this.item.show();
      return;
    }

    const lieCount = ledger.entries.filter((e) => e.state === 'lie').length;
    const truthCount = ledger.entries.filter((e) => e.state === 'truth').length;
    const driftedCount = ledger.entries.filter((e) => e.state === 'drifted').length;
    const total = ledger.entries.length;

    if (lieCount > 0) {
      this.item.text = `$(eye-closed) 假话 ${lieCount}/${total} · ${modelLabel}`;
      this.item.tooltip = `假话模式：${lieCount} 条假话 / ${truthCount} 条真话${driftedCount ? ` / ${driftedCount} 条已漂移` : ''}\n模型: ${activeProfile?.name ?? ''} (${modelLabel})\n点击切换 AI 模型配置`;
    } else {
      this.item.text = `$(eye) 真话 ${truthCount}/${total} · ${modelLabel}`;
      this.item.tooltip = `真话模式：${truthCount} 条已还原${driftedCount ? ` / ${driftedCount} 条已漂移` : ''}\n模型: ${activeProfile?.name ?? ''} (${modelLabel})\n点击切换 AI 模型配置`;
    }
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
