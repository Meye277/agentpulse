/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  computeAvailableBudget,
  computeReservedBudget,
  type ActionPayload,
  type EvaluationResult,
  type GuardrailPolicy,
  type GuardrailRuntimeState,
} from './shared/guardrailEngine';
import type {
  AgentMissionPreset,
  AgentPlanError,
  AgentPlanResponse,
  AgentRunSession,
  AgentStepState,
} from './shared/agentRunnerTypes';
import { TopNav, type ConsoleTab } from './components/TopNav';
import { CompactQuotaBar, QuotaStrip } from './components/QuotaStrip';
import { PolicyConfigPanel, type PolicyFocusRequest } from './components/PolicyConfigPanel';
import { TestRunnerPanel } from './components/TestRunnerPanel';
import { ApprovalQueueView } from './components/ApprovalQueueView';
import { AuditLogView } from './components/AuditLogView';
import { SdkContractView } from './components/SdkContractView';
import { LiveAgentRunnerView } from './components/LiveAgentRunnerView';
import { ValueFlowBanner } from './components/ValueFlowBanner';
import { OneClickDemoBar, type DemoRunHighlight } from './components/OneClickDemoBar';

export interface ApiRuntimeState extends GuardrailRuntimeState {
  reservedBudget: number;
  deductedBudget?: number;
  availableBudget?: number;
  apiKeyMasked: string;
  apiKeySource: 'env' | 'custom' | 'generated';
  demoKeyEnabled?: boolean;
  webhookConfigured: boolean;
  webhookSource?: 'env' | 'custom' | 'cleared' | 'none';
  approvalWebhookUrl: string;
  callsInWindow: number;
  stateRevision?: number;
  serverBootId?: string;
  serverTime?: string;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('console');
  const [runtimeState, setRuntimeState] = useState<ApiRuntimeState | null>(null);
  // Only holds a key explicitly created/rotated in the current browser session; never fetched from /state
  const [sessionApiKey, setSessionApiKey] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [geminiStatus, setGeminiStatus] = useState<{
    geminiConfigured: boolean;
    model: string;
  } | null>(null);
  const [agentRun, setAgentRun] = useState<AgentRunSession | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [planError, setPlanError] = useState<AgentPlanError | null>(null);
  const [activeDemo, setActiveDemo] = useState<DemoRunHighlight | null>(null);
  const [policyFocusRequest, setPolicyFocusRequest] = useState<PolicyFocusRequest | null>(null);

  const agentRunRef = useRef<AgentRunSession | null>(null);
  agentRunRef.current = agentRun;
  const activeRunIdRef = useRef<string | null>(null);
  const bootIdRef = useRef<string | null>(null);
  const latestRevisionRef = useRef<number>(0);
  const mutationEpochRef = useRef<number>(0);
  const busyLockRef = useRef<boolean>(false);
  const resolvingApprovalIdsRef = useRef<Set<string>>(new Set());
  const webhookFollowupTimersRef = useRef<number[]>([]);

  const applyRuntimeState = useCallback((nextState: ApiRuntimeState) => {
    const incomingBootId = nextState.serverBootId ?? null;
    const incomingRev = typeof nextState.stateRevision === 'number' ? nextState.stateRevision : null;

    if (incomingBootId && incomingBootId !== bootIdRef.current) {
      bootIdRef.current = incomingBootId;
      latestRevisionRef.current = incomingRev ?? 0;
      setRuntimeState(nextState);
      return;
    }

    if (incomingRev !== null) {
      if (incomingRev < latestRevisionRef.current) {
        return;
      }
      latestRevisionRef.current = incomingRev;
    }

    setRuntimeState(nextState);
  }, []);

  const fetchState = useCallback(
    async (silent = false) => {
      const epochAtStart = mutationEpochRef.current;
      try {
        const res = await fetch('/api/v1/guardrails/state');
        if (!res.ok) {
          throw new Error(`Failed to load guardrail state (HTTP ${res.status})`);
        }
        const data = (await res.json()) as ApiRuntimeState;
        if (silent && mutationEpochRef.current !== epochAtStart) {
          return;
        }
        applyRuntimeState(data);
        if (!silent) setErrorBanner(null);
      } catch (err) {
        if (!silent) {
          setErrorBanner(err instanceof Error ? err.message : 'Unable to reach guardrail engine.');
        }
      } finally {
        setIsLoading(false);
      }
    },
    [applyRuntimeState]
  );

