import { executeBatchLiePipeline } from '../ai/batchLiePipeline.js';
import type {
  IProtocolAdapter,
  LieStyle,
  OutputLanguage,
  ResolvedAIProfile,
} from '../ai/types.js';
import type {
  CommentNode,
  DocumentLedger,
  EditPlan,
  LieSource,
  ToggleDirection,
} from '../domain/types.js';
import {
  buildReplacePlan,
  buildSingleRestorePlan,
  buildTogglePlan,
  type CommentReplacementInput,
} from '../engine/editPlanner.js';
import type {
  ICommentParser,
  ILedgerStore,
  ITextDocumentPort,
} from '../ports/interfaces.js';

export interface OrchestratorResult {
  readonly applied: boolean;
  readonly versionConflict?: boolean;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly driftedCount: number;
  readonly direction?: ToggleDirection;
  readonly modelUsed?: string;
}

/**
 * Pure application use-case orchestrator uniting parser, ledger store, document port, and AI pipeline.
 * Zero vscode imports — 100% unit-testable end-to-end.
 */
export class LieOrchestrator {
  constructor(
    private readonly parser: ICommentParser,
    private readonly ledgerStore: ILedgerStore
  ) {}

  scanComments(
    doc: ITextDocumentPort,
    preserveDirectives = true
  ): CommentNode[] {
    return this.parser.parse(doc.getText(), doc.languageId, { preserveDirectives });
  }

  async replaceWithTextList(
    doc: ITextDocumentPort,
    replacements: readonly CommentReplacementInput[]
  ): Promise<OrchestratorResult> {
    if (replacements.length === 0) {
      return { applied: false, appliedCount: 0, skippedCount: 0, failedCount: 0, driftedCount: 0 };
    }
    const baseVersion = doc.version;
    const existingLedger = await this.ledgerStore.get(doc.id);
    const plan = buildReplacePlan({
      documentId: doc.id,
      documentVersion: baseVersion,
      fullText: doc.getText(),
      eol: doc.eol,
      existingLedger,
      replacements,
    });
    return this.commitPlan(doc, plan, 0);
  }

  async replaceWithAI(params: {
    readonly doc: ITextDocumentPort;
    readonly targets: readonly CommentNode[];
    readonly adapter: IProtocolAdapter;
    readonly profile: ResolvedAIProfile;
    readonly style: LieStyle;
    readonly outputLanguage: OutputLanguage;
    readonly customSystemPrompt?: string;
    readonly chunkSize: number;
    readonly maxConcurrency: number;
    readonly signal: AbortSignal;
    readonly onProgress?: (completed: number, total: number) => void;
  }): Promise<OrchestratorResult> {
    if (params.targets.length === 0) {
      return { applied: false, appliedCount: 0, skippedCount: 0, failedCount: 0, driftedCount: 0 };
    }

    const snapshotVersion = params.doc.version;
    const snapshotText = params.doc.getText();

    const batchItems = params.targets.map((comment, idx) => ({
      id: idx,
      kind: comment.kind,
      multiline: comment.rawText.includes('\n'),
      text: comment.cleanText || comment.rawText,
    }));

    const aiResult = await executeBatchLiePipeline(
      params.adapter,
      params.profile,
      {
        languageId: params.doc.languageId,
        style: params.style,
        outputLanguage: params.outputLanguage,
        customSystemPrompt: params.customSystemPrompt,
        items: batchItems,
        chunkSize: params.chunkSize,
        maxConcurrency: params.maxConcurrency,
        onProgress: params.onProgress,
      },
      params.signal
    );

    // Optimistic version lock: refuse stale write if document mutated while awaiting AI
    if (params.doc.version !== snapshotVersion) {
      return {
        applied: false,
        versionConflict: true,
        appliedCount: 0,
        skippedCount: params.targets.length,
        failedCount: aiResult.failedIds.length,
        driftedCount: 0,
        modelUsed: aiResult.modelUsed,
      };
    }

    const replacements: CommentReplacementInput[] = [];
    for (let idx = 0; idx < params.targets.length; idx++) {
      const lie = aiResult.liesById.get(idx);
      if (!lie) {
        continue;
      }
      replacements.push({
        comment: params.targets[idx]!,
        newBody: lie,
        source: 'ai' satisfies LieSource,
        providerMeta: {
          providerId: params.profile.id,
          model: aiResult.modelUsed,
          style: params.style,
        },
      });
    }

    if (replacements.length === 0) {
      return {
        applied: false,
        appliedCount: 0,
        skippedCount: 0,
        failedCount: aiResult.failedIds.length,
        driftedCount: 0,
        modelUsed: aiResult.modelUsed,
      };
    }

    const existingLedger = await this.ledgerStore.get(params.doc.id);
    const plan = buildReplacePlan({
      documentId: params.doc.id,
      documentVersion: snapshotVersion,
      fullText: snapshotText,
      eol: params.doc.eol,
      existingLedger,
      replacements,
    });

    const commitRes = await this.commitPlan(params.doc, plan, aiResult.failedIds.length);
    return {
      ...commitRes,
      modelUsed: aiResult.modelUsed,
    };
  }

