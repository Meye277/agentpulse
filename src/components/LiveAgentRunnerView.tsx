import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  X,
} from 'lucide-react';
import {
  AGENT_MISSION_PRESETS,
  type AgentMissionPreset,
  type AgentPlanError,
  type AgentRunSession,
  type AgentStepState,
  type StepExecutionStatus,
} from '../shared/agentRunnerTypes';
import {
  computeAvailableBudget,
  type GuardrailPolicy,
} from '../shared/guardrailEngine';
import { describeDecisionVerdict } from '../shared/decisionTraceHelpers';
import { RiskLevelText, StatusIndicator } from './StatusIndicator';

interface LiveAgentRunnerViewProps {
  policy: GuardrailPolicy;
  reservedBudget: number;
  geminiStatus: { geminiConfigured: boolean; model: string } | null;
  agentRun: AgentRunSession | null;
  isPlanning: boolean;
  planError: AgentPlanError | null;
  onStartLiveMission: (goal: string, agentId: string, byokGeminiKey?: string) => Promise<void>;
  onStartDemoMission: (preset: AgentMissionPreset, customGoal: string, agentId: string) => Promise<void>;
  onResolveApproval: (
    approvalId: string,
    resolution: 'APPROVED' | 'REJECTED',
    reviewerNote?: string
  ) => Promise<string | null>;
  onClearRun: () => void;
  onNavigateTab: (tab: 'approvals' | 'audit' | 'console') => void;
}

const BYOK_STORAGE_KEY = 'agentpulse_byok_gemini_key';

