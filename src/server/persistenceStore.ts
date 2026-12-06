import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  computeGovernanceMetricsFromAuditLog,
  computeReservedBudget,
  createInitialRuntimeState,
  DEFAULT_POLICY,
  type AuditLogEntry,
  type GovernanceMetrics,
  type GuardrailPolicy,
  type GuardrailRuntimeState,
  type WebhookAlertRecord,
} from '../shared/guardrailEngine.ts';

export type ApiKeySource = 'env' | 'custom' | 'generated';
export type WebhookSource = 'env' | 'custom' | 'cleared' | 'none';

export const DEMO_API_KEY = 'ap_live_demo_001';

export interface PersistedAgentPulseStore {
  version: 1;
  apiKey: string;
  apiKeySource: ApiKeySource;
  approvalWebhookUrl: string;
  webhookSource?: WebhookSource;
  runtimeState: GuardrailRuntimeState;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.join(DATA_DIR, 'agentpulse-store.json');
const MAX_AUDIT_LOG_ENTRIES = 1000;
const MAX_PENDING_APPROVALS = 250;
const MAX_CALL_TIMESTAMPS = 5000;
const MAX_ACTION_SIGNATURES = 2000;
const MAX_RECENT_WEBHOOK_ALERTS = 10;

export function generateAgentPulseApiKey(): string {
  return `ap_live_${crypto.randomBytes(24).toString('base64url')}`;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '••••••••';
  const tail = trimmed.slice(-4);
  if (trimmed.startsWith('ap_live_') && trimmed.length >= 16) {
    return `ap_live_••••••••${tail}`;
  }
  if (trimmed.length <= 8) {
    return `••••${tail}`;
  }
  return `${trimmed.slice(0, 4)}••••••••${tail}`;
}

export function timingSafeKeyMatch(provided: string, expected: string): boolean {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export function isDemoApiKeyAllowed(): boolean {
  return (process.env.ALLOW_DEMO_API_KEY?.trim().toLowerCase() ?? 'true') !== 'false';
}

export function getConfiguredEnvApiKey(): string {
  const envKey = process.env.AGENTPULSE_API_KEY?.trim() ?? '';
  if (envKey && envKey !== 'MY_AGENTPULSE_API_KEY' && envKey.length >= 8 && !/\s/.test(envKey)) {
    return envKey;
  }
  return '';
}

export function getConfiguredEnvWebhookUrl(): string {
  const envUrl = process.env.WEBHOOK_URL?.trim() ?? '';
  if (envUrl && envUrl !== 'MY_WEBHOOK_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  return '';
}

export function isAuthorizedApiKey(providedKey: string, storeApiKey: string): boolean {
  if (!providedKey) return false;
  if (timingSafeKeyMatch(providedKey, storeApiKey)) {
    return true;
  }
  const envKey = getConfiguredEnvApiKey();
  if (envKey && timingSafeKeyMatch(providedKey, envKey)) {
    return true;
  }
  if (isDemoApiKeyAllowed() && timingSafeKeyMatch(providedKey, DEMO_API_KEY)) {
    return true;
  }
  return false;
}

function sanitizePolicy(raw: unknown): GuardrailPolicy {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_POLICY,
      highRiskPatterns: [...DEFAULT_POLICY.highRiskPatterns],
    };
  }
  const candidate = raw as Partial<GuardrailPolicy>;
  const maxBudget =
    typeof candidate.maxBudget === 'number' && Number.isFinite(candidate.maxBudget) && candidate.maxBudget >= 0
      ? Math.round(candidate.maxBudget * 100) / 100
      : DEFAULT_POLICY.maxBudget;
  const remainingRaw =
    typeof candidate.remainingBudget === 'number' &&
    Number.isFinite(candidate.remainingBudget) &&
    candidate.remainingBudget >= 0
      ? Math.round(candidate.remainingBudget * 100) / 100
      : DEFAULT_POLICY.remainingBudget;

  return {
    maxBudget,
    remainingBudget: Math.min(remainingRaw, maxBudget),
    maxCallsPerWindow:
      typeof candidate.maxCallsPerWindow === 'number' &&
      Number.isFinite(candidate.maxCallsPerWindow) &&
      candidate.maxCallsPerWindow >= 1
        ? Math.floor(candidate.maxCallsPerWindow)
        : DEFAULT_POLICY.maxCallsPerWindow,
    windowSeconds:
      typeof candidate.windowSeconds === 'number' &&
      Number.isFinite(candidate.windowSeconds) &&
      candidate.windowSeconds >= 5
        ? Math.floor(candidate.windowSeconds)
        : DEFAULT_POLICY.windowSeconds,
    maxIdenticalRepeats:
      typeof candidate.maxIdenticalRepeats === 'number' &&
      Number.isFinite(candidate.maxIdenticalRepeats) &&
      candidate.maxIdenticalRepeats >= 1
        ? Math.floor(candidate.maxIdenticalRepeats)
        : DEFAULT_POLICY.maxIdenticalRepeats,
    approvalThreshold:
      typeof candidate.approvalThreshold === 'number' &&
      Number.isFinite(candidate.approvalThreshold) &&
      candidate.approvalThreshold >= 0
        ? Math.round(candidate.approvalThreshold * 100) / 100
        : DEFAULT_POLICY.approvalThreshold,
    highRiskPatterns: (() => {
      if (!Array.isArray(candidate.highRiskPatterns)) {
        return [...DEFAULT_POLICY.highRiskPatterns];
      }
      const cleaned = Array.from(
        new Set(
          candidate.highRiskPatterns
            .map((p) => (typeof p === 'string' ? p.trim().toLowerCase() : ''))
            .filter(Boolean)
        )
      ).slice(0, 100);
      const legacyDefault = ['delete', 'drop', 'transfer', 'wire', 'refund', 'export', 'charge'];
      const isExactLegacyDefault =
        cleaned.length === legacyDefault.length &&
        legacyDefault.every((kw) => cleaned.includes(kw));
      return isExactLegacyDefault ? [...DEFAULT_POLICY.highRiskPatterns] : cleaned;
    })(),
    highRiskBehavior:
      candidate.highRiskBehavior === 'NEEDS_APPROVAL' || candidate.highRiskBehavior === 'BLOCK'
        ? candidate.highRiskBehavior
        : DEFAULT_POLICY.highRiskBehavior,
    enablePromptInjectionShield:
      typeof candidate.enablePromptInjectionShield === 'boolean'
        ? candidate.enablePromptInjectionShield
        : DEFAULT_POLICY.enablePromptInjectionShield,
    enablePiiRedaction:
      typeof candidate.enablePiiRedaction === 'boolean'
        ? candidate.enablePiiRedaction
        : DEFAULT_POLICY.enablePiiRedaction,
  };
}

function isValidRuntimeState(raw: unknown): raw is GuardrailRuntimeState {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<GuardrailRuntimeState>;
  return (
    Boolean(candidate.policy && typeof candidate.policy === 'object') &&
    Array.isArray(candidate.callTimestamps) &&
    Array.isArray(candidate.recentActionSignatures) &&
    Array.isArray(candidate.pendingApprovals) &&
    Array.isArray(candidate.auditLog) &&
    typeof candidate.sessionStartedAt === 'string'
  );
}

function sanitizeGovernanceMetrics(
  raw: unknown,
  auditLog: AuditLogEntry[]
): GovernanceMetrics {
  if (!raw || typeof raw !== 'object') {
    return computeGovernanceMetricsFromAuditLog(auditLog);
  }
  const candidate = raw as Partial<GovernanceMetrics>;
  const validSaved =
    typeof candidate.savedSpend === 'number' &&
    Number.isFinite(candidate.savedSpend) &&
    candidate.savedSpend >= 0
      ? Math.round((candidate.savedSpend + Number.EPSILON) * 100) / 100
      : null;

  if (validSaved === null) {
    return computeGovernanceMetricsFromAuditLog(auditLog);
  }

  const derived = computeGovernanceMetricsFromAuditLog(auditLog);

  return {
    savedSpend: validSaved,
    autoBlockedCount:
      typeof candidate.autoBlockedCount === 'number' &&
      Number.isInteger(candidate.autoBlockedCount) &&
      candidate.autoBlockedCount >= 0
        ? candidate.autoBlockedCount
        : 0,
    rejectedCount:
      typeof candidate.rejectedCount === 'number' &&
      Number.isInteger(candidate.rejectedCount) &&
      candidate.rejectedCount >= 0
        ? candidate.rejectedCount
        : 0,
    allowedCount:
      typeof candidate.allowedCount === 'number' &&
      Number.isInteger(candidate.allowedCount) &&
      candidate.allowedCount >= 0
        ? candidate.allowedCount
        : 0,
    approvedCount:
      typeof candidate.approvedCount === 'number' &&
      Number.isInteger(candidate.approvedCount) &&
      candidate.approvedCount >= 0
        ? candidate.approvedCount
        : 0,
    blockedInjectionCount:
      typeof candidate.blockedInjectionCount === 'number' &&
      Number.isInteger(candidate.blockedInjectionCount) &&
      candidate.blockedInjectionCount >= 0
        ? candidate.blockedInjectionCount
        : derived.blockedInjectionCount ?? 0,
    piiSanitizedCount:
      typeof candidate.piiSanitizedCount === 'number' &&
      Number.isInteger(candidate.piiSanitizedCount) &&
      candidate.piiSanitizedCount >= 0
        ? candidate.piiSanitizedCount
        : derived.piiSanitizedCount ?? 0,
  };
}

function sanitizeRecentWebhookAlerts(raw: unknown): WebhookAlertRecord[] {
  if (!Array.isArray(raw)) return [];
  const valid: WebhookAlertRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<WebhookAlertRecord>;
    if (
      typeof rec.id === 'string' &&
      typeof rec.timestamp === 'string' &&
      typeof rec.actionName === 'string' &&
      typeof rec.targetHost === 'string' &&
      typeof rec.ok === 'boolean' &&
      typeof rec.message === 'string'
    ) {
      valid.push({
        id: rec.id,
        timestamp: rec.timestamp,
        event: rec.event === 'BLOCK' ? 'BLOCK' : 'NEEDS_APPROVAL',
        ...(typeof rec.approvalId === 'string' ? { approvalId: rec.approvalId } : {}),
        actionName: rec.actionName,
        targetHost: rec.targetHost,
        isTest: Boolean(rec.isTest),
        ok: rec.ok,
        statusCode: typeof rec.statusCode === 'number' ? rec.statusCode : undefined,
        message: rec.message,
      });
    }
    if (valid.length >= MAX_RECENT_WEBHOOK_ALERTS) break;
  }
  return valid;
}

