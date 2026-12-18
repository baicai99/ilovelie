import * as vscode from 'vscode';
import { maskApiKey } from '../../core/ai/errors.js';
import type { AIProfile, ResolvedAIProfile } from '../../core/ai/types.js';
import type { ISecretStore } from '../../core/ports/interfaces.js';
import { createDefaultBuiltinProfiles } from '../../providers/registry/providerPresets.js';

const PROFILES_STATE_KEY = 'ilovelie.v2.profiles';
const SECRET_PREFIX = 'ilovelie.secret.profile.';

export class VscodeSecretStorageAdapter implements ISecretStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(key: string): Promise<string | undefined> {
    return this.secrets.get(key);
  }

  async set(key: string, value: string): Promise<void> {
    await this.secrets.store(key, value);
  }

  async delete(key: string): Promise<void> {
    await this.secrets.delete(key);
  }
}

export interface ProfilePublicView extends AIProfile {
  readonly hasApiKey: boolean;
  readonly apiKeyMask: string;
}

/**
 * Manages AI profiles (metadata in globalState, secrets strictly in SecretStorage)
 * and handles safe one-time migration of legacy v1 plain-text `ilovelie.openaiApiKey`.
 */
export class ProfileManager {
  constructor(
    private readonly globalState: vscode.Memento,
    private readonly secretStore: ISecretStore
  ) {}

  private secretKey(profileId: string): string {
    return `${SECRET_PREFIX}${profileId}.apiKey`;
  }

  listProfiles(): AIProfile[] {
    const stored = this.globalState.get<AIProfile[]>(PROFILES_STATE_KEY);
    if (!stored || stored.length === 0) {
      return createDefaultBuiltinProfiles();
    }
    return stored;
  }

  async listPublicProfiles(): Promise<ProfilePublicView[]> {
    const profiles = this.listProfiles();
    return Promise.all(
      profiles.map(async (p) => {
        const key = await this.secretStore.get(this.secretKey(p.id));
        return {
          ...p,
          hasApiKey: Boolean(key && key.trim()),
          apiKeyMask: maskApiKey(key),
        };
      })
    );
  }

  getActiveProfileId(): string {
    const cfg = vscode.workspace.getConfiguration('ilovelie');
    const configured = cfg.get<string>('ai.activeProfileId', 'vscode-lm-default');
    const profiles = this.listProfiles();
    if (profiles.some((p) => p.id === configured)) {
      return configured;
    }
    return profiles[0]?.id ?? 'vscode-lm-default';
  }

  async setActiveProfileId(profileId: string): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('ilovelie');
    await cfg.update('ai.activeProfileId', profileId, vscode.ConfigurationTarget.Global);
  }

  async resolveProfile(profileId?: string): Promise<ResolvedAIProfile> {
    const id = profileId ?? this.getActiveProfileId();
    const profiles = this.listProfiles();
    const profile = profiles.find((p) => p.id === id) ?? profiles[0] ?? createDefaultBuiltinProfiles()[0]!;
    const apiKey = await this.secretStore.get(this.secretKey(profile.id));
    return {
      ...profile,
      apiKey,
    };
  }

  async upsertProfile(profile: AIProfile, newApiKey?: string): Promise<void> {
    const existing = this.listProfiles();
    // Ensure apiKey can never accidentally leak into stored profile metadata
    const sanitized: AIProfile = {
      id: profile.id,
      name: profile.name.trim() || profile.id,
      presetId: profile.presetId,
      protocol: profile.protocol,
      baseUrl: profile.baseUrl.trim(),
      modelId: profile.modelId.trim(),
      authType: profile.authType,
      azureApiVersion: profile.azureApiVersion?.trim() || undefined,
      structuredMode: profile.structuredMode ?? 'auto',
      extraHeaders: profile.extraHeaders,
      isBuiltin: profile.isBuiltin,
    };

    const idx = existing.findIndex((p) => p.id === sanitized.id);
    const next = [...existing];
    if (idx === -1) {
      next.push(sanitized);
    } else {
      next[idx] = sanitized;
    }
    await this.globalState.update(PROFILES_STATE_KEY, next);

    if (newApiKey !== undefined) {
      const trimmed = newApiKey.trim();
      if (trimmed) {
        await this.secretStore.set(this.secretKey(sanitized.id), trimmed);
      } else {
        await this.secretStore.delete(this.secretKey(sanitized.id));
      }
    }
  }

  async deleteProfile(profileId: string): Promise<void> {
    const existing = this.listProfiles();
    const next = existing.filter((p) => p.id !== profileId);
    await this.globalState.update(
      PROFILES_STATE_KEY,
      next.length > 0 ? next : createDefaultBuiltinProfiles()
    );
    await this.secretStore.delete(this.secretKey(profileId));

    if (this.getActiveProfileId() === profileId) {
      const fallback = (next[0] ?? createDefaultBuiltinProfiles()[0])!;
      await this.setActiveProfileId(fallback.id);
    }
  }

  /**
   * Detects legacy v1 plain-text `ilovelie.openaiApiKey` in settings.json and offers
   * one-click migration into OS SecretStorage while wiping the plain-text setting.
   */
  async promptLegacyPlaintextMigration(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('ilovelie');
    const legacyKey = cfg.get<string>('openaiApiKey', '').trim();
    if (!legacyKey) {
      return;
    }
    const legacyBase = cfg.get<string>('openaiBaseURL', 'https://api.openai.com/v1').trim();
    const legacyModel = cfg.get<string>('openaiModel', 'gpt-4o-mini').trim();

    const choice = await vscode.window.showWarningMessage(
      '检测到旧版 v1 配置中存在明文 OpenAI API Key。是否立即安全迁移至系统 SecretStorage 并清除明文设置？',
      '立即安全迁移',
      '暂不处理'
    );
    if (choice !== '立即安全迁移') {
      return;
    }

    const isOfficial = legacyBase.includes('api.openai.com');
    const migratedId = 'migrated-v1-openai';
    await this.upsertProfile(
      {
        id: migratedId,
        name: '已迁移的 OpenAI 配置 (v1)',
        presetId: isOfficial ? 'openai' : 'custom',
        protocol: isOfficial ? 'openai-responses' : 'openai-chat',
        baseUrl: legacyBase || 'https://api.openai.com/v1',
        modelId: legacyModel || 'gpt-4o-mini',
        authType: 'bearer',
        structuredMode: 'auto',
      },
      legacyKey
    );
    await this.setActiveProfileId(migratedId);

    // Clear legacy plain-text setting
    await cfg.update('openaiApiKey', undefined, vscode.ConfigurationTarget.Global);
    await cfg.update('openaiBaseURL', undefined, vscode.ConfigurationTarget.Global);
    await cfg.update('openaiModel', undefined, vscode.ConfigurationTarget.Global);

    vscode.window.showInformationMessage(
      '已将旧版 API Key 安全迁入系统 SecretStorage，并已从 settings.json 移除明文密钥。'
    );
  }
}
