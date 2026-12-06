/**
 * AgentPulse Drop-In Guardrail SDK (Zero-Dependency TypeScript / JavaScript)
 *
 * Wrap any async function or AI SDK tool in 3 lines of code to enforce
 * pre-execution budget caps, velocity limits, loop protection, prompt-injection
 * shielding, PII/secret redaction, and human-in-the-loop approvals.
 */

export type GuardrailRiskFlag = 'low' | 'medium' | 'high' | 'critical';
export type GuardrailDecision = 'ALLOW' | 'NEEDS_APPROVAL' | 'BLOCK';

export interface GuardrailActionInput {
  agentId?: string;
  actionName: string;
  targetTool: string;
  estimatedAmount?: number;
  riskFlag?: GuardrailRiskFlag;
  description?: string;
  parameters?: Record<string, unknown>;
}

export interface GuardrailEvaluation {
  evaluationId: string;
  timestamp: string;
  decision: GuardrailDecision;
  ruleCode: string;
  reason: string;
  matchedPatterns: string[];
  matchedInjectionPatterns?: string[];
  piiSanitized?: boolean;
  piiRedactedCount?: number;
  piiCategories?: string[];
  sanitizedPayload?: GuardrailActionInput;
  approvalId?: string;
  latencyMs: number;
  quotaImpact: {
    budgetBefore: number;
    budgetAfter: number;
    budgetDeducted: number;
    reservedBudgetBefore: number;
    reservedBudgetAfter: number;
    budgetReserved: number;
    availableBudgetBefore: number;
    availableBudgetAfter: number;
    callsInWindowBefore: number;
    callsInWindowAfter: number;
    maxCallsPerWindow: number;
    identicalRepeatsInBurst: number;
  };
}

export interface GuardrailEvaluateResponse {
  evaluation: GuardrailEvaluation;
  state?: Record<string, unknown>;
}

export interface AgentPulseClientConfig {
  /** Base URL of your AgentPulse server (defaults to AGENTPULSE_URL or http://localhost:3000). */
  baseUrl?: string;
  /** Bearer API key generated in the dashboard (or ap_live_demo_001 for quick testing). */
  apiKey?: string;
  /** Default agentId attached to wrapped tool evaluations. */
  defaultAgentId?: string;
  /** Request timeout in milliseconds (default: 5000). */
  timeoutMs?: number;
  /** Optional custom fetch implementation. */
  fetchImpl?: typeof fetch;
}

export interface GuardToolOptions<TArgs extends unknown[] = unknown[]> {
  actionName: string;
  targetTool: string;
  agentId?: string;
  estimatedAmount?: number | ((...args: TArgs) => number);
  riskFlag?: GuardrailRiskFlag | ((...args: TArgs) => GuardrailRiskFlag);
  description?: string | ((...args: TArgs) => string);
  mapParameters?: (...args: TArgs) => Record<string, unknown>;
  onApprovalRequired?: (evaluation: GuardrailEvaluation) => Promise<void> | void;
  onBlocked?: (evaluation: GuardrailEvaluation) => Promise<void> | void;
}

export class AgentPulseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentPulseError';
  }
}

export class AgentPulseApiError extends AgentPulseError {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AgentPulseApiError';
    this.status = status;
    this.code = code;
  }
}

export class GuardrailBlockedError extends AgentPulseError {
  readonly evaluation: GuardrailEvaluation;
  readonly ruleCode: string;
  readonly reason: string;

  constructor(evaluation: GuardrailEvaluation) {
    super(`Action blocked [${evaluation.ruleCode}]: ${evaluation.reason}`);
    this.name = 'GuardrailBlockedError';
    this.evaluation = evaluation;
    this.ruleCode = evaluation.ruleCode;
    this.reason = evaluation.reason;
  }
}

export class GuardrailApprovalRequiredError extends AgentPulseError {
  readonly evaluation: GuardrailEvaluation;
  readonly approvalId: string;
  readonly ruleCode: string;
  readonly reason: string;

  constructor(evaluation: GuardrailEvaluation) {
    super(
      `Approval required (${evaluation.approvalId ?? 'pending'}) [${evaluation.ruleCode}]: ${evaluation.reason}`
    );
    this.name = 'GuardrailApprovalRequiredError';
    this.evaluation = evaluation;
    this.approvalId = evaluation.approvalId ?? '';
    this.ruleCode = evaluation.ruleCode;
    this.reason = evaluation.reason;
  }
}

export interface AgentPulseClient {
  readonly baseUrl: string;
  readonly defaultAgentId: string;
  evaluate: (action: GuardrailActionInput) => Promise<GuardrailEvaluateResponse>;
  guardTool: <TArgs extends unknown[], TResult>(
    options: GuardToolOptions<TArgs>,
    executor: (...args: TArgs) => Promise<TResult> | TResult
  ) => (...args: TArgs) => Promise<TResult>;
}