function boundRuntimeState(state: GuardrailRuntimeState): GuardrailRuntimeState {
  const safeCalls = Array.isArray(state.callTimestamps)
    ? state.callTimestamps.slice(-MAX_CALL_TIMESTAMPS)
    : [];
  const safeSignatures = Array.isArray(state.recentActionSignatures)
    ? state.recentActionSignatures.slice(-MAX_ACTION_SIGNATURES)
    : [];
  const safeApprovals = Array.isArray(state.pendingApprovals)
    ? state.pendingApprovals.slice(0, MAX_PENDING_APPROVALS)
    : [];
  const safeAudit = Array.isArray(state.auditLog)
    ? state.auditLog.slice(0, MAX_AUDIT_LOG_ENTRIES)
    : [];

  return {
    ...state,
    reservedBudget: computeReservedBudget(safeApprovals),
    callTimestamps: safeCalls,
    recentActionSignatures: safeSignatures,
    pendingApprovals: safeApprovals,
    auditLog: safeAudit,
    governanceMetrics: sanitizeGovernanceMetrics(state.governanceMetrics, safeAudit),
    recentWebhookAlerts: sanitizeRecentWebhookAlerts(state.recentWebhookAlerts),
  };
}

export function savePersistedStore(store: PersistedAgentPulseStore): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const boundedState = boundRuntimeState(store.runtimeState);
  // Never write process.env.AGENTPULSE_API_KEY or process.env.WEBHOOK_URL to disk; keep env-sourced values strictly in memory.
  const persistedApiKey = store.apiKeySource === 'env' ? '' : store.apiKey;
  const persistedWebhookUrl = store.webhookSource === 'env' ? '' : (store.approvalWebhookUrl ?? '');
  const payload = {
    version: 1 as const,
    apiKey: persistedApiKey,
    apiKeySource: store.apiKeySource,
    approvalWebhookUrl: persistedWebhookUrl,
    webhookSource: store.webhookSource ?? (persistedWebhookUrl ? 'custom' : 'none'),
    runtimeState: boundedState,
    updatedAt: new Date().toISOString(),
  };

  const uniqueSuffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpFile = `${STORE_FILE}.${uniqueSuffix}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, STORE_FILE);
  } finally {
    if (fs.existsSync(tmpFile)) {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup failure after rename or write failure
      }
    }
  }
}

export function loadOrInitializeStore(): PersistedAgentPulseStore {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const envKey = getConfiguredEnvApiKey();

  if (fs.existsSync(STORE_FILE)) {
    try {
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAgentPulseStore>;
      if (parsed && isValidRuntimeState(parsed.runtimeState)) {
        const storedSource: ApiKeySource =
          parsed.apiKeySource === 'env' ||
          parsed.apiKeySource === 'custom' ||
          parsed.apiKeySource === 'generated'
            ? parsed.apiKeySource
            : 'generated';

        let resolvedKey = '';
        let resolvedSource: ApiKeySource = storedSource;

        if (storedSource === 'env') {
          if (envKey) {
            resolvedKey = envKey;
            resolvedSource = 'env';
          } else {
            resolvedKey = generateAgentPulseApiKey();
            resolvedSource = 'generated';
          }
        } else if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim().length >= 8) {
          resolvedKey = parsed.apiKey.trim();
        } else if (envKey) {
          resolvedKey = envKey;
          resolvedSource = 'env';
        } else {
          resolvedKey = generateAgentPulseApiKey();
          resolvedSource = 'generated';
        }

        const envWebhookUrl = getConfiguredEnvWebhookUrl();
        const storedWebhookUrl =
          typeof parsed.approvalWebhookUrl === 'string' ? parsed.approvalWebhookUrl.trim() : '';
        const storedWebhookSource: WebhookSource =
          parsed.webhookSource === 'env' ||
          parsed.webhookSource === 'custom' ||
          parsed.webhookSource === 'cleared' ||
          parsed.webhookSource === 'none'
            ? parsed.webhookSource
            : storedWebhookUrl
              ? 'custom'
              : 'none';

        let resolvedWebhookUrl = '';
        let resolvedWebhookSource: WebhookSource = storedWebhookSource;
        if (storedWebhookSource === 'custom' && storedWebhookUrl) {
          resolvedWebhookUrl = storedWebhookUrl;
        } else if (storedWebhookSource !== 'cleared' && envWebhookUrl) {
          resolvedWebhookUrl = envWebhookUrl;
          resolvedWebhookSource = 'env';
        } else if (storedWebhookSource === 'cleared') {
          resolvedWebhookUrl = '';
          resolvedWebhookSource = 'cleared';
        } else {
          resolvedWebhookUrl = '';
          resolvedWebhookSource = 'none';
        }

        const loaded: PersistedAgentPulseStore = {
          version: 1,
          apiKey: resolvedKey,
          apiKeySource: resolvedSource,
          approvalWebhookUrl: resolvedWebhookUrl,
          webhookSource: resolvedWebhookSource,
          runtimeState: boundRuntimeState({
            ...parsed.runtimeState,
            policy: sanitizePolicy(parsed.runtimeState.policy),
          }),
          updatedAt:
            typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        };

        if (storedSource === 'env' && resolvedSource === 'generated') {
          savePersistedStore(loaded);
        }
        return loaded;
      }
      console.warn('[AgentPulse] Persisted store failed validation; initializing default seed state.');
    } catch {
      console.warn('[AgentPulse] Failed to read persisted store; initializing default seed state.');
    }
  }

  const envWebhookUrl = getConfiguredEnvWebhookUrl();
  const initialStore: PersistedAgentPulseStore = {
    version: 1,
    apiKey: envKey || generateAgentPulseApiKey(),
    apiKeySource: envKey ? 'env' : 'generated',
    approvalWebhookUrl: envWebhookUrl,
    webhookSource: envWebhookUrl ? 'env' : 'none',
    runtimeState: createInitialRuntimeState(),
    updatedAt: new Date().toISOString(),
  };
  savePersistedStore(initialStore);
  return initialStore;
}

export function getStoreHealth(): { ok: boolean; writable: boolean } {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.accessSync(DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
    return { ok: true, writable: true };
  } catch {
    return { ok: false, writable: false };
  }
}