  async toggleDocumentTruth(
    doc: ITextDocumentPort,
    direction?: ToggleDirection
  ): Promise<OrchestratorResult> {
    const ledger = await this.ledgerStore.get(doc.id);
    if (!ledger || ledger.entries.length === 0) {
      return { applied: false, appliedCount: 0, skippedCount: 0, failedCount: 0, driftedCount: 0 };
    }

    const resolvedDirection: ToggleDirection =
      direction ?? (ledger.entries.some((e) => e.state === 'lie') ? 'to-truth' : 'to-lie');

    const plan = buildTogglePlan({
      documentId: doc.id,
      documentVersion: doc.version,
      fullText: doc.getText(),
      languageId: doc.languageId,
      ledger,
      parser: this.parser,
      direction: resolvedDirection,
    });

    const res = await this.commitPlan(doc, plan, 0);
    return { ...res, direction: resolvedDirection };
  }

  async restoreSingleComment(
    doc: ITextDocumentPort,
    target: { entryId?: string; cursorOffset?: number }
  ): Promise<OrchestratorResult> {
    const ledger = await this.ledgerStore.get(doc.id);
    if (!ledger || ledger.entries.length === 0) {
      return { applied: false, appliedCount: 0, skippedCount: 0, failedCount: 0, driftedCount: 0 };
    }

    const plan = buildSingleRestorePlan({
      documentId: doc.id,
      documentVersion: doc.version,
      fullText: doc.getText(),
      languageId: doc.languageId,
      ledger,
      parser: this.parser,
      entryId: target.entryId,
      cursorOffset: target.cursorOffset,
    });

    return this.commitPlan(doc, plan, 0);
  }

  async getLedger(documentId: string): Promise<DocumentLedger | undefined> {
    return this.ledgerStore.get(documentId);
  }

  private async commitPlan(
    doc: ITextDocumentPort,
    plan: EditPlan,
    failedCount: number
  ): Promise<OrchestratorResult> {
    if (plan.edits.length === 0) {
      if (plan.driftedIds.length > 0) {
        await this.ledgerStore.save(plan.nextLedger);
      }
      return {
        applied: false,
        appliedCount: 0,
        skippedCount: plan.skippedCount,
        failedCount,
        driftedCount: plan.driftedIds.length,
      };
    }

    const ok = await doc.applyEdits(plan.baseVersion, plan.edits);
    if (!ok) {
      return {
        applied: false,
        versionConflict: true,
        appliedCount: 0,
        skippedCount: plan.edits.length,
        failedCount,
        driftedCount: plan.driftedIds.length,
      };
    }

    // Write ledger ONLY after editor edit commits atomically
    await this.ledgerStore.save(plan.nextLedger);

    return {
      applied: true,
      appliedCount: plan.appliedCount,
      skippedCount: plan.skippedCount,
      failedCount,
      driftedCount: plan.driftedIds.length,
    };
  }
}
