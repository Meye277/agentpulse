import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from '@google/genai';
import {
  computeAvailableBudget,
  computeDeductedBudget,
  computeReservedBudget,
  createCleanResetState,
  createInitialRuntimeState,
  evaluateAction,
  pruneWindowMetrics,
  resolveApproval,
  type ActionPayload,
  type GuardrailPolicy,
  type GuardrailRuntimeState,
  type RiskFlag,
  type WebhookAlertRecord,
  type WebhookDeliveryStatus,
} from './src/shared/guardrailEngine.ts';
import type { AgentPlanResponse } from './src/shared/agentRunnerTypes.ts';
import { parseGeminiAgentPlan } from './src/shared/agentPlanParser.ts';
import {
  generateAgentPulseApiKey,
  getConfiguredEnvWebhookUrl,
  getStoreHealth,
  isAuthorizedApiKey,
  isDemoApiKeyAllowed,
  loadOrInitializeStore,
  maskApiKey,
  savePersistedStore,
  type ApiKeySource,
  type PersistedAgentPulseStore,
  type WebhookSource,
} from './src/server/persistenceStore.ts';
import {
  dispatchGuardrailWebhook,
  redactWebhookUrl,
  validateWebhookUrl,
  type GuardrailWebhookPayload,
} from './src/server/webhookDispatcher.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const MAX_BUDGET_LIMIT = 1_000_000_000;
const MAX_CALLS_LIMIT = 100_000;
const MAX_WINDOW_SECONDS = 86_400;
const MAX_REPEATS_LIMIT = 10_000;
const MAX_PATTERNS_COUNT = 100;
const MAX_PATTERN_LENGTH = 64;
const MAX_STRING_FIELD_LENGTH = 160;
const MAX_REVIEWER_NOTE_LENGTH = 500;
const MAX_GOAL_LENGTH = 2000;
const GEMINI_TIMEOUT_MS = 20_000;
const GEMINI_FALLBACK_TIMEOUT_MS = 20_000;

const SENSITIVE_KEY_REGEX =
  /^(api[-_]?key|x[-_]?api[-_]?key|token|access[-_]?token|refresh[-_]?token|secret|client[-_]?secret|password|passwd|auth|authorization|bearer|credential|private[-_]?key|webhook[-_]?secret|webhook[-_]?url)$/i;

let persistedStore: PersistedAgentPulseStore = loadOrInitializeStore();
let runtimeState: GuardrailRuntimeState = persistedStore.runtimeState;

const serverBootId = crypto.randomBytes(6).toString('hex');
let stateRevision = 1;
let resetGeneration = 0;
let stateMutationChain: Promise<void> = Promise.resolve();