function readSessionByokKey(): string {
  try {
    return window.sessionStorage.getItem(BYOK_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeSessionByokKey(value: string): void {
  try {
    if (value.trim()) {
      window.sessionStorage.setItem(BYOK_STORAGE_KEY, value.trim());
    } else {
      window.sessionStorage.removeItem(BYOK_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restrictions
  }
}

function StepStatusBadge({ status }: { status: StepExecutionStatus }) {
  if (
    status === 'ALLOW' ||
    status === 'NEEDS_APPROVAL' ||
    status === 'BLOCK' ||
    status === 'APPROVED' ||
    status === 'REJECTED'
  ) {
    return <StatusIndicator status={status} />;
  }

  if (status === 'evaluating') {
    return (
      <span className="inline-flex items-center gap-1.5 font-mono font-medium rounded border border-blue-500/40 bg-blue-500/10 text-blue-300 px-2 py-0.5 text-[11px] whitespace-nowrap shrink-0">
        <Loader2 className="w-3 h-3 animate-spin text-blue-400 shrink-0" />
        <span>EVALUATING</span>
      </span>
    );
  }

  if (status === 'skipped') {
    return (
      <span className="inline-flex items-center gap-1.5 font-mono font-medium rounded border border-slate-700/80 bg-slate-900 text-slate-500 px-2 py-0.5 text-[11px] whitespace-nowrap shrink-0">
        <SkipForward className="w-3 h-3 shrink-0" />
        <span>SKIPPED</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 font-mono font-medium rounded border border-slate-700/80 bg-[#0B0F17] text-slate-400 px-2 py-0.5 text-[11px] whitespace-nowrap shrink-0">
      <Clock className="w-3 h-3 text-slate-500 shrink-0" />
      <span>QUEUED</span>
    </span>
  );
}

function formatRunStatusLabel(status: AgentRunSession['status']): string {
  switch (status) {
    case 'planning':
      return 'Planning with Gemini';
    case 'running':
      return 'Evaluating Steps';
    case 'paused_approval':
      return 'Paused for Human Approval';
    case 'stopped_blocked':
      return 'Stopped by Guardrail Block';
    case 'stopped_rejected':
      return 'Halted by Operator Rejection';
    case 'completed':
      return 'Mission Completed';
    case 'error':
      return 'Execution Error';
    default:
      return 'Ready';
  }
}

export function LiveAgentRunnerView({
  policy,
  reservedBudget,
  geminiStatus,
  agentRun,
  isPlanning,
  planError,
  onStartLiveMission,
  onStartDemoMission,
  onResolveApproval,
  onClearRun,
  onNavigateTab,
}: LiveAgentRunnerViewProps) {
  const availableBudget = computeAvailableBudget(policy, reservedBudget);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(AGENT_MISSION_PRESETS[0].id);
  const [goal, setGoal] = useState<string>(AGENT_MISSION_PRESETS[0].goal);
  const [agentId, setAgentId] = useState<string>(AGENT_MISSION_PRESETS[0].agentId);
  const [reviewerNote, setReviewerNote] = useState<string>('');
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [byokKey, setByokKey] = useState<string>(() => readSessionByokKey());
  const [showByokKey, setShowByokKey] = useState(false);
  const [byokOpen, setByokOpen] = useState(false);
  const approvalLockRef = useRef(false);

  useEffect(() => {
    if (geminiStatus && !geminiStatus.geminiConfigured && !byokKey.trim()) {
      setByokOpen(true);
    }
  }, [geminiStatus, byokKey]);

  const activePreset =
    AGENT_MISSION_PRESETS.find((p) => p.id === selectedPresetId) ?? AGENT_MISSION_PRESETS[0];

  const isRunningOrPlanning =
    isPlanning || agentRun?.status === 'running' || agentRun?.status === 'planning';

  const handleByokChange = (nextVal: string) => {
    setByokKey(nextVal);
    writeSessionByokKey(nextVal);
  };

  const handleSelectPreset = (preset: AgentMissionPreset) => {
    setSelectedPresetId(preset.id);
    setGoal(preset.goal);
    setAgentId(preset.agentId);
    setApprovalError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setApprovalError(null);
    await onStartLiveMission(goal, agentId, byokKey.trim() || undefined);
  };

  const handleInlineResolution = async (
    approvalId: string,
    resolution: 'APPROVED' | 'REJECTED'
  ) => {
    if (approvalLockRef.current) return;
    approvalLockRef.current = true;
    setApprovalBusy(true);
    setApprovalError(null);
    try {
      const err = await onResolveApproval(approvalId, resolution, reviewerNote);
      if (err) {
        setApprovalError(err);
      } else {
        setReviewerNote('');
      }
    } finally {
      approvalLockRef.current = false;
      setApprovalBusy(false);
    }
  };

  const pausedStep: AgentStepState | undefined =
    agentRun?.status === 'paused_approval'
      ? agentRun.steps[agentRun.currentStepIndex]
      : undefined;

  const totalCostDeducted = agentRun
    ? agentRun.steps.reduce((acc, s) => {
        if (s.status === 'ALLOW' || s.status === 'APPROVED') {
          return acc + s.payload.estimatedAmount;
        }
        return acc;
      }, 0)
    : 0;

  const totalCostSaved = agentRun
    ? agentRun.steps.reduce((acc, s) => {
        if (s.status === 'BLOCK' || s.status === 'REJECTED') {
          return acc + s.payload.estimatedAmount;
        }
        return acc;
      }, 0)
    : 0;

  const evaluatedStepCount = agentRun
    ? agentRun.steps.filter((s) => s.status !== 'queued' && s.status !== 'evaluating').length
    : 0;

  const remainingStepsAfterPause =
    agentRun && agentRun.status === 'paused_approval'
      ? Math.max(0, agentRun.steps.length - 1 - agentRun.currentStepIndex)
      : 0;

  const geminiKnown = geminiStatus !== null;
  const geminiConfigured = geminiStatus?.geminiConfigured ?? false;
  const hasByokKey = byokKey.trim().length > 0;

  return (
    <div className="space-y-6">
      {/* Mission Prompt & Preset Controls */}
      <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]">
        <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <Bot className="w-4 h-4 text-blue-400 shrink-0" />
              <h2 className="font-display text-sm font-semibold text-slate-100 truncate">
                Live Gemini Agent Runner
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Plans multi-step tool actions and checks every step against your live policy before
              execution.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 font-mono shrink-0">
            <span>Model: {geminiStatus?.model ?? 'gemini-4-hydrogen'}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                hasByokKey
                  ? 'text-cyan-300'
                  : !geminiKnown
                    ? 'text-slate-400'
                    : geminiConfigured
                      ? 'text-emerald-400'
                      : 'text-amber-300'
              }
            >
              {hasByokKey
                ? 'BYOK Key Active'
                : !geminiKnown
                  ? 'Checking Gemini...'
                  : geminiConfigured
                    ? 'Gemini API Ready'
                    : 'Gemini API Key Missing'}
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-5">
          {/* Mission Presets */}
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4 text-xs">
              <span className="font-medium text-slate-300 shrink-0">Agent Mission Presets</span>
              <span className="text-slate-400 sm:text-right leading-snug">
                {activePreset.summary}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {AGENT_MISSION_PRESETS.map((preset) => {
                const isSelected = preset.id === selectedPresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isRunningOrPlanning}
                    onClick={() => handleSelectPreset(preset)}
                    className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 touch-manipulation ${
                      isSelected
                        ? 'bg-blue-600/15 border-blue-500/60 text-blue-200'
                        : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Goal & Agent ID Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <label className="lg:col-span-9 block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">
                  Autonomous Agent Mission Goal
                </span>
                <textarea
                  rows={3}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  disabled={isRunningOrPlanning}
                  placeholder="Describe an autonomous workflow (e.g., Research vendors, process a $12 data lookup, issue a $75 payout, and clean up temporary records)"
                  className="w-full px-3 py-2.5 bg-[#0B0F17] border border-slate-700/90 rounded-md text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                />
              </label>

              <div className="lg:col-span-3 flex flex-col justify-between gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Agent ID</span>
                  <input
                    type="text"
                    value={agentId}
                    onChange={(e) => setAgentId(e.target.value)}
                    disabled={isRunningOrPlanning}
                    className="w-full min-h-[40px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                  />
                </label>

                <div className="bg-[#0B0F17] border border-slate-800/90 rounded-md p-3 text-xs space-y-1 font-mono tabular-nums">
                  <div className="flex justify-between text-slate-400">
                    <span>Available</span>
                    <span className="text-slate-200">${availableBudget.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Reserved</span>
                    <span className={reservedBudget > 0 ? 'text-amber-300' : 'text-slate-400'}>
                      ${reservedBudget.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Approval &ge;</span>
                    <span className="text-amber-300">
                      {policy.approvalThreshold > 0
                        ? `$${policy.approvalThreshold.toFixed(2)}`
                        : 'Disabled'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Risk Policy</span>
                    <span className="text-rose-300">{policy.highRiskBehavior}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Optional Custom Gemini API Key (BYOK) Settings */}
            <div className="border border-slate-800/90 rounded-lg bg-[#0B0F17]/70 overflow-hidden">
              <button
                type="button"
                aria-expanded={byokOpen}
                onClick={() => setByokOpen((prev) => !prev)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-800/30 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0 text-xs">
                  <KeyRound className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="font-medium text-slate-200 truncate">
                    Custom Gemini API Key (BYOK)
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 hidden sm:inline">
                    Optional · sessionStorage only
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`font-mono text-[11px] ${
                      hasByokKey ? 'text-cyan-300' : 'text-slate-500'
                    }`}
                  >
                    {hasByokKey ? 'Active' : 'Using Server Key'}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
                      byokOpen ? 'rotate-180' : ''
                    }`}
                  />
                </div>
              </button>

              {byokOpen && (
                <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-800/70 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <input
                        type={showByokKey ? 'text' : 'password'}
                        value={byokKey}
                        onChange={(e) => handleByokChange(e.target.value)}
                        disabled={isRunningOrPlanning}
                        placeholder="AIza... (optional personal Gemini key for public demo testing)"
                        aria-label="Custom Gemini API Key (BYOK)"
                        className="w-full min-h-[38px] pl-3 pr-10 py-1.5 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                      />
                      <button
                        type="button"
                        onClick={() => setShowByokKey((p) => !p)}
                        aria-label={showByokKey ? 'Hide Gemini BYOK key' : 'Show Gemini BYOK key'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {showByokKey ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    {hasByokKey && (
                      <button
                        type="button"
                        disabled={isRunningOrPlanning}
                        onClick={() => handleByokChange('')}
                        className="min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-slate-100 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        Clear Key
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug">
                    Stored only in this browser tab&apos;s <span className="font-mono text-slate-300">sessionStorage</span> and
                    sent via <span className="font-mono text-slate-300">x-gemini-api-key</span> so you can run
                    live Gemini agent tests without consuming the host&apos;s API quota.
                  </p>
                </div>
              )}
            </div>

            {planError && (
              <div className="p-4 bg-rose-950/30 border border-rose-500/35 rounded-md">
                <div className="flex items-start gap-2.5 text-xs text-rose-200">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="font-medium text-rose-100">
                      Gemini Agent Planning Unavailable ({planError.code ?? 'API_ERROR'})
                    </div>
                    <p className="text-rose-200/95">{planError.message}</p>
                    {planError.detail && (
                      <p className="font-mono text-[11px] text-rose-300/80 break-words">
                        Diagnostic: {planError.detail}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={isRunningOrPlanning || !goal.trim()}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 touch-manipulation"
                >
                  {isPlanning ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Planning with Gemini...</span>
                    </>
                  ) : agentRun?.status === 'running' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Evaluating Guardrails...</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>Run Gemini Agent</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isRunningOrPlanning}
                  onClick={() => void onStartDemoMission(activePreset, goal, agentId)}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 touch-manipulation"
                  title="Run the deterministic preset step sequence immediately without waiting for Gemini"
                >
                  <Play className="w-3.5 h-3.5 text-amber-400" />
                  <span>Run Instant Demo</span>
                </button>

                {agentRun && (
                  <button
                    type="button"
                    onClick={onClearRun}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                    <span>Clear Trace</span>
                  </button>
                )}
              </div>

              <span className="font-mono text-[11px] text-slate-500 truncate">
                POST /api/v1/agent/plan &rarr; POST /api/v1/console/evaluate
              </span>
            </div>
          </form>
        </div>
      </section>

      {/* Active / Historical Run Execution Trace */}
      {agentRun ? (
        <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                <span className="text-slate-200 font-sans text-sm font-semibold">
                  Execution Pipeline
                </span>
                <span aria-hidden="true">·</span>
                <span>{agentRun.mode === 'gemini' ? `Live ${agentRun.model}` : 'Deterministic Demo'}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {evaluatedStepCount}/{agentRun.steps.length} steps checked
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-slate-200">${totalCostDeducted.toFixed(2)} deducted</span>
                {totalCostSaved > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-300">${totalCostSaved.toFixed(2)} saved</span>
                  </>
                )}
              </div>
              <p className="text-xs text-slate-400 leading-relaxed max-w-3xl">
                {agentRun.missionSummary}
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`font-mono text-xs font-medium ${
                  agentRun.status === 'completed'
                    ? 'text-emerald-400'
                    : agentRun.status === 'paused_approval'
                      ? 'text-amber-300'
                      : agentRun.status === 'stopped_blocked' ||
                          agentRun.status === 'stopped_rejected' ||
                          agentRun.status === 'error'
                        ? 'text-rose-400'
                        : 'text-blue-300'
                }`}
              >
                {formatRunStatusLabel(agentRun.status)}
              </span>
            </div>
          </div>

          {/* Prominent Pause / Block / Complete Callout */}
          {agentRun.status === 'paused_approval' && pausedStep && agentRun.pausedApprovalId && (
            <div className="p-4 sm:p-5 bg-amber-950/25 border-b border-amber-500/35 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <StatusIndicator status="NEEDS_APPROVAL" size="md" />
                    <span className="font-mono text-amber-200 font-semibold break-all">
                      Step {pausedStep.stepNumber}: {pausedStep.payload.actionName}
                    </span>
                    <span aria-hidden="true" className="text-slate-500">
                      ·
                    </span>
                    <span className="font-mono text-slate-300">
                      {pausedStep.evaluation?.ruleCode ?? 'APR-001'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    {agentRun.haltReason} Approving moves{' '}
                    <span className="font-mono font-semibold text-slate-100">
                      ${pausedStep.payload.estimatedAmount.toFixed(2)}
                    </span>{' '}
                    from Reserved to Deducted
                    {remainingStepsAfterPause > 0
                      ? ` and resumes ${remainingStepsAfterPause} remaining step${remainingStepsAfterPause > 1 ? 's' : ''}.`
                      : ' and completes the mission.'}{' '}
                    Rejecting releases the escrowed spend back to Available Budget immediately.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigateTab('approvals')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start lg:self-center"
                >
                  <span>Open Approval Queue</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {approvalError && (
                <div className="text-xs text-rose-300 font-mono">{approvalError}</div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <input
                  type="text"
                  value={reviewerNote}
                  onChange={(e) => setReviewerNote(e.target.value)}
                  placeholder="Optional operator note (e.g. Verified invoice INV-2026)"
                  className="flex-1 min-w-0 min-h-[42px] px-3 py-1.5 bg-[#0B0F17] border border-slate-700/90 rounded-md text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={approvalBusy}
                    onClick={() =>
                      void handleInlineResolution(agentRun.pausedApprovalId!, 'APPROVED')
                    }
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[42px] px-3.5 py-2 bg-emerald-600/90 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums touch-manipulation"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>
                      Approve &amp; Resume (-${pausedStep.payload.estimatedAmount.toFixed(2)})
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={approvalBusy}
                    onClick={() =>
                      void handleInlineResolution(agentRun.pausedApprovalId!, 'REJECTED')
                    }
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[42px] px-3.5 py-2 bg-slate-900 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-500/40 disabled:opacity-50 text-slate-200 hover:text-rose-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Reject &amp; Halt</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {agentRun.status === 'stopped_blocked' && (
            <div className="p-4 sm:p-5 bg-rose-950/25 border-b border-rose-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-rose-200">
                    Agent Stopped Before Execution [{agentRun.haltRuleCode}]
                  </div>
                  <p className="text-xs text-rose-200/90 leading-relaxed">
                    {agentRun.haltReason} Zero budget was charged for the blocked action, remaining
                    steps were skipped, and the decision was written to the Audit Log.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('audit')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <span>Inspect Audit Log</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {agentRun.status === 'stopped_rejected' && (
            <div className="p-4 sm:p-5 bg-rose-950/20 border-b border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <X className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-100">
                    Agent Halted After Operator Rejection
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {agentRun.haltReason} No cost was charged for the rejected step.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('audit')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <span>Inspect Audit Log</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {agentRun.status === 'completed' && (
            <div className="p-4 sm:p-5 bg-emerald-950/20 border-b border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-emerald-200">
                    All {agentRun.steps.length} Agent Steps Passed Guardrail Checks
                  </div>
                  <p className="text-xs text-slate-300 font-mono tabular-nums">
                    Total mission budget deducted: ${totalCostDeducted.toFixed(2)} · Available budget: ${availableBudget.toFixed(2)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('audit')}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <span>Inspect Audit Log</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Ordered Step Timeline */}
          <div className="divide-y divide-slate-800/80">
            {agentRun.steps.map((step, idx) => {
              const isCurrent =
                (agentRun.status === 'running' || agentRun.status === 'paused_approval') &&
                agentRun.currentStepIndex === idx;

              const stepVerdict =
                step.status === 'ALLOW' ||
                step.status === 'APPROVED' ||
                step.status === 'NEEDS_APPROVAL' ||
                step.status === 'BLOCK' ||
                step.status === 'REJECTED'
                  ? describeDecisionVerdict(step.status, step.payload.estimatedAmount, {
                      budgetAfter: step.evaluation?.quotaImpact.budgetAfter,
                      approvalId: step.evaluation?.approvalId,
                    })
                  : null;

              return (
                <div
                  key={`${step.stepNumber}-${step.payload.actionName}-${idx}`}
                  className={`p-4 sm:p-5 transition-colors ${
                    isCurrent ? 'bg-slate-900/50' : 'hover:bg-slate-900/25'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-2 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
                        <span className="font-mono text-slate-500 tabular-nums">
                          {String(step.stepNumber).padStart(2, '0')}.
                        </span>
                        <StepStatusBadge status={step.status} />
                        {step.evaluation?.piiSanitized && (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold px-2 py-0.5 rounded border border-amber-500/45 bg-amber-500/15 text-amber-200 whitespace-nowrap shrink-0">
                            <ShieldCheck className="w-3 h-3 text-amber-300 shrink-0" />
                            <span>PII-001: Sanitized</span>
                          </span>
                        )}
                        <span className="font-mono text-slate-100 font-semibold break-all">
                          {step.payload.actionName}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span className="font-mono text-slate-300">{step.payload.targetTool}</span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <RiskLevelText riskFlag={step.payload.riskFlag} />
                      </div>

                      <p className="text-xs text-slate-300 leading-relaxed">{step.rationale}</p>

                      {step.evaluation && (
                        <div className="bg-[#0B0F17] border border-slate-800/90 rounded-md p-3 space-y-1.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                            <span>
                              {stepVerdict ? (
                                <span
                                  className={
                                    stepVerdict.tone === 'emerald'
                                      ? 'text-emerald-300'
                                      : stepVerdict.tone === 'teal'
                                        ? 'text-teal-200'
                                        : stepVerdict.tone === 'amber'
                                          ? 'text-amber-300'
                                          : 'text-rose-300'
                                  }
                                >
                                  {stepVerdict.headline} · {step.evaluation.ruleCode}
                                </span>
                              ) : (
                                <span>
                                  Verdict: <span className="text-slate-200">{step.evaluation.ruleCode}</span>
                                </span>
                              )}
                            </span>
                            <span>
                              Available: ${step.evaluation.quotaImpact.budgetBefore.toFixed(2)} &rarr;{' '}
                              ${step.evaluation.quotaImpact.budgetAfter.toFixed(2)}
                              {' · '}
                              {step.evaluation.latencyMs.toFixed(2)} ms
                            </span>
                          </div>
                          <div className="text-slate-300 leading-relaxed">{step.evaluation.reason}</div>
                        </div>
                      )}

                      {(step.evaluation?.sanitizedPayload?.parameters ?? step.payload.parameters) &&
                        Object.keys(
                          step.evaluation?.sanitizedPayload?.parameters ?? step.payload.parameters ?? {}
                        ).length > 0 && (
                          <pre className="p-2.5 bg-[#0B0F17] border border-slate-800/70 rounded font-mono text-[11px] text-slate-400 overflow-x-auto">
                            {JSON.stringify(
                              step.evaluation?.sanitizedPayload?.parameters ?? step.payload.parameters
                            )}
                          </pre>
                        )}
                    </div>

                    <div className="flex lg:flex-col items-center lg:items-end justify-between gap-1 shrink-0 font-mono tabular-nums pt-1 lg:pt-0">
                      <span className="text-sm font-semibold text-slate-100">
                        ${step.payload.estimatedAmount.toFixed(2)}
                      </span>
                      <span
                        className={`text-[11px] ${
                          step.status === 'BLOCK' || step.status === 'REJECTED'
                            ? 'text-emerald-300'
                            : step.status === 'NEEDS_APPROVAL'
                              ? 'text-amber-300'
                              : 'text-slate-500'
                        }`}
                      >
                        {step.status === 'ALLOW' || step.status === 'APPROVED'
                          ? 'Deducted'
                          : step.status === 'NEEDS_APPROVAL'
                            ? 'Escrowed (Reserved)'
                            : step.status === 'BLOCK' || step.status === 'REJECTED'
                              ? step.payload.estimatedAmount > 0
                                ? `Saved $${step.payload.estimatedAmount.toFixed(2)}`
                                : 'Blocked ($0.00)'
                              : 'Estimated'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl p-6 text-center space-y-2">
          <p className="text-sm font-medium text-slate-200">
            Ready to test an autonomous Gemini agent against AgentPulse guardrails
          </p>
          <p className="text-xs text-slate-400 max-w-2xl mx-auto leading-relaxed">
            Pick a preset or enter a custom goal above, then click{' '}
            <span className="text-slate-200 font-medium">Run Gemini Agent</span> (or{' '}
            <span className="text-slate-200 font-medium">Run Instant Demo</span>). Every proposed
            step is checked before execution—pausing on{' '}
            <span className="font-mono text-amber-300">NEEDS_APPROVAL</span> and halting immediately
            on <span className="font-mono text-rose-300">BLOCK</span>.
          </p>
        </section>
      )}
    </div>
  );
}