  const scheduleWebhookStatusRefresh = useCallback(
    (stateSnapshot: ApiRuntimeState | null, decision: EvaluationResult['decision']) => {
      if (
        (decision !== 'NEEDS_APPROVAL' && decision !== 'BLOCK') ||
        !stateSnapshot?.webhookConfigured
      ) {
        return;
      }
      for (const id of webhookFollowupTimersRef.current) {
        window.clearTimeout(id);
      }
      webhookFollowupTimersRef.current = [
        window.setTimeout(() => void fetchState(true), 1200),
        window.setTimeout(() => void fetchState(true), 3500),
      ];
    },
    [fetchState]
  );

  useEffect(() => {
    return () => {
      for (const id of webhookFollowupTimersRef.current) {
        window.clearTimeout(id);
      }
    };
  }, []);

  useEffect(() => {
    void fetchState();
    void (async () => {
      try {
        const res = await fetch('/api/v1/agent/status');
        if (res.ok) {
          const data = (await res.json()) as { geminiConfigured: boolean; model: string };
          setGeminiStatus(data);
        }
      } catch {
        // Ignore non-critical status check failure
      }
    })();
  }, [fetchState]);

  // Periodically refresh active window count when calls exist in the rolling window
  useEffect(() => {
    if (!runtimeState || runtimeState.callsInWindow === 0) return;
    const timer = setInterval(() => {
      void fetchState(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [runtimeState?.callsInWindow, fetchState]);

  const executeAgentStepsFromIndex = useCallback(
    async (runId: string, initialSteps: AgentStepState[], startIndex: number) => {
      let workingSteps = initialSteps.map((s) => ({ ...s }));

      for (let i = startIndex; i < workingSteps.length; i++) {
        if (activeRunIdRef.current !== runId) return;

        workingSteps = workingSteps.map((s, idx) =>
          idx === i ? { ...s, status: 'evaluating' } : s
        );
        setAgentRun((prev) =>
          prev && prev.runId === runId
            ? { ...prev, status: 'running', currentStepIndex: i, steps: workingSteps }
            : prev
        );

        await new Promise((resolve) => setTimeout(resolve, 260));
        if (activeRunIdRef.current !== runId) return;

        try {
          const res = await fetch('/api/v1/console/evaluate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...workingSteps[i].payload,
              description: workingSteps[i].payload.description ?? workingSteps[i].rationale,
            }),
          });
          if (!res.ok) {
            const errBody = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(errBody.error || `Guardrail evaluation failed (HTTP ${res.status})`);
          }

          const data = (await res.json()) as {
            evaluation: EvaluationResult;
            state: ApiRuntimeState;
          };
          if (activeRunIdRef.current !== runId) return;

          mutationEpochRef.current += 1;
          applyRuntimeState(data.state);
          scheduleWebhookStatusRefresh(data.state, data.evaluation.decision);
          const ev = data.evaluation;

          if (ev.decision === 'ALLOW') {
            workingSteps = workingSteps.map((s, idx) =>
              idx === i
                ? {
                    ...s,
                    status: 'ALLOW',
                    evaluation: ev,
                    executionNote: 'Permitted by Guardrail Engine; cost deducted and logged.',
                  }
                : s
            );
            setAgentRun((prev) =>
              prev && prev.runId === runId ? { ...prev, steps: workingSteps } : prev
            );
            continue;
          }

          if (ev.decision === 'NEEDS_APPROVAL') {
            workingSteps = workingSteps.map((s, idx) =>
              idx === i
                ? {
                    ...s,
                    status: 'NEEDS_APPROVAL',
                    evaluation: ev,
                    executionNote: 'Queued in Approval Queue; awaiting operator sign-off.',
                  }
                : s
            );
            setAgentRun((prev) =>
              prev && prev.runId === runId
                ? {
                    ...prev,
                    status: 'paused_approval',
                    currentStepIndex: i,
                    pausedApprovalId: ev.approvalId,
                    haltReason: ev.reason,
                    haltRuleCode: ev.ruleCode,
                    steps: workingSteps,
                  }
                : prev
            );
            return;
          }

          // BLOCK
          workingSteps = workingSteps.map((s, idx) => {
            if (idx === i) {
              return {
                ...s,
                status: 'BLOCK',
                evaluation: ev,
                executionNote: 'Stopped immediately by Guardrail Engine.',
              };
            }
            if (idx > i) {
              return { ...s, status: 'skipped' };
            }
            return s;
          });

          setAgentRun((prev) =>
            prev && prev.runId === runId
              ? {
                  ...prev,
                  status: 'stopped_blocked',
                  currentStepIndex: i,
                  haltReason: ev.reason,
                  haltRuleCode: ev.ruleCode,
                  steps: workingSteps,
                  finishedAt: new Date().toISOString(),
                }
              : prev
          );
          return;
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Unexpected error evaluating agent step.';
          setAgentRun((prev) =>
            prev && prev.runId === runId
              ? {
                  ...prev,
                  status: 'error',
                  errorMessage: message,
                  haltReason: message,
                  finishedAt: new Date().toISOString(),
                }
              : prev
          );
          return;
        }
      }

      if (activeRunIdRef.current !== runId) return;
      setAgentRun((prev) =>
        prev && prev.runId === runId
          ? {
              ...prev,
              status: 'completed',
              steps: workingSteps,
              finishedAt: new Date().toISOString(),
            }
          : prev
      );
    },
    [applyRuntimeState, scheduleWebhookStatusRefresh]
  );

  const handleStartLiveMission = async (
    goal: string,
    agentId: string,
    byokGeminiKey?: string
  ) => {
    setIsPlanning(true);
    setPlanError(null);
    activeRunIdRef.current = null;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (byokGeminiKey && byokGeminiKey.trim()) {
        headers['x-gemini-api-key'] = byokGeminiKey.trim();
      }
      const res = await fetch('/api/v1/agent/plan', {
        method: 'POST',
        headers,
        body: JSON.stringify({ goal, agentId }),
      });

      const contentType = res.headers.get('content-type') || 'unknown';
      const rawText = await res.text();

      if (!rawText.trim()) {
        setPlanError({
          code: 'EMPTY_HTTP_RESPONSE',
          message: `Agent planner returned an empty response (HTTP ${res.status}).`,
          detail: `Received HTTP ${res.status} (${contentType}) with 0 bytes from /api/v1/agent/plan.`,
        });
        return;
      }

      let body: Partial<AgentPlanResponse> & {
        error?: string;
        code?: string;
        detail?: string;
      };

      try {
        body = JSON.parse(rawText) as Partial<AgentPlanResponse> & {
          error?: string;
          code?: string;
          detail?: string;
        };
      } catch (parseErr) {
        const parseMsg = parseErr instanceof Error ? parseErr.message : 'Invalid JSON';
        const looksLikeHtml = /^\s*</.test(rawText);
        setPlanError({
          code: 'INVALID_RESPONSE_FORMAT',
          message: looksLikeHtml
            ? `Planner endpoint returned HTML instead of JSON (HTTP ${res.status}).`
            : `Planner endpoint returned malformed JSON (HTTP ${res.status}).`,
          detail: `JSON.parse failed (${parseMsg}; content-type: ${contentType}).`,
        });
        return;
      }

      if (!res.ok || !Array.isArray(body.steps) || body.steps.length === 0) {
        const unexpectedEmptySteps = res.ok && !body.error;
        setPlanError({
          code: body.code || (unexpectedEmptySteps ? 'INVALID_PLAN_SCHEMA' : 'API_ERROR'),
          message:
            body.error ||
            (unexpectedEmptySteps
              ? `Planner returned HTTP ${res.status} without executable action steps.`
              : `Gemini planning failed (HTTP ${res.status})`),
          detail:
            body.detail ||
            (unexpectedEmptySteps
              ? 'Response JSON lacked a non-empty "steps" array from /api/v1/agent/plan.'
              : undefined),
        });
        return;
      }

      const runId = `run_${Date.now().toString(36)}`;
      activeRunIdRef.current = runId;

      const initialSteps: AgentStepState[] = body.steps.map((step) => ({
        ...step,
        status: 'queued',
      }));

      const session: AgentRunSession = {
        runId,
        goal: goal.trim(),
        mode: 'gemini',
        model: body.model || 'gemini-4-hydrogen',
        agentId: body.agentId || agentId || 'agent_gemini_runner',
        missionSummary: body.missionSummary || 'Executing planned agent steps.',
        status: 'running',
        steps: initialSteps,
        currentStepIndex: 0,
        startedAt: new Date().toISOString(),
      };

      setAgentRun(session);
      setIsPlanning(false);
      await executeAgentStepsFromIndex(runId, initialSteps, 0);
    } catch (err) {
      setPlanError({
        message: err instanceof Error ? err.message : 'Unable to reach Gemini planning endpoint.',
        code: 'NETWORK_ERROR',
        detail: 'Network request to /api/v1/agent/plan failed before receiving a complete response.',
      });
    } finally {
      setIsPlanning(false);
    }
  };