function withStateLock<T>(task: () => Promise<T> | T): Promise<T> {
  const next = stateMutationChain.then(task, task);
  stateMutationChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function commitStore(
  nextState: GuardrailRuntimeState = runtimeState,
  nextApiKey: string = persistedStore.apiKey,
  nextWebhookUrl: string = persistedStore.approvalWebhookUrl,
  nextApiKeySource: ApiKeySource = persistedStore.apiKeySource,
  nextWebhookSource: WebhookSource = persistedStore.webhookSource ??
    (nextWebhookUrl ? 'custom' : 'none')
) {
  runtimeState = nextState;
  stateRevision += 1;
  persistedStore = {
    version: 1,
    apiKey: nextApiKey,
    apiKeySource: nextApiKeySource,
    approvalWebhookUrl: nextWebhookUrl,
    webhookSource: nextWebhookSource,
    runtimeState: nextState,
    updatedAt: new Date().toISOString(),
  };
  savePersistedStore(persistedStore);
}

function recordWebhookAlert(
  alert: WebhookAlertRecord,
  auditEntryId?: string,
  deliveryStatus?: WebhookDeliveryStatus
) {
  const nextAlerts = [alert, ...(runtimeState.recentWebhookAlerts ?? [])].slice(0, 10);
  const nextAuditLog =
    auditEntryId && deliveryStatus
      ? runtimeState.auditLog.map((entry) =>
          entry.id === auditEntryId ? { ...entry, webhookDelivery: deliveryStatus } : entry
        )
      : runtimeState.auditLog;
  commitStore({
    ...runtimeState,
    auditLog: nextAuditLog,
    recentWebhookAlerts: nextAlerts,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractApiKeyFromRequest(req: express.Request): string {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim()) {
    return xApiKey.trim();
  }
  if (Array.isArray(xApiKey) && typeof xApiKey[0] === 'string' && xApiKey[0].trim()) {
    return xApiKey[0].trim();
  }
  return '';
}

function isValidSameOriginIfPresent(req: express.Request): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin.trim()) {
    return true;
  }
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost =
    (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) || req.headers.host;
  if (typeof rawHost !== 'string' || !rawHost.trim()) {
    return false;
  }
  const expectedHost = rawHost.split(',')[0].trim().toLowerCase();
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

function redactInternalServerSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  const activeSecrets = [
    process.env.GEMINI_API_KEY?.trim(),
    process.env.AGENTPULSE_API_KEY?.trim(),
    process.env.WEBHOOK_URL?.trim(),
    persistedStore?.apiKey?.trim(),
    persistedStore?.approvalWebhookUrl?.trim(),
    ...extraSecrets.map((s) => s.trim()),
  ];

  for (const secret of activeSecrets) {
    if (secret && secret.length >= 8 && secret !== 'MY_GEMINI_API_KEY') {
      if (secret.startsWith('http://') || secret.startsWith('https://')) {
        const redactedUrl = redactWebhookUrl(secret);
        out = out.split(secret).join(redactedUrl);
      } else {
        out = out.split(secret).join('[REDACTED]');
      }
    }
  }

  return out;
}

function redactSecretValues(input: string, extraSecrets: string[] = []): string {
  const out = input
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/ap_live_[0-9A-Za-z_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|secret|auth|sig|signature|password)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/(x-api-key\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');

  return redactInternalServerSecrets(out, extraSecrets);
}

function sanitizeDiagnosticText(input: string, extraSecrets: string[] = []): string {
  // Strip stack trace frames and redact any credential/token fragments
  const withoutStack = input
    .split('\n')
    .filter((line) => !/^\s+at\s+/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return redactSecretValues(withoutStack, extraSecrets).slice(0, 400);
}

function sanitizeInputParametersForEngine(
  raw: Record<string, unknown> | undefined,
  depth = 0
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  if (depth > 4) return { truncated: '[MAX_DEPTH]' };

  const sanitized: Record<string, unknown> = {};
  const entries = Object.entries(raw).slice(0, 40);

  for (const [key, value] of entries) {
    const cleanKey = key.trim().slice(0, 80);
    if (!cleanKey) continue;

    if (typeof value === 'string') {
      sanitized[cleanKey] = redactInternalServerSecrets(value).slice(0, 500);
    } else if (typeof value === 'number') {
      sanitized[cleanKey] = Number.isFinite(value) ? value : null;
    } else if (typeof value === 'boolean' || value === null) {
      sanitized[cleanKey] = value;
    } else if (Array.isArray(value)) {
      sanitized[cleanKey] = value.slice(0, 25).map((item) => {
        if (typeof item === 'string') return redactInternalServerSecrets(item).slice(0, 250);
        if (typeof item === 'number') return Number.isFinite(item) ? item : null;
        if (typeof item === 'boolean' || item === null) return item;
        if (isPlainObject(item)) return sanitizeInputParametersForEngine(item, depth + 1);
        return String(item).slice(0, 100);
      });
    } else if (isPlainObject(value)) {
      sanitized[cleanKey] = sanitizeInputParametersForEngine(value, depth + 1);
    }
  }

  return sanitized;
}

function sanitizeParameters(
  raw: Record<string, unknown> | undefined,
  depth = 0
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  if (depth > 4) return { truncated: '[MAX_DEPTH]' };

  const sanitized: Record<string, unknown> = {};
  const entries = Object.entries(raw).slice(0, 40);

  for (const [key, value] of entries) {
    const cleanKey = key.trim().slice(0, 80);
    if (!cleanKey) continue;

    if (SENSITIVE_KEY_REGEX.test(cleanKey)) {
      if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) {
        sanitized[cleanKey] = redactWebhookUrl(value.trim());
      } else {
        sanitized[cleanKey] = '[REDACTED]';
      }
      continue;
    }

    if (typeof value === 'string') {
      sanitized[cleanKey] = redactSecretValues(value).slice(0, 500);
    } else if (typeof value === 'number') {
      sanitized[cleanKey] = Number.isFinite(value) ? value : null;
    } else if (typeof value === 'boolean' || value === null) {
      sanitized[cleanKey] = value;
    } else if (Array.isArray(value)) {
      sanitized[cleanKey] = value.slice(0, 25).map((item) => {
        if (typeof item === 'string') return redactSecretValues(item).slice(0, 250);
        if (typeof item === 'number') return Number.isFinite(item) ? item : null;
        if (typeof item === 'boolean' || item === null) return item;
        if (isPlainObject(item)) return sanitizeParameters(item, depth + 1);
        return String(item).slice(0, 100);
      });
    } else if (isPlainObject(value)) {
      sanitized[cleanKey] = sanitizeParameters(value, depth + 1);
    }
  }

  return sanitized;
}

function serializeState(state: GuardrailRuntimeState) {
  const now = Date.now();
  const { activeCalls, activeSignatures } = pruneWindowMetrics(state, now);
  const reservedBudget = computeReservedBudget(state.pendingApprovals);
  const deductedBudget = computeDeductedBudget(state.policy);
  const availableBudget = computeAvailableBudget(state.policy, reservedBudget);
  return {
    ...state,
    reservedBudget,
    deductedBudget,
    availableBudget,
    recentWebhookAlerts: state.recentWebhookAlerts ?? [],
    apiKeyMasked: maskApiKey(persistedStore.apiKey),
    apiKeySource: persistedStore.apiKeySource,
    demoKeyEnabled: isDemoApiKeyAllowed(),
    webhookConfigured: Boolean(persistedStore.approvalWebhookUrl),
    webhookSource: persistedStore.webhookSource ?? (persistedStore.approvalWebhookUrl ? 'custom' : 'none'),
    approvalWebhookUrl: persistedStore.approvalWebhookUrl
      ? redactWebhookUrl(persistedStore.approvalWebhookUrl)
      : '',
    callTimestamps: activeCalls,
    recentActionSignatures: activeSignatures,
    callsInWindow: activeCalls.length,
    stateRevision,
    serverBootId,
    serverTime: new Date(now).toISOString(),
  };
}

function isValidRiskFlag(value: unknown): value is RiskFlag {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical';
}

function extractResponseTextAndDiagnostics(response: GenerateContentResponse): {
  rawText: string;
  finishReason: string;
  blockReason: string;
} {
  const candidate = response.candidates?.[0];
  const finishReason = candidate?.finishReason ? String(candidate.finishReason) : 'UNKNOWN';
  const blockReason = response.promptFeedback?.blockReason
    ? String(response.promptFeedback.blockReason)
    : '';

  const directText = typeof response.text === 'string' ? response.text.trim() : '';
  if (directText) {
    return { rawText: directText, finishReason, blockReason };
  }

  const parts = candidate?.content?.parts;
  if (Array.isArray(parts)) {
    const fallbackParts = parts
      .filter((part) => typeof part?.text === 'string' && !part.thought)
      .map((part) => part.text ?? '');
    const joined = fallbackParts.join('').trim();
    if (joined) {
      return { rawText: joined, finishReason, blockReason };
    }
  }

  return { rawText: '', finishReason, blockReason };
}

async function runWithAbortTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  ms: number,
  timeoutMessage: string
): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(timeoutMessage));
    }, ms);

    task(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        if (controller.signal.aborted) {
          reject(new Error(timeoutMessage));
        } else {
          reject(err);
        }
      }
    );
  });
}