function readEnv(name: string): string | undefined {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  const val = g.process?.env?.[name];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function sanitizeArgsForParameters(args: unknown[]): Record<string, unknown> | undefined {
  if (args.length === 0) return undefined;
  if (
    args.length === 1 &&
    typeof args[0] === 'object' &&
    args[0] !== null &&
    !Array.isArray(args[0])
  ) {
    try {
      return JSON.parse(JSON.stringify(args[0])) as Record<string, unknown>;
    } catch {
      return { arg0: '[Unserializable Object]' };
    }
  }
  try {
    return { args: JSON.parse(JSON.stringify(args)) as unknown[] };
  } catch {
    return { argCount: args.length };
  }
}

/**
 * Create a lightweight, zero-dependency AgentPulse guardrail client.
 */
export function createAgentPulseClient(config: AgentPulseClientConfig = {}): AgentPulseClient {
  const rawBaseUrl = config.baseUrl ?? readEnv('AGENTPULSE_URL') ?? 'http://localhost:3000';
  const baseUrl = rawBaseUrl.replace(/\/+$/, '');
  const apiKey = config.apiKey ?? readEnv('AGENTPULSE_API_KEY') ?? '';
  const defaultAgentId = config.defaultAgentId?.trim() || 'agent_default';
  const timeoutMs = config.timeoutMs ?? 5000;
  const fetchFn = config.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== 'function') {
    throw new AgentPulseError(
      'No fetch implementation found. Provide fetchImpl or run in Node 18+ / modern browser.'
    );
  }

  const evaluate = async (action: GuardrailActionInput): Promise<GuardrailEvaluateResponse> => {
    if (!apiKey) {
      throw new AgentPulseError(
        'Missing AgentPulse API key. Pass { apiKey } to createAgentPulseClient() or set AGENTPULSE_API_KEY.'
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(`${baseUrl}/api/v1/guardrails/evaluate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          agentId: action.agentId ?? defaultAgentId,
          actionName: action.actionName,
          targetTool: action.targetTool,
          estimatedAmount: action.estimatedAmount ?? 0,
          riskFlag: action.riskFlag ?? 'low',
          ...(action.description ? { description: action.description } : {}),
          ...(action.parameters ? { parameters: action.parameters } : {}),
        }),
        signal: controller.signal,
      });

      const body = (await response.json().catch(() => ({}))) as Partial<GuardrailEvaluateResponse> & {
        error?: string;
        code?: string;
      };

      if (!response.ok) {
        throw new AgentPulseApiError(
          response.status,
          body.code ?? `HTTP_${response.status}`,
          body.error ?? `AgentPulse request failed with HTTP ${response.status}`
        );
      }

      if (!body.evaluation) {
        throw new AgentPulseError('Invalid response from AgentPulse: missing evaluation object.');
      }

      return body as GuardrailEvaluateResponse;
    } catch (err) {
      if (err instanceof AgentPulseError) {
        throw err;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AgentPulseError(`AgentPulse guardrail check timed out after ${timeoutMs}ms.`);
      }
      throw new AgentPulseError(
        err instanceof Error ? err.message : 'Failed to reach AgentPulse guardrail engine.'
      );
    } finally {
      clearTimeout(timer);
    }
  };

  const client: AgentPulseClient = {
    baseUrl,
    defaultAgentId,
    evaluate,
    guardTool: (options, executor) => guardTool(client, options, executor),
  };

  return client;
}

/**
 * Wrap any async function or AI SDK tool executor with automatic pre-execution
 * AgentPulse guardrail verification.
 */
export function guardTool<TArgs extends unknown[], TResult>(
  client: AgentPulseClient,
  options: GuardToolOptions<TArgs>,
  executor: (...args: TArgs) => Promise<TResult> | TResult
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs): Promise<TResult> => {
    const estimatedAmount =
      typeof options.estimatedAmount === 'function'
        ? options.estimatedAmount(...args)
        : (options.estimatedAmount ?? 0);

    const riskFlag =
      typeof options.riskFlag === 'function'
        ? options.riskFlag(...args)
        : (options.riskFlag ?? 'low');

    const description =
      typeof options.description === 'function' ? options.description(...args) : options.description;

    const parameters = options.mapParameters
      ? options.mapParameters(...args)
      : sanitizeArgsForParameters(args);

    const { evaluation } = await client.evaluate({
      agentId: options.agentId ?? client.defaultAgentId,
      actionName: options.actionName,
      targetTool: options.targetTool,
      estimatedAmount,
      riskFlag,
      ...(description ? { description } : {}),
      ...(parameters ? { parameters } : {}),
    });

    if (evaluation.decision === 'BLOCK') {
      if (options.onBlocked) {
        await options.onBlocked(evaluation);
      }
      throw new GuardrailBlockedError(evaluation);
    }

    if (evaluation.decision === 'NEEDS_APPROVAL') {
      if (options.onApprovalRequired) {
        await options.onApprovalRequired(evaluation);
      }
      throw new GuardrailApprovalRequiredError(evaluation);
    }

    return await executor(...args);
  };
}