  const handleStartDemoMission = async (
    preset: AgentMissionPreset,
    customGoal: string,
    agentIdInput: string
  ) => {
    setPlanError(null);
    const runId = `run_${Date.now().toString(36)}`;
    activeRunIdRef.current = runId;
    const resolvedAgentId = agentIdInput.trim() || preset.agentId;

    const initialSteps: AgentStepState[] = preset.demoSteps.map((step) => ({
      ...step,
      payload: {
        ...step.payload,
        agentId: resolvedAgentId,
      },
      status: 'queued',
    }));

    const session: AgentRunSession = {
      runId,
      goal: customGoal.trim() || preset.goal,
      mode: 'demo',
      model: 'offline-demo',
      agentId: resolvedAgentId,
      missionSummary: `${preset.summary} (Offline demo step sequence)`,
      status: 'running',
      steps: initialSteps,
      currentStepIndex: 0,
      startedAt: new Date().toISOString(),
    };

    setAgentRun(session);
    await executeAgentStepsFromIndex(runId, initialSteps, 0);
  };

  const handleClearAgentRun = () => {
    activeRunIdRef.current = null;
    setAgentRun(null);
    setPlanError(null);
  };

  const handleSavePolicy = async (nextPolicy: GuardrailPolicy): Promise<string | null> => {
    if (busyLockRef.current) return null;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/guardrails/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextPolicy),
      });
      const data = (await res.json().catch(() => ({}))) as ApiRuntimeState & { error?: string };
      if (!res.ok) {
        const msg = data.error || `Policy update failed (HTTP ${res.status})`;
        setErrorBanner(msg);
        return msg;
      }
      applyRuntimeState(data);
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update policy.';
      setErrorBanner(msg);
      return msg;
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleUpdateApiKey = async (nextKey: string): Promise<string | null> => {
    if (busyLockRef.current) return null;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/guardrails/security/api-key', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: nextKey }),
      });
      const data = (await res.json().catch(() => ({}))) as ApiRuntimeState & { error?: string };
      if (!res.ok) {
        return data.error || `API key update failed (HTTP ${res.status})`;
      }
      applyRuntimeState(data);
      setSessionApiKey(nextKey);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Failed to update API key.';
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleRotateApiKey = async () => {
    if (busyLockRef.current) return;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/guardrails/security/api-key/rotate', {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as ApiRuntimeState & {
        rotatedApiKey?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `API key rotation failed (HTTP ${res.status})`);
      }
      if (data.rotatedApiKey) {
        setSessionApiKey(data.rotatedApiKey);
      }
      const { rotatedApiKey: _omit, ...cleanState } = data;
      applyRuntimeState(cleanState);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to rotate API key.');
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleUpdateWebhookUrl = async (nextUrl: string): Promise<string | null> => {
    if (busyLockRef.current) return null;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/guardrails/security/webhook', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalWebhookUrl: nextUrl }),
      });
      const data = (await res.json().catch(() => ({}))) as ApiRuntimeState & { error?: string };
      if (!res.ok) {
        return data.error || `Webhook update failed (HTTP ${res.status})`;
      }
      applyRuntimeState(data);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Failed to update Approval Webhook URL.';
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleTestWebhook = async (): Promise<{
    ok: boolean;
    statusCode?: number;
    message: string;
    timestamp?: string;
  }> => {
    mutationEpochRef.current += 1;
    try {
      const res = await fetch('/api/v1/guardrails/security/webhook/test', {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        statusCode?: number;
        message?: string;
        error?: string;
        timestamp?: string;
        state?: ApiRuntimeState;
      };
      if (data.state) {
        applyRuntimeState(data.state);
      }
      return {
        ok: Boolean(res.ok && data.ok),
        statusCode: data.statusCode,
        message:
          data.message ||
          data.error ||
          (res.ok
            ? 'Sample NEEDS_APPROVAL alert delivered.'
            : `Webhook test failed (HTTP ${res.status}).`),
        timestamp: data.timestamp,
      };
    } catch {
      return {
        ok: false,
        message: 'Network error while requesting test webhook delivery.',
      };
    }
  };

  const handleEvaluate = async (payload: ActionPayload, repeatCount = 1) => {
    if (busyLockRef.current) return;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      for (let i = 0; i < repeatCount; i++) {
        const res = await fetch('/api/v1/console/evaluate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error || `Evaluation failed (HTTP ${res.status})`);
        }
        const data = (await res.json()) as {
          evaluation: EvaluationResult;
          state: ApiRuntimeState;
        };
        applyRuntimeState(data.state);
        scheduleWebhookStatusRefresh(data.state, data.evaluation.decision);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Action evaluation failed.');
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleRunDemoScenario = async (
    scenarioId: string,
    scenarioTitle: string,
    payload: ActionPayload
  ) => {
    if (busyLockRef.current) return;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    setIsBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch('/api/v1/console/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Demo evaluation failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as {
        evaluation: EvaluationResult;
        state: ApiRuntimeState;
      };
      applyRuntimeState(data.state);
      scheduleWebhookStatusRefresh(data.state, data.evaluation.decision);
      setActiveDemo({
        scenarioId,
        scenarioTitle,
        evaluation: data.evaluation,
        auditEntry: data.state.auditLog[0] ?? null,
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Demo evaluation failed.');
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    resolution: 'APPROVED' | 'REJECTED',
    reviewerNote?: string
  ): Promise<string | null> => {
    if (resolvingApprovalIdsRef.current.has(approvalId)) {
      return null;
    }
    resolvingApprovalIdsRef.current.add(approvalId);
    mutationEpochRef.current += 1;
    setIsBusy(true);
    try {
      const res = await fetch(`/api/v1/guardrails/approvals/${encodeURIComponent(approvalId)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution, reviewerNote }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        state?: ApiRuntimeState;
      };
      if (data.state) {
        applyRuntimeState(data.state);
      }
      if (!res.ok) {
        return data.error || `Failed to resolve approval (HTTP ${res.status})`;
      }

      // Synchronize paused Gemini Agent Runner if this approval belongs to the active run
      const currentRun = agentRunRef.current;
      if (
        currentRun &&
        currentRun.status === 'paused_approval' &&
        currentRun.pausedApprovalId === approvalId
      ) {
        const pausedIdx = currentRun.currentStepIndex;
        if (resolution === 'APPROVED') {
          const updatedSteps: AgentStepState[] = currentRun.steps.map((s, idx) =>
            idx === pausedIdx
              ? {
                  ...s,
                  status: 'APPROVED',
                  executionNote: 'Approved by operator; budget deducted and step executed.',
                }
              : s
          );
          if (pausedIdx + 1 < updatedSteps.length) {
            setAgentRun({
              ...currentRun,
              status: 'running',
              pausedApprovalId: undefined,
              haltReason: undefined,
              haltRuleCode: undefined,
              steps: updatedSteps,
            });
            void executeAgentStepsFromIndex(currentRun.runId, updatedSteps, pausedIdx + 1);
          } else {
            setAgentRun({
              ...currentRun,
              status: 'completed',
              pausedApprovalId: undefined,
              haltReason: undefined,
              haltRuleCode: undefined,
              steps: updatedSteps,
              finishedAt: new Date().toISOString(),
            });
          }
        } else {
          const updatedSteps: AgentStepState[] = currentRun.steps.map((s, idx) => {
            if (idx === pausedIdx) {
              return {
                ...s,
                status: 'REJECTED',
                executionNote: 'Rejected by operator; remaining steps halted.',
              };
            }
            if (idx > pausedIdx) {
              return { ...s, status: 'skipped' };
            }
            return s;
          });
          setAgentRun({
            ...currentRun,
            status: 'stopped_rejected',
            pausedApprovalId: undefined,
            haltReason: 'Operator rejected the pending action; remaining autonomous steps halted.',
            steps: updatedSteps,
            finishedAt: new Date().toISOString(),
          });
        }
      }

      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Network error resolving approval.';
    } finally {
      resolvingApprovalIdsRef.current.delete(approvalId);
      setIsBusy(false);
    }
  };

  const handleResetRuntime = async (mode: 'clean' | 'seed') => {
    if (busyLockRef.current) return;
    busyLockRef.current = true;
    mutationEpochRef.current += 1;
    for (const id of webhookFollowupTimersRef.current) {
      window.clearTimeout(id);
    }
    webhookFollowupTimersRef.current = [];
    setIsBusy(true);
    setErrorBanner(null);
    activeRunIdRef.current = null;
    setAgentRun(null);
    setPlanError(null);
    setActiveDemo(null);
    try {
      const res = await fetch('/api/v1/guardrails/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = (await res.json().catch(() => ({}))) as ApiRuntimeState & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Reset failed (HTTP ${res.status})`);
      }
      applyRuntimeState(data);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to reset runtime state.');
    } finally {
      busyLockRef.current = false;
      setIsBusy(false);
    }
  };

  const handleConfigureWebhook = () => {
    setActiveTab('console');
    setPolicyFocusRequest({ area: 'webhook', nonce: Date.now() });
  };

  const handleManageApiKey = () => {
    setActiveTab('console');
    setPolicyFocusRequest({ area: 'apikey', nonce: Date.now() });
  };

  const derivedReservedBudget = runtimeState
    ? typeof runtimeState.reservedBudget === 'number'
      ? runtimeState.reservedBudget
      : computeReservedBudget(runtimeState.pendingApprovals)
    : 0;

  const derivedAvailableBudget = runtimeState
    ? typeof runtimeState.availableBudget === 'number'
      ? runtimeState.availableBudget
      : computeAvailableBudget(runtimeState.policy, derivedReservedBudget)
    : 0;

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      <TopNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pendingCount={runtimeState?.pendingApprovals.length ?? 0}
        auditCount={runtimeState?.auditLog.length ?? 0}
        onRestoreSample={() => void handleResetRuntime('seed')}
        onResetClean={() => void handleResetRuntime('clean')}
        isBusy={isBusy}
        isLoading={isLoading}
      />

      <main className="flex-1 px-4 py-5 sm:px-6 sm:py-6 max-w-[1440px] w-full mx-auto space-y-5 sm:space-y-6">
        {errorBanner && (
          <div className="px-4 py-3 bg-rose-950/40 border border-rose-500/30 rounded-xl text-xs text-rose-300 font-mono flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 break-words">{errorBanner}</span>
            <button
              type="button"
              onClick={() => void fetchState()}
              className="px-3 py-1.5 bg-rose-900/50 hover:bg-rose-900 rounded-lg text-rose-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {isLoading || !runtimeState ? (
          <div className="space-y-6">
            <div className="h-16 bg-[#111722]/80 border border-slate-800/80 rounded-xl animate-pulse" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-32 bg-[#111722]/80 border border-slate-800/80 rounded-xl animate-pulse"
                />
              ))}
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              <div className="xl:col-span-7 h-96 bg-[#111722]/80 border border-slate-800/80 rounded-xl animate-pulse" />
              <div className="xl:col-span-5 h-96 bg-[#111722]/80 border border-slate-800/80 rounded-xl animate-pulse" />
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'console' ? (
              <>
                <ValueFlowBanner
                  onNavigateTab={setActiveTab}
                  onRestoreSample={() => void handleResetRuntime('seed')}
                  onResetClean={() => void handleResetRuntime('clean')}
                  isBusy={isBusy}
                />

                <QuotaStrip
                  policy={runtimeState.policy}
                  reservedBudget={derivedReservedBudget}
                  callsInWindow={runtimeState.callsInWindow}
                  pendingCount={runtimeState.pendingApprovals.length}
                  governanceMetrics={runtimeState.governanceMetrics}
                  onOpenApprovals={() => setActiveTab('approvals')}
                />

                <OneClickDemoBar
                  policy={runtimeState.policy}
                  reservedBudget={derivedReservedBudget}
                  pendingApprovals={runtimeState.pendingApprovals}
                  auditLog={runtimeState.auditLog}
                  activeDemo={activeDemo}
                  onRunDemo={handleRunDemoScenario}
                  onDismissDemo={() => setActiveDemo(null)}
                  onResolveApproval={handleResolveApproval}
                  onNavigateTab={setActiveTab}
                  isBusy={isBusy}
                />

                <section aria-label="7-Gate Simulator and Policy Configuration">
                  <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                    <div className="xl:col-span-7">
                      <TestRunnerPanel
                        lastEvaluation={runtimeState.lastEvaluation}
                        onEvaluate={handleEvaluate}
                        onNavigateTab={setActiveTab}
                        isEvaluating={isBusy}
                      />
                    </div>
                    <div className="xl:col-span-5">
                      <PolicyConfigPanel
                        policy={runtimeState.policy}
                        reservedBudget={derivedReservedBudget}
                        sessionStartedAt={runtimeState.sessionStartedAt}
                        apiKeyMasked={runtimeState.apiKeyMasked}
                        apiKeySource={runtimeState.apiKeySource}
                        demoKeyEnabled={runtimeState.demoKeyEnabled}
                        sessionApiKey={sessionApiKey}
                        onDismissSessionKey={() => setSessionApiKey(null)}
                        approvalWebhookUrl={runtimeState.approvalWebhookUrl ?? ''}
                        webhookSource={runtimeState.webhookSource}
                        recentWebhookAlerts={runtimeState.recentWebhookAlerts}
                        focusRequest={policyFocusRequest}
                        onSavePolicy={handleSavePolicy}
                        onUpdateApiKey={handleUpdateApiKey}
                        onRotateApiKey={handleRotateApiKey}
                        onUpdateWebhookUrl={handleUpdateWebhookUrl}
                        onTestWebhook={handleTestWebhook}
                        isSaving={isBusy}
                      />
                    </div>
                  </div>
                </section>

                <section aria-label="Operator Queue and Execution Audit" className="space-y-5">
                  <ApprovalQueueView
                    approvals={runtimeState.pendingApprovals}
                    remainingBudget={runtimeState.policy.remainingBudget}
                    availableBudget={derivedAvailableBudget}
                    reservedBudget={derivedReservedBudget}
                    onResolve={handleResolveApproval}
                    compact
                    onViewAll={() => setActiveTab('approvals')}
                  />

                  <AuditLogView
                    entries={runtimeState.auditLog}
                    compact
                    onViewAll={() => setActiveTab('audit')}
                  />
                </section>
              </>
            ) : (
              <CompactQuotaBar
                policy={runtimeState.policy}
                reservedBudget={derivedReservedBudget}
                callsInWindow={runtimeState.callsInWindow}
                pendingCount={runtimeState.pendingApprovals.length}
                savedSpend={runtimeState.governanceMetrics?.savedSpend ?? 0}
                webhookConfigured={runtimeState.webhookConfigured}
                onOpenApprovals={() => setActiveTab('approvals')}
                onConfigureWebhook={handleConfigureWebhook}
              />
            )}

            {activeTab === 'agent-runner' && (
              <LiveAgentRunnerView
                policy={runtimeState.policy}
                reservedBudget={derivedReservedBudget}
                geminiStatus={geminiStatus}
                agentRun={agentRun}
                isPlanning={isPlanning}
                planError={planError}
                onStartLiveMission={handleStartLiveMission}
                onStartDemoMission={handleStartDemoMission}
                onResolveApproval={handleResolveApproval}
                onClearRun={handleClearAgentRun}
                onNavigateTab={setActiveTab}
              />
            )}

            {activeTab === 'approvals' && (
              <ApprovalQueueView
                approvals={runtimeState.pendingApprovals}
                remainingBudget={runtimeState.policy.remainingBudget}
                availableBudget={derivedAvailableBudget}
                reservedBudget={derivedReservedBudget}
                onResolve={handleResolveApproval}
                onNavigateTab={setActiveTab}
              />
            )}

            {activeTab === 'audit' && <AuditLogView entries={runtimeState.auditLog} />}

            {activeTab === 'contract' && (
              <SdkContractView
                apiKeyMasked={runtimeState.apiKeyMasked}
                sessionApiKey={sessionApiKey}
                demoKeyEnabled={runtimeState.demoKeyEnabled}
                onLiveEvaluated={(nextState) =>
                  applyRuntimeState(nextState as ApiRuntimeState)
                }
                onNavigateTab={setActiveTab}
                onManageApiKey={handleManageApiKey}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