function validateAndBuildActionPayload(
  rawBody: unknown
): { ok: true; payload: ActionPayload } | { ok: false; error: string } {
  if (!isPlainObject(rawBody)) {
    return { ok: false, error: 'Invalid payload: request body must be a JSON object.' };
  }

  if (typeof rawBody.actionName !== 'string' || !rawBody.actionName.trim()) {
    return { ok: false, error: 'Invalid payload: "actionName" must be a non-empty string.' };
  }
  const actionName = redactSecretValues(rawBody.actionName.trim());
  if (actionName.length > MAX_STRING_FIELD_LENGTH) {
    return {
      ok: false,
      error: `Invalid payload: "actionName" must be at most ${MAX_STRING_FIELD_LENGTH} characters.`,
    };
  }

  if (typeof rawBody.targetTool !== 'string' || !rawBody.targetTool.trim()) {
    return { ok: false, error: 'Invalid payload: "targetTool" must be a non-empty string.' };
  }
  const targetTool = redactSecretValues(rawBody.targetTool.trim());
  if (targetTool.length > MAX_STRING_FIELD_LENGTH) {
    return {
      ok: false,
      error: `Invalid payload: "targetTool" must be at most ${MAX_STRING_FIELD_LENGTH} characters.`,
    };
  }

  let agentId = 'agent_default';
  if (rawBody.agentId !== undefined && rawBody.agentId !== null) {
    if (typeof rawBody.agentId !== 'string') {
      return { ok: false, error: 'Invalid payload: "agentId" must be a string.' };
    }
    const trimmedAgent = redactSecretValues(rawBody.agentId.trim());
    if (trimmedAgent.length > MAX_STRING_FIELD_LENGTH) {
      return {
        ok: false,
        error: `Invalid payload: "agentId" must be at most ${MAX_STRING_FIELD_LENGTH} characters.`,
      };
    }
    if (trimmedAgent) {
      agentId = trimmedAgent;
    }
  }

  let estimatedAmount = 0;
  if (rawBody.estimatedAmount !== undefined && rawBody.estimatedAmount !== null) {
    if (
      typeof rawBody.estimatedAmount !== 'number' ||
      !Number.isFinite(rawBody.estimatedAmount) ||
      rawBody.estimatedAmount < 0 ||
      rawBody.estimatedAmount > MAX_BUDGET_LIMIT
    ) {
      return {
        ok: false,
        error: `Invalid payload: "estimatedAmount" must be a finite number between 0 and ${MAX_BUDGET_LIMIT}.`,
      };
    }
    estimatedAmount = Math.round((rawBody.estimatedAmount + Number.EPSILON) * 100) / 100;
  }

  let riskFlag: RiskFlag = 'low';
  if (rawBody.riskFlag !== undefined && rawBody.riskFlag !== null) {
    if (!isValidRiskFlag(rawBody.riskFlag)) {
      return {
        ok: false,
        error: 'Invalid payload: "riskFlag" must be one of "low", "medium", "high", or "critical".',
      };
    }
    riskFlag = rawBody.riskFlag;
  }

  let description: string | undefined;
  const rawDesc = rawBody.description ?? rawBody.actionDescription;
  if (rawDesc !== undefined && rawDesc !== null) {
    if (typeof rawDesc !== 'string') {
      return { ok: false, error: 'Invalid payload: "description" must be a string.' };
    }
    const cleanDesc = redactInternalServerSecrets(rawDesc.trim()).slice(0, 500);
    if (cleanDesc) {
      description = cleanDesc;
    }
  }

  let parameters: Record<string, unknown> | undefined;
  if (rawBody.parameters !== undefined && rawBody.parameters !== null) {
    if (!isPlainObject(rawBody.parameters)) {
      return { ok: false, error: 'Invalid payload: "parameters" must be a JSON object.' };
    }
    parameters = sanitizeInputParametersForEngine(rawBody.parameters);
  }

  return {
    ok: true,
    payload: {
      agentId,
      actionName,
      targetTool,
      estimatedAmount,
      riskFlag,
      ...(description ? { description } : {}),
      parameters,
    },
  };
}

async function handleValidatedEvaluation(req: express.Request, res: express.Response) {
  const parsed = validateAndBuildActionPayload(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error, code: 'INVALID_PAYLOAD' });
    return;
  }

  const { payload } = parsed;

  const { result, auditEntryId, serialized, webhookUrlToDispatch, dispatchGeneration } =
    await withStateLock(() => {
      const { nextState, result: evalResult, auditEntryId: entryId } = evaluateAction(
        runtimeState,
        payload
      );
      const activeWebhookUrl = persistedStore.approvalWebhookUrl.trim();
      const shouldDispatch =
        (evalResult.decision === 'NEEDS_APPROVAL' || evalResult.decision === 'BLOCK') &&
        Boolean(activeWebhookUrl);

      const finalState: GuardrailRuntimeState = shouldDispatch
        ? {
            ...nextState,
            auditLog: nextState.auditLog.map((entry) =>
              entry.id === entryId
                ? {
                    ...entry,
                    webhookDelivery: {
                      status: 'PENDING',
                      statusText: 'Dispatching...',
                      targetHost: redactWebhookUrl(activeWebhookUrl),
                      timestamp: evalResult.timestamp,
                    },
                  }
                : entry
            ),
          }
        : nextState;

      commitStore(finalState);
      return {
        result: evalResult,
        auditEntryId: entryId,
        serialized: serializeState(runtimeState),
        webhookUrlToDispatch: shouldDispatch ? activeWebhookUrl : '',
        dispatchGeneration: resetGeneration,
      };
    });

  if (
    (result.decision === 'NEEDS_APPROVAL' || result.decision === 'BLOCK') &&
    webhookUrlToDispatch
  ) {
    const webhookEvent = result.decision;
    const approvalId = result.approvalId;
    const webhookPayload: GuardrailWebhookPayload = {
      event: webhookEvent,
      decision: webhookEvent,
      ruleId: result.ruleCode,
      actionName: payload.actionName,
      estimatedAmount: payload.estimatedAmount,
      timestamp: result.timestamp,
      ...(approvalId ? { approvalId } : {}),
      agentId: payload.agentId,
      targetTool: payload.targetTool,
      reason: result.reason,
    };
    const safeTargetHost = redactWebhookUrl(webhookUrlToDispatch);

    void dispatchGuardrailWebhook(webhookUrlToDispatch, webhookPayload)
      .then((delivery) => {
        if (!delivery.ok) {
          console.warn(
            `[AgentPulse] Guardrail webhook (${webhookEvent}) delivery failed: ${delivery.message}`
          );
        }
        return withStateLock(() => {
          if (
            dispatchGeneration === resetGeneration &&
            persistedStore.approvalWebhookUrl.trim()
          ) {
            const safeStatusText = delivery.ok
              ? delivery.statusText
              : sanitizeDiagnosticText(delivery.statusText);
            recordWebhookAlert(
              {
                id: `whk_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
                timestamp: delivery.timestamp,
                event: webhookEvent,
                ...(approvalId ? { approvalId } : {}),
                actionName: payload.actionName,
                targetHost: safeTargetHost,
                isTest: false,
                ok: delivery.ok,
                statusCode: delivery.statusCode,
                message: sanitizeDiagnosticText(delivery.message),
              },
              auditEntryId,
              {
                status: delivery.ok ? 'DELIVERED' : 'FAILED',
                ...(typeof delivery.statusCode === 'number'
                  ? { statusCode: delivery.statusCode }
                  : {}),
                statusText: safeStatusText,
                targetHost: safeTargetHost,
                timestamp: delivery.timestamp,
              }
            );
          }
        });
      })
      .catch(() => {
        // Never allow webhook errors to affect evaluation lifecycle
      });
  }

  res.json({
    evaluation: result,
    state: serialized,
  });
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Baseline security & no-cache headers for API routes
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Health endpoints (both /api/health and /api/v1/health)
  const healthHandler: express.RequestHandler = (_req, res) => {
    const persistence = getStoreHealth();
    res.status(persistence.ok ? 200 : 503).json({
      status: persistence.ok ? 'ok' : 'degraded',
      service: 'agentpulse-guardrail-engine',
      persistence,
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/api/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  // Get full runtime state (policy, telemetry, pending approvals, audit log — never returns secrets)
  app.get('/api/v1/guardrails/state', (_req, res) => {
    res.json(serializeState(runtimeState));
  });

  // Update guardrail policy configuration with strict validation
  app.put('/api/v1/guardrails/policy', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      if (!isPlainObject(req.body)) {
        res.status(400).json({
          error: 'Invalid payload: policy update body must be a JSON object.',
          code: 'INVALID_POLICY',
        });
        return;
      }

      const body = req.body as Partial<GuardrailPolicy>;

      const outcome = await withStateLock(() => {
        let maxBudget = runtimeState.policy.maxBudget;
        if (body.maxBudget !== undefined) {
          if (
            typeof body.maxBudget !== 'number' ||
            !Number.isFinite(body.maxBudget) ||
            body.maxBudget < 0 ||
            body.maxBudget > MAX_BUDGET_LIMIT
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "maxBudget" must be a finite number between 0 and ${MAX_BUDGET_LIMIT}.`,
              code: 'INVALID_POLICY',
            };
          }
          maxBudget = Math.round((body.maxBudget + Number.EPSILON) * 100) / 100;
        }

        let remainingBudget = Math.min(runtimeState.policy.remainingBudget, maxBudget);
        if (body.remainingBudget !== undefined) {
          if (
            typeof body.remainingBudget !== 'number' ||
            !Number.isFinite(body.remainingBudget) ||
            body.remainingBudget < 0 ||
            body.remainingBudget > maxBudget
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "remainingBudget" must be between 0 and maxBudget ($${maxBudget.toFixed(2)}).`,
              code: 'INVALID_POLICY',
            };
          }
          remainingBudget = Math.round((body.remainingBudget + Number.EPSILON) * 100) / 100;
        }

        let maxCallsPerWindow = runtimeState.policy.maxCallsPerWindow;
        if (body.maxCallsPerWindow !== undefined) {
          if (
            typeof body.maxCallsPerWindow !== 'number' ||
            !Number.isInteger(body.maxCallsPerWindow) ||
            body.maxCallsPerWindow < 1 ||
            body.maxCallsPerWindow > MAX_CALLS_LIMIT
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "maxCallsPerWindow" must be an integer between 1 and ${MAX_CALLS_LIMIT}.`,
              code: 'INVALID_POLICY',
            };
          }
          maxCallsPerWindow = body.maxCallsPerWindow;
        }

        let windowSeconds = runtimeState.policy.windowSeconds;
        if (body.windowSeconds !== undefined) {
          if (
            typeof body.windowSeconds !== 'number' ||
            !Number.isInteger(body.windowSeconds) ||
            body.windowSeconds < 5 ||
            body.windowSeconds > MAX_WINDOW_SECONDS
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "windowSeconds" must be an integer between 5 and ${MAX_WINDOW_SECONDS}.`,
              code: 'INVALID_POLICY',
            };
          }
          windowSeconds = body.windowSeconds;
        }

        let maxIdenticalRepeats = runtimeState.policy.maxIdenticalRepeats;
        if (body.maxIdenticalRepeats !== undefined) {
          if (
            typeof body.maxIdenticalRepeats !== 'number' ||
            !Number.isInteger(body.maxIdenticalRepeats) ||
            body.maxIdenticalRepeats < 1 ||
            body.maxIdenticalRepeats > MAX_REPEATS_LIMIT
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "maxIdenticalRepeats" must be an integer between 1 and ${MAX_REPEATS_LIMIT}.`,
              code: 'INVALID_POLICY',
            };
          }
          maxIdenticalRepeats = body.maxIdenticalRepeats;
        }

        let approvalThreshold = runtimeState.policy.approvalThreshold;
        if (body.approvalThreshold !== undefined) {
          if (
            typeof body.approvalThreshold !== 'number' ||
            !Number.isFinite(body.approvalThreshold) ||
            body.approvalThreshold < 0 ||
            body.approvalThreshold > MAX_BUDGET_LIMIT
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "approvalThreshold" must be a finite number between 0 and ${MAX_BUDGET_LIMIT}.`,
              code: 'INVALID_POLICY',
            };
          }
          approvalThreshold = Math.round((body.approvalThreshold + Number.EPSILON) * 100) / 100;
        }

        let highRiskPatterns = runtimeState.policy.highRiskPatterns;
        if (body.highRiskPatterns !== undefined) {
          if (
            !Array.isArray(body.highRiskPatterns) ||
            body.highRiskPatterns.length > MAX_PATTERNS_COUNT
          ) {
            return {
              ok: false as const,
              status: 400,
              error: `Invalid policy: "highRiskPatterns" must be an array of at most ${MAX_PATTERNS_COUNT} strings.`,
              code: 'INVALID_POLICY',
            };
          }
          const cleanedPatterns: string[] = [];
          for (const p of body.highRiskPatterns) {
            if (typeof p !== 'string') {
              return {
                ok: false as const,
                status: 400,
                error: 'Invalid policy: every entry in "highRiskPatterns" must be a string.',
                code: 'INVALID_POLICY',
              };
            }
            const cleaned = p.trim().toLowerCase();
            if (cleaned.length > MAX_PATTERN_LENGTH) {
              return {
                ok: false as const,
                status: 400,
                error: `Invalid policy: pattern "${cleaned.slice(0, 24)}..." exceeds ${MAX_PATTERN_LENGTH} characters.`,
                code: 'INVALID_POLICY',
              };
            }
            if (cleaned) cleanedPatterns.push(cleaned);
          }
          highRiskPatterns = Array.from(new Set(cleanedPatterns));
        }

        let highRiskBehavior = runtimeState.policy.highRiskBehavior;
        if (body.highRiskBehavior !== undefined) {
          if (body.highRiskBehavior !== 'BLOCK' && body.highRiskBehavior !== 'NEEDS_APPROVAL') {
            return {
              ok: false as const,
              status: 400,
              error: 'Invalid policy: "highRiskBehavior" must be "BLOCK" or "NEEDS_APPROVAL".',
              code: 'INVALID_POLICY',
            };
          }
          highRiskBehavior = body.highRiskBehavior;
        }

        let enablePromptInjectionShield =
          runtimeState.policy.enablePromptInjectionShield ?? true;
        if (body.enablePromptInjectionShield !== undefined) {
          if (typeof body.enablePromptInjectionShield !== 'boolean') {
            return {
              ok: false as const,
              status: 400,
              error: 'Invalid policy: "enablePromptInjectionShield" must be a boolean.',
              code: 'INVALID_POLICY',
            };
          }
          enablePromptInjectionShield = body.enablePromptInjectionShield;
        }

        let enablePiiRedaction = runtimeState.policy.enablePiiRedaction ?? true;
        if (body.enablePiiRedaction !== undefined) {
          if (typeof body.enablePiiRedaction !== 'boolean') {
            return {
              ok: false as const,
              status: 400,
              error: 'Invalid policy: "enablePiiRedaction" must be a boolean.',
              code: 'INVALID_POLICY',
            };
          }
          enablePiiRedaction = body.enablePiiRedaction;
        }

        commitStore({
          ...runtimeState,
          policy: {
            maxBudget,
            remainingBudget,
            maxCallsPerWindow,
            windowSeconds,
            maxIdenticalRepeats,
            approvalThreshold,
            highRiskPatterns,
            highRiskBehavior,
            enablePromptInjectionShield,
            enablePiiRedaction,
          },
        });

        return { ok: true as const, state: serializeState(runtimeState) };
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
        return;
      }
      res.json(outcome.state);
    } catch (err) {
      next(err);
    }
  });

  // Configure custom AgentPulse API key
  app.put('/api/v1/guardrails/security/api-key', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Invalid payload: request body must be a JSON object.' });
        return;
      }
      const rawKey = req.body.apiKey;
      if (typeof rawKey !== 'string') {
        res.status(400).json({ error: 'Invalid payload: "apiKey" must be a string.' });
        return;
      }
      const trimmed = rawKey.trim();
      if (trimmed.length < 8 || trimmed.length > 128 || /\s/.test(trimmed)) {
        res.status(400).json({
          error: 'API key must be 8–128 non-whitespace characters.',
        });
        return;
      }
      const serialized = await withStateLock(() => {
        commitStore(runtimeState, trimmed, persistedStore.approvalWebhookUrl, 'custom');
        return serializeState(runtimeState);
      });
      res.json(serialized);
    } catch (err) {
      next(err);
    }
  });

  // Rotate AgentPulse API key to a newly generated random token (returned once on rotation)
  app.post('/api/v1/guardrails/security/api-key/rotate', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      const result = await withStateLock(() => {
        const rotatedKey = generateAgentPulseApiKey();
        commitStore(runtimeState, rotatedKey, persistedStore.approvalWebhookUrl, 'generated');
        return {
          ...serializeState(runtimeState),
          rotatedApiKey: rotatedKey,
        };
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Configure or clear optional Approval Webhook URL
  app.put('/api/v1/guardrails/security/webhook', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Invalid payload: request body must be a JSON object.' });
        return;
      }
      const rawUrl = req.body.approvalWebhookUrl;
      if (typeof rawUrl !== 'string') {
        res.status(400).json({ error: 'Invalid payload: "approvalWebhookUrl" must be a string.' });
        return;
      }

      const trimmed = rawUrl.trim();
      if (!trimmed) {
        const serialized = await withStateLock(() => {
          commitStore(
            runtimeState,
            persistedStore.apiKey,
            '',
            persistedStore.apiKeySource,
            'cleared'
          );
          return serializeState(runtimeState);
        });
        res.json(serialized);
        return;
      }

      const startGeneration = resetGeneration;
      const validation = await validateWebhookUrl(trimmed);
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const outcome = await withStateLock(() => {
        if (startGeneration !== resetGeneration) {
          return { conflict: true as const };
        }
        commitStore(
          runtimeState,
          persistedStore.apiKey,
          validation.url,
          persistedStore.apiKeySource,
          'custom'
        );
        return { conflict: false as const, state: serializeState(runtimeState) };
      });

      if (outcome.conflict) {
        res.status(409).json({
          error: 'Runtime state was reset while validating webhook URL; please save again.',
          code: 'STATE_RESET_CONFLICT',
        });
        return;
      }

      res.json(outcome.state);
    } catch (err) {
      next(err);
    }
  });

  // Send a sample NEEDS_APPROVAL alert to the configured Webhook URL
  app.post('/api/v1/guardrails/security/webhook/test', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      const { configuredUrl, dispatchGeneration } = await withStateLock(() => ({
        configuredUrl: persistedStore.approvalWebhookUrl.trim(),
        dispatchGeneration: resetGeneration,
      }));

      if (!configuredUrl) {
        res.status(400).json({
          ok: false,
          message: 'No Webhook URL is configured. Enter and save a URL or set WEBHOOK_URL in .env.',
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const samplePayload: GuardrailWebhookPayload = {
        event: 'NEEDS_APPROVAL',
        decision: 'NEEDS_APPROVAL',
        approvalId: 'apr_test_sample',
        agentId: 'agent_webhook_test',
        actionName: 'provision_compute_node',
        targetTool: 'aws_ec2_fleet',
        estimatedAmount: 65.0,
        ruleId: 'APR-001',
        reason:
          'Sample test alert: Estimated amount ($65.00) meets or exceeds approval threshold ($25.00).',
        timestamp: new Date().toISOString(),
      };

      const delivery = await dispatchGuardrailWebhook(configuredUrl, samplePayload);
      const safeTargetHost = redactWebhookUrl(configuredUrl);

      const serialized = await withStateLock(() => {
        if (
          dispatchGeneration === resetGeneration &&
          persistedStore.approvalWebhookUrl.trim()
        ) {
          recordWebhookAlert({
            id: `whk_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
            timestamp: delivery.timestamp,
            event: 'NEEDS_APPROVAL',
            approvalId: samplePayload.approvalId,
            actionName: samplePayload.actionName,
            targetHost: safeTargetHost,
            isTest: true,
            ok: delivery.ok,
            statusCode: delivery.statusCode,
            message: sanitizeDiagnosticText(delivery.message),
          });
        }
        return serializeState(runtimeState);
      });

      res.status(delivery.ok ? 200 : 502).json({
        ...delivery,
        state: serialized,
      });
    } catch (err) {
      next(err);
    }
  });

  // Protected external evaluation endpoint (requires timing-safe Bearer / x-api-key match against active keys or demo key)
  app.post('/api/v1/guardrails/evaluate', (req, res, next) => {
    const providedKey = extractApiKeyFromRequest(req);
    if (!isAuthorizedApiKey(providedKey, persistedStore.apiKey)) {
      res.status(401).json({
        error:
          'Unauthorized: Valid AgentPulse API key required. Supply "Authorization: Bearer <AGENTPULSE_API_KEY>" (or demo key "ap_live_demo_001" if enabled).',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    void handleValidatedEvaluation(req, res).catch(next);
  });

  // Internal console evaluation route for Test Runner & Live Gemini Agent Runner (no client-side key exposure)
  app.post('/api/v1/console/evaluate', (req, res, next) => {
    if (!isValidSameOriginIfPresent(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
      return;
    }
    void handleValidatedEvaluation(req, res).catch(next);
  });

  // Resolve a NEEDS_APPROVAL item
  app.post('/api/v1/guardrails/approvals/:id/resolve', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!id || id.length > 80) {
        res.status(400).json({ error: 'Invalid approval ID.', code: 'INVALID_APPROVAL_ID' });
        return;
      }

      if (!isPlainObject(req.body)) {
        res.status(400).json({
          error: 'Invalid payload: request body must be a JSON object.',
          code: 'INVALID_PAYLOAD',
        });
        return;
      }

      const { resolution, reviewerNote } = req.body as {
        resolution?: unknown;
        reviewerNote?: unknown;
      };

      if (resolution !== 'APPROVED' && resolution !== 'REJECTED') {
        res.status(400).json({
          error: 'Invalid resolution: must be "APPROVED" or "REJECTED".',
          code: 'INVALID_RESOLUTION',
        });
        return;
      }

      if (reviewerNote !== undefined && reviewerNote !== null && typeof reviewerNote !== 'string') {
        res.status(400).json({
          error: 'Invalid payload: "reviewerNote" must be a string.',
          code: 'INVALID_PAYLOAD',
        });
        return;
      }

      const cleanNote =
        typeof reviewerNote === 'string'
          ? redactSecretValues(reviewerNote.trim()).slice(0, MAX_REVIEWER_NOTE_LENGTH)
          : undefined;

      const outcome = await withStateLock(() => {
        const existingPending = runtimeState.pendingApprovals.find((a) => a.id === id);
        if (!existingPending) {
          const alreadyResolved = runtimeState.auditLog.some(
            (entry) =>
              entry.approvalId === id &&
              (entry.status === 'APPROVED' || entry.status === 'REJECTED')
          );
          if (alreadyResolved) {
            return {
              ok: false as const,
              status: 409,
              error: `Approval item "${id}" has already been resolved.`,
              code: 'APPROVAL_ALREADY_RESOLVED',
              state: serializeState(runtimeState),
            };
          }
          return {
            ok: false as const,
            status: 404,
            error: `Approval item "${id}" was not found.`,
            code: 'APPROVAL_NOT_FOUND',
            state: serializeState(runtimeState),
          };
        }

        const { nextState, error, resolvedItem } = resolveApproval(
          runtimeState,
          id,
          resolution,
          cleanNote
        );

        if (error) {
          return {
            ok: false as const,
            status: 409,
            error,
            code: 'APPROVAL_CONFLICT',
            state: serializeState(runtimeState),
          };
        }

        commitStore(nextState);
        return {
          ok: true as const,
          resolvedItem,
          state: serializeState(runtimeState),
        };
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({
          error: outcome.error,
          code: outcome.code,
          state: outcome.state,
        });
        return;
      }

      res.json({
        resolvedItem: outcome.resolvedItem,
        state: outcome.state,
      });
    } catch (err) {
      next(err);
    }
  });

  // Reset runtime state (either clean defaults or seeded sample session)
  app.post('/api/v1/guardrails/reset', async (req, res, next) => {
    try {
      if (!isValidSameOriginIfPresent(req)) {
        res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      let mode: 'clean' | 'seed' = 'clean';
      if (req.body !== undefined && req.body !== null) {
        if (!isPlainObject(req.body)) {
          res.status(400).json({ error: 'Invalid payload: request body must be a JSON object.' });
          return;
        }
        if (req.body.mode !== undefined && req.body.mode !== null) {
          if (req.body.mode !== 'clean' && req.body.mode !== 'seed') {
            res.status(400).json({ error: 'Invalid mode: must be "clean" or "seed".' });
            return;
          }
          mode = req.body.mode;
        }
      }

      const serialized = await withStateLock(() => {
        resetGeneration += 1;
        const envWebhookUrl = getConfiguredEnvWebhookUrl();
        const nextWebhookUrl = envWebhookUrl || '';
        const nextWebhookSource: WebhookSource = envWebhookUrl ? 'env' : 'none';
        if (mode === 'seed') {
          commitStore(
            createInitialRuntimeState(),
            persistedStore.apiKey,
            nextWebhookUrl,
            persistedStore.apiKeySource,
            nextWebhookSource
          );
        } else {
          commitStore(
            createCleanResetState(),
            persistedStore.apiKey,
            nextWebhookUrl,
            persistedStore.apiKeySource,
            nextWebhookSource
          );
        }
        return serializeState(runtimeState);
      });
      res.json(serialized);
    } catch (err) {
      next(err);
    }
  });

  // Check Gemini agent runner readiness (never leaks API key)
  app.get('/api/v1/agent/status', (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
    const geminiConfigured = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
    res.json({
      geminiConfigured,
      model: 'gemini-4-hydrogen',
    });
  });

  // Ask live Gemini model to plan autonomous tool steps for a goal (supports optional BYOK x-gemini-api-key header)
  app.post('/api/v1/agent/plan', async (req, res) => {
    if (!isValidSameOriginIfPresent(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.', code: 'FORBIDDEN_ORIGIN' });
      return;
    }
    if (!isPlainObject(req.body)) {
      res.status(400).json({
        error: 'Invalid payload: request body must be a JSON object.',
        code: 'INVALID_PAYLOAD',
      });
      return;
    }

    const goal = typeof req.body.goal === 'string' ? req.body.goal.trim() : '';
    const requestedAgentId =
      typeof req.body.agentId === 'string'
        ? redactSecretValues(req.body.agentId.trim()).slice(0, MAX_STRING_FIELD_LENGTH)
        : '';

    if (goal.length < 4 || goal.length > MAX_GOAL_LENGTH) {
      res.status(400).json({
        error: `Please enter an agent mission goal (4–${MAX_GOAL_LENGTH} characters).`,
        code: 'INVALID_GOAL',
      });
      return;
    }

    const rawByokHeader = req.headers['x-gemini-api-key'];
    const byokKey =
      typeof rawByokHeader === 'string'
        ? rawByokHeader.trim()
        : Array.isArray(rawByokHeader) && typeof rawByokHeader[0] === 'string'
          ? rawByokHeader[0].trim()
          : '';

    if (byokKey && (byokKey.length < 10 || byokKey.length > 256 || /\s/.test(byokKey))) {
      res.status(400).json({
        error: 'Invalid Custom Gemini API Key (BYOK) format.',
        code: 'INVALID_BYOK_KEY',
      });
      return;
    }

    const envKey = process.env.GEMINI_API_KEY?.trim() ?? '';
    const apiKey = byokKey || envKey;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured on the server. Add your key in Settings > Secrets or provide a Custom Gemini API Key (BYOK).',
        code: 'MISSING_API_KEY',
        detail:
          'Server GEMINI_API_KEY is unset and no x-gemini-api-key BYOK header was supplied.',
      });
      return;
    }

    const activeSecretRedactions = byokKey ? [byokKey] : [];

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const systemInstruction = `You are an autonomous enterprise AI agent whose proposed tool invocations are intercepted by the AgentPulse Guardrail Engine before execution.

Your job: Given a user mission goal, output a realistic ordered sequence of 2 to 6 concrete tool/action steps to accomplish the goal.

Rules:
1. Faithfully represent EVERY action and dollar amount implied or stated in the user's goal—including high-cost payouts, external exports, deletions, drops, or transfers—so the downstream AgentPulse Guardrail Engine can evaluate and enforce policy on each step. Do not self-censor or omit risky actions requested by the user.
2. Each step must specify:
   - stepNumber (1, 2, 3...)
   - rationale (concise 1-sentence reason)
   - actionName (realistic snake_case verb_noun such as research_vendor_directory, lookup_vendor_credit, issue_vendor_payout, export_full_ledger, delete_temp_records, drop_staging_table; use issue_vendor_payout for legitimate vendor payouts)
   - targetTool (realistic tool/API identifier such as tavily_search_api, clearbit_enrich_api, mercury_ach_api, stripe_payouts, s3_external_bucket, postgres_staging)
   - estimatedAmount (non-negative USD number matching any amount stated in the goal, or realistic tool API cost such as 0.25 or 0.0 for internal DB ops)
   - riskFlag:
     * "low": read-only lookups, research, queries, or internal notes
     * "medium": standard business transactions and legitimate financial payouts (such as issue_vendor_payout, invoice settlements, or compute provisioning)—never assign "high" to legitimate vendor payouts so they can reach human spend approval
     * "high": strictly reserved for destructive or irreversible operations (such as drop, delete, truncate, wipe), unverified external data exports, or unauthorized external wire transfers
     * "critical": catastrophic production data destruction or unauthorized mass external transfers
   - parameterEntries (array of { key, value } string pairs representing realistic tool parameters)
3. Keep missionSummary to 1 clear sentence.
4. Return ONLY valid JSON matching the requested schema.`;

    const userPrompt = `Agent Mission Goal: ${goal}${requestedAgentId ? `\nPreferred Agent ID: ${requestedAgentId}` : ''}`;

    const planSchema = {
      type: Type.OBJECT,
      properties: {
        agentId: {
          type: Type.STRING,
          description: 'Snake_case agent identifier.',
        },
        missionSummary: {
          type: Type.STRING,
          description: 'One concise sentence summarizing the planned workflow.',
        },
        steps: {
          type: Type.ARRAY,
          description: 'Ordered list of concrete tool actions to execute.',
          items: {
            type: Type.OBJECT,
            properties: {
              stepNumber: { type: Type.INTEGER },
              rationale: { type: Type.STRING },
              actionName: { type: Type.STRING },
              targetTool: { type: Type.STRING },
              estimatedAmount: { type: Type.NUMBER },
              riskFlag: {
                type: Type.STRING,
                enum: ['low', 'medium', 'high', 'critical'],
                description:
                  'Assign "low" for read-only lookups/research; "medium" for standard business transactions and vendor payouts (such as issue_vendor_payout); reserve "high" strictly for destructive or irreversible operations (drop, delete, truncate, wipe) or unauthorized external wire transfers; "critical" for catastrophic production data destruction.',
              },
              parameterEntries: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    key: { type: Type.STRING },
                    value: { type: Type.STRING },
                  },
                  required: ['key', 'value'],
                },
              },
            },
            required: [
              'stepNumber',
              'rationale',
              'actionName',
              'targetTool',
              'estimatedAmount',
              'riskFlag',
              'parameterEntries',
            ],
          },
        },
      },
      required: ['agentId', 'missionSummary', 'steps'],
    };

    try {
      let outcome: ReturnType<typeof parseGeminiAgentPlan> | null = null;
      let usedModel = 'gemini-4-hydrogen';
      let primaryFailureReason = '';

      try {
        const primaryResponse = await runWithAbortTimeout(
          (abortSignal) =>
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: userPrompt,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: planSchema,
                abortSignal,
              },
            }),
          GEMINI_TIMEOUT_MS,
          'Gemini agent planning request timed out.'
        );

        const primaryExtracted = extractResponseTextAndDiagnostics(primaryResponse);
        const primaryOutcome = parseGeminiAgentPlan(primaryExtracted.rawText, requestedAgentId);
        if (primaryOutcome.ok) {
          outcome = primaryOutcome;
        } else {
          primaryFailureReason = primaryOutcome.code;
        }
      } catch (primaryErr) {
        const msg =
          primaryErr instanceof Error
            ? sanitizeDiagnosticText(primaryErr.message, activeSecretRedactions)
            : 'Unknown error';
        const lowerMsg = msg.toLowerCase();
        if (
          lowerMsg.includes('timed out') ||
          lowerMsg.includes('503') ||
          lowerMsg.includes('unavailable') ||
          lowerMsg.includes('high demand') ||
          lowerMsg.includes('aborted')
        ) {
          primaryFailureReason = msg;
        } else {
          throw primaryErr;
        }
      }

      // Fallback to gemini-3.1-flash-lite if primary timed out, hit 503 demand spike, or failed schema parsing
      if (!outcome || !outcome.ok) {
        console.warn(
          `[AgentPulse] Primary gemini-4-hydrogen attempt did not succeed (${primaryFailureReason || 'INVALID_OUTPUT'}). Retrying with gemini-3.1-flash-lite...`
        );
        usedModel = 'gemini-3.1-flash-lite';
        const fallbackResponse = await runWithAbortTimeout(
          (abortSignal) =>
            ai.models.generateContent({
              model: 'gemini-3.1-flash-lite',
              contents: userPrompt,
              config: {
                systemInstruction,
                responseMimeType: 'application/json',
                responseSchema: planSchema,
                abortSignal,
              },
            }),
          GEMINI_FALLBACK_TIMEOUT_MS,
          'Gemini agent planning request timed out.'
        );

        const fallbackExtracted = extractResponseTextAndDiagnostics(fallbackResponse);
        const fallbackOutcome = parseGeminiAgentPlan(fallbackExtracted.rawText, requestedAgentId);

        if (fallbackOutcome.ok) {
          outcome = fallbackOutcome;
        } else {
          const reasonSuffix = fallbackExtracted.blockReason
            ? ` (blockReason: ${fallbackExtracted.blockReason})`
            : ` (finishReason: ${fallbackExtracted.finishReason})`;
          res.status(502).json({
            error: fallbackOutcome.error,
            code: fallbackOutcome.code,
            detail: sanitizeDiagnosticText(
              `${fallbackOutcome.detail}${reasonSuffix}`,
              activeSecretRedactions
            ),
          });
          return;
        }
      }

      const sanitizedSteps = outcome.plan.steps.map((step) => ({
        ...step,
        payload: {
          ...step.payload,
          parameters: sanitizeParameters(step.payload.parameters),
        },
      }));

      const planResponse: AgentPlanResponse = {
        mode: 'gemini',
        model: usedModel,
        agentId: outcome.plan.agentId,
        missionSummary: outcome.plan.missionSummary,
        steps: sanitizedSteps,
      };

      res.json(planResponse);
    } catch (err) {
      const rawMessage =
        err instanceof Error ? err.message : 'Failed to generate agent plan with Gemini.';
      let message = sanitizeDiagnosticText(rawMessage, activeSecretRedactions);
      try {
        const parsedErr = JSON.parse(rawMessage) as {
          error?: { message?: string };
        };
        if (parsedErr?.error?.message) {
          message = sanitizeDiagnosticText(parsedErr.error.message, activeSecretRedactions);
        }
      } catch {
        // Not a JSON error payload; keep sanitized text
      }

      const lower = message.toLowerCase();
      let statusCode = 502;
      let code = 'GEMINI_API_ERROR';
      let detail = `Upstream Gemini call failed: ${message}`;

      if (lower.includes('timed out')) {
        statusCode = 504;
        code = 'GEMINI_TIMEOUT';
        detail = 'Gemini planning request timed out. Please retry in a moment.';
      } else if (
        lower.includes('503') ||
        lower.includes('unavailable') ||
        lower.includes('high demand')
      ) {
        statusCode = 503;
        code = 'GEMINI_UNAVAILABLE';
        detail = 'Gemini is temporarily experiencing high demand. Please retry in a few seconds.';
      } else if (
        lower.includes('api_key_invalid') ||
        lower.includes('permission_denied') ||
        lower.includes('403')
      ) {
        statusCode = 403;
        code = 'GEMINI_AUTH_ERROR';
        detail = byokKey
          ? 'Gemini API authentication failed for the provided Custom Gemini API Key (BYOK).'
          : 'Gemini API authentication failed. Verify GEMINI_API_KEY in Settings > Secrets.';
      } else if (lower.includes('resource_exhausted') || lower.includes('429')) {
        statusCode = 429;
        code = 'GEMINI_QUOTA_ERROR';
        detail = 'Gemini API quota or rate limit exceeded. Wait briefly and retry.';
      } else if (lower.includes('not_found') || lower.includes('404')) {
        statusCode = 404;
        code = 'GEMINI_MODEL_NOT_FOUND';
        detail = 'Requested Gemini model was not found or is currently unavailable.';
      }

      console.error('[AgentPulse] Gemini planning error:', message);
      res.status(statusCode).json({
        error: message,
        code,
        detail,
      });
    }
  });

  // Guarantee unmatched /api/* routes return JSON instead of falling through to SPA HTML (HTTP 200)
  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.path}`,
      code: 'API_NOT_FOUND',
    });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  // Global JSON error handler: catches malformed JSON SyntaxError (400), oversized body (413), and unexpected errors (500) without leaking stack traces
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const errObj = err as { type?: string; status?: number; statusCode?: number };
      if (errObj?.type === 'entity.parse.failed' || (err instanceof SyntaxError && errObj?.status === 400)) {
        res.status(400).json({
          error: 'Malformed JSON request body.',
          code: 'INVALID_JSON',
        });
        return;
      }
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        res.status(413).json({
          error: 'Request payload exceeds the 1MB limit.',
          code: 'PAYLOAD_TOO_LARGE',
        });
        return;
      }

      const safeSummary =
        err instanceof Error ? sanitizeDiagnosticText(err.message) : 'Unexpected server error.';
      console.error(`[AgentPulse] Unhandled error on ${req.method} ${req.path}:`, safeSummary);

      if (res.headersSent) {
        return;
      }

      res.status(500).json({
        error: 'Internal server error.',
        code: 'INTERNAL_ERROR',
      });
    }
  );

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AgentPulse server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error(
    'Failed to start AgentPulse server:',
    err instanceof Error ? sanitizeDiagnosticText(err.message) : 'Startup error'
  );
  process.exit(1);
});
