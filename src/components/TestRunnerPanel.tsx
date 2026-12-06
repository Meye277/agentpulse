import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  MinusCircle,
  Play,
  Repeat,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {
  ACTION_PRESETS,
  type ActionPayload,
  type ActionPreset,
  type EvaluationResult,
  type RiskFlag,
} from '../shared/guardrailEngine';
import { formatRuleOutcomeLabel, summarizeEvaluationTrace } from '../shared/decisionTraceHelpers';
import type { ConsoleTab } from './TopNav';
import { StatusIndicator } from './StatusIndicator';

interface TestRunnerPanelProps {
  lastEvaluation: EvaluationResult | null;
  onEvaluate: (payload: ActionPayload, repeatCount?: number) => Promise<void>;
  onNavigateTab?: (tab: ConsoleTab) => void;
  isEvaluating: boolean;
}

const VALID_RISK_FLAGS: readonly RiskFlag[] = ['low', 'medium', 'high', 'critical'];

export function TestRunnerPanel({
  lastEvaluation,
  onEvaluate,
  onNavigateTab,
  isEvaluating,
}: TestRunnerPanelProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>('safe-low-cost');
  const [payload, setPayload] = useState<ActionPayload>(ACTION_PRESETS[0].payload);
  const [amountInput, setAmountInput] = useState<string>(
    String(ACTION_PRESETS[0].payload.estimatedAmount)
  );
  const [parametersText, setParametersText] = useState<string>(
    JSON.stringify(ACTION_PRESETS[0].payload.parameters ?? {}, null, 2)
  );
  const [paramError, setParamError] = useState<string | null>(null);
  const [inputMode, setInputMode] = useState<'form' | 'json'>('form');
  const [rawJson, setRawJson] = useState<string>(
    JSON.stringify(ACTION_PRESETS[0].payload, null, 2)
  );
  const [copiedResponse, setCopiedResponse] = useState(false);
  const submittingRef = useRef(false);

  const applyPreset = (preset: ActionPreset) => {
    setSelectedPresetId(preset.id);
    setPayload(preset.payload);
    setAmountInput(String(preset.payload.estimatedAmount));
    setParametersText(JSON.stringify(preset.payload.parameters ?? {}, null, 2));
    setRawJson(JSON.stringify(preset.payload, null, 2));
    setParamError(null);
  };

  const handleSwitchToJson = () => {
    setParamError(null);
    const parsedAmount = Number(amountInput);
    let parsedParams: Record<string, unknown> | undefined = payload.parameters;
    if (parametersText.trim()) {
      try {
        const p = JSON.parse(parametersText);
        if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
          parsedParams = p as Record<string, unknown>;
        }
      } catch {
        // Keep last valid payload.parameters if textarea is mid-edit
      }
    } else {
      parsedParams = undefined;
    }

    const synced: ActionPayload = {
      ...payload,
      estimatedAmount:
        amountInput.trim() !== '' && Number.isFinite(parsedAmount) && parsedAmount >= 0
          ? parsedAmount
          : payload.estimatedAmount,
      parameters: parsedParams,
    };
    setPayload(synced);
    setRawJson(JSON.stringify(synced, null, 2));
    setInputMode('json');
  };

  const handleSwitchToForm = () => {
    setParamError(null);
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setParamError('JSON payload must be an object before switching back to Builder.');
        return;
      }
      const nextAmount =
        typeof parsed.estimatedAmount === 'number' &&
        Number.isFinite(parsed.estimatedAmount) &&
        parsed.estimatedAmount >= 0
          ? parsed.estimatedAmount
          : payload.estimatedAmount;
      const nextRisk: RiskFlag =
        typeof parsed.riskFlag === 'string' &&
        VALID_RISK_FLAGS.includes(parsed.riskFlag as RiskFlag)
          ? (parsed.riskFlag as RiskFlag)
          : payload.riskFlag;
      const nextParams =
        parsed.parameters &&
        typeof parsed.parameters === 'object' &&
        !Array.isArray(parsed.parameters)
          ? (parsed.parameters as Record<string, unknown>)
          : undefined;
      const nextDescription =
        typeof parsed.description === 'string' && parsed.description.trim()
          ? parsed.description.trim()
          : undefined;

      const synced: ActionPayload = {
        agentId: typeof parsed.agentId === 'string' ? parsed.agentId : payload.agentId,
        actionName: typeof parsed.actionName === 'string' ? parsed.actionName : payload.actionName,
        targetTool: typeof parsed.targetTool === 'string' ? parsed.targetTool : payload.targetTool,
        estimatedAmount: nextAmount,
        riskFlag: nextRisk,
        ...(nextDescription ? { description: nextDescription } : {}),
        parameters: nextParams,
      };
      setPayload(synced);
      setAmountInput(String(nextAmount));
      setParametersText(JSON.stringify(nextParams ?? {}, null, 2));
      setInputMode('form');
    } catch {
      setParamError('Fix JSON syntax before switching to Builder.');
    }
  };

  const buildValidatedPayload = (): ActionPayload | null => {
    setParamError(null);
    if (inputMode === 'json') {
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setParamError('JSON payload must be an object.');
          return null;
        }
        if (
          typeof parsed.actionName !== 'string' ||
          !parsed.actionName.trim() ||
          typeof parsed.targetTool !== 'string' ||
          !parsed.targetTool.trim()
        ) {
          setParamError('JSON payload requires non-empty string "actionName" and "targetTool".');
          return null;
        }

        let estimatedAmount = 0;
        if (parsed.estimatedAmount !== undefined) {
          if (
            typeof parsed.estimatedAmount !== 'number' ||
            !Number.isFinite(parsed.estimatedAmount) ||
            parsed.estimatedAmount < 0
          ) {
            setParamError('"estimatedAmount" must be a non-negative finite number.');
            return null;
          }
          estimatedAmount = parsed.estimatedAmount;
        }

        let riskFlag: RiskFlag = 'low';
        if (parsed.riskFlag !== undefined) {
          if (
            typeof parsed.riskFlag !== 'string' ||
            !VALID_RISK_FLAGS.includes(parsed.riskFlag as RiskFlag)
          ) {
            setParamError('"riskFlag" must be one of "low", "medium", "high", or "critical".');
            return null;
          }
          riskFlag = parsed.riskFlag as RiskFlag;
        }

        let parameters: Record<string, unknown> | undefined;
        if (parsed.parameters !== undefined) {
          if (
            typeof parsed.parameters !== 'object' ||
            parsed.parameters === null ||
            Array.isArray(parsed.parameters)
          ) {
            setParamError('"parameters" must be a JSON object.');
            return null;
          }
          parameters = parsed.parameters as Record<string, unknown>;
        }

        const cleanDescription =
          typeof parsed.description === 'string' && parsed.description.trim()
            ? parsed.description.trim()
            : undefined;

        return {
          agentId:
            typeof parsed.agentId === 'string' && parsed.agentId.trim()
              ? parsed.agentId.trim()
              : 'agent_default',
          actionName: parsed.actionName.trim(),
          targetTool: parsed.targetTool.trim(),
          estimatedAmount,
          riskFlag,
          ...(cleanDescription ? { description: cleanDescription } : {}),
          parameters,
        };
      } catch {
        setParamError('Invalid JSON payload syntax.');
        return null;
      }
    }

    const parsedAmount = Number(amountInput);
    if (amountInput.trim() === '' || !Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setParamError('Estimated cost must be a non-negative number.');
      return null;
    }

    let parsedParams: Record<string, unknown> | undefined;
    if (parametersText.trim()) {
      try {
        const p = JSON.parse(parametersText);
        if (typeof p !== 'object' || p === null || Array.isArray(p)) {
          setParamError('Parameters must be a JSON object.');
          return null;
        }
        parsedParams = p as Record<string, unknown>;
      } catch {
        setParamError('Invalid parameters JSON.');
        return null;
      }
    }

    if (!payload.actionName.trim() || !payload.targetTool.trim()) {
      setParamError('Action Name and Target Tool are required.');
      return null;
    }

    const cleanDescription =
      typeof payload.description === 'string' && payload.description.trim()
        ? payload.description.trim()
        : undefined;

    return {
      ...payload,
      ...(cleanDescription ? { description: cleanDescription } : { description: undefined }),
      estimatedAmount: parsedAmount,
      parameters: parsedParams,
    };
  };

  const activePreset = ACTION_PRESETS.find((p) => p.id === selectedPresetId);
  const isBurstPreset = Boolean(activePreset?.burstCount && activePreset.burstCount > 1);

  const handleRunSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isEvaluating) return;
    const valid = buildValidatedPayload();
    if (!valid) return;
    submittingRef.current = true;
    try {
      const count = activePreset?.burstCount && activePreset.burstCount > 1 ? activePreset.burstCount : 1;
      await onEvaluate(valid, count);
    } finally {
      submittingRef.current = false;
    }
  };

  const handleRunBurst = async () => {
    if (submittingRef.current || isEvaluating) return;
    const valid = buildValidatedPayload();
    if (!valid) return;
    submittingRef.current = true;
    try {
      await onEvaluate(valid, 4);
    } finally {
      submittingRef.current = false;
    }
  };

  const handleCopyResult = async () => {
    if (!lastEvaluation) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(lastEvaluation, null, 2));
      setCopiedResponse(true);
      setTimeout(() => setCopiedResponse(false), 1500);
    } catch {
      setParamError('Clipboard access was blocked by the browser.');
    }
  };

  const traceSummary = lastEvaluation ? summarizeEvaluationTrace(lastEvaluation) : null;

  return (
    <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl flex flex-col shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]">
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Terminal className="w-4 h-4 text-blue-400 shrink-0" />
          <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
            7-Gate Simulator &amp; Decision Trace
          </h3>
        </div>

        <div className="inline-flex items-center p-0.5 bg-[#0B0F17] border border-slate-800 rounded-lg shrink-0">
          <button
            type="button"
            onClick={handleSwitchToForm}
            className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
              inputMode === 'form'
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Builder
          </button>
          <button
            type="button"
            onClick={handleSwitchToJson}
            className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
              inputMode === 'json'
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Raw JSON
          </button>
        </div>
      </div>

      <div className="p-5 sm:p-6 space-y-5">
        {/* Quick Test Presets */}
        <div className="space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4 text-xs">
            <span className="font-medium text-slate-300 shrink-0">Quick Test Presets</span>
            {activePreset && (
              <span className="text-slate-400 sm:text-right leading-snug">
                {activePreset.description}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {ACTION_PRESETS.map((preset) => {
              const selected = preset.id === selectedPresetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                    selected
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

        {/* Payload Input Form or Raw JSON */}
        <form onSubmit={handleRunSingle} className="space-y-4">
          {inputMode === 'form' ? (
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Agent ID</span>
                  <input
                    type="text"
                    value={payload.agentId}
                    onChange={(e) => {
                      setSelectedPresetId('');
                      setPayload((p) => ({ ...p, agentId: e.target.value }));
                    }}
                    className="w-full min-h-[42px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Target / Tool</span>
                  <input
                    type="text"
                    value={payload.targetTool}
                    onChange={(e) => {
                      setSelectedPresetId('');
                      setPayload((p) => ({ ...p, targetTool: e.target.value }));
                    }}
                    className="w-full min-h-[42px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-300">Action Name</span>
                  <input
                    type="text"
                    value={payload.actionName}
                    onChange={(e) => {
                      setSelectedPresetId('');
                      setPayload((p) => ({ ...p, actionName: e.target.value }));
                    }}
                    className="w-full min-h-[42px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-300">Est. Cost ($)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={amountInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setSelectedPresetId('');
                        setAmountInput(raw);
                        const num = Number(raw);
                        if (raw.trim() !== '' && Number.isFinite(num) && num >= 0) {
                          setPayload((p) => ({ ...p, estimatedAmount: num }));
                        }
                      }}
                      className="w-full min-h-[42px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                    />
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-300">Risk Flag</span>
                    <select
                      value={payload.riskFlag}
                      onChange={(e) => {
                        setSelectedPresetId('');
                        setPayload((p) => ({ ...p, riskFlag: e.target.value as RiskFlag }));
                      }}
                      className="w-full min-h-[42px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="low">low</option>
                      <option value="medium">medium</option>
                      <option value="high">high</option>
                      <option value="critical">critical</option>
                    </select>
                  </label>
                </div>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">
                  Action Description <span className="text-slate-500 font-normal">(optional · scanned by INJ-001)</span>
                </span>
                <input
                  type="text"
                  value={payload.description ?? ''}
                  onChange={(e) => {
                    setSelectedPresetId('');
                    const val = e.target.value;
                    setPayload((p) => ({ ...p, description: val || undefined }));
                  }}
                  placeholder="Describe why the agent is calling this tool..."
                  className="w-full min-h-[40px] px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-300">
                  Parameters (JSON)
                </span>
                <textarea
                  rows={3}
                  value={parametersText}
                  onChange={(e) => {
                    setSelectedPresetId('');
                    setParametersText(e.target.value);
                  }}
                  className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-200 focus:outline-none focus:border-blue-500"
                />
              </label>
            </div>
          ) : (
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-300">Incoming Action Payload</span>
              <textarea
                rows={8}
                value={rawJson}
                onChange={(e) => {
                  setSelectedPresetId('');
                  setRawJson(e.target.value);
                }}
                className="w-full px-3 py-2.5 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-200 focus:outline-none focus:border-blue-500"
              />
            </label>
          )}

          {paramError && (
            <div className="text-xs text-rose-400 font-mono break-words">{paramError}</div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={isEvaluating}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 touch-manipulation"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {isEvaluating
                    ? 'Evaluating...'
                    : isBurstPreset
                      ? `Run ${activePreset?.burstCount}x Repeat Burst`
                      : 'Evaluate Action'}
                </span>
              </button>

              {!isBurstPreset && (
                <button
                  type="button"
                  onClick={handleRunBurst}
                  disabled={isEvaluating}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 touch-manipulation"
                >
                  <Repeat className="w-3.5 h-3.5 text-slate-400" />
                  <span>Simulate 4x Loop</span>
                </button>
              )}
            </div>

            <span className="font-mono text-[11px] text-slate-500 truncate">
              POST /api/v1/console/evaluate
            </span>
          </div>
        </form>

        {/* Decision Output Trace */}
        <div className="pt-4 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              Latest Pre-Execution Decision Trace
            </span>
            {lastEvaluation && (
              <div className="flex items-center gap-2.5 text-xs text-slate-400 font-mono tabular-nums">
                <span>{lastEvaluation.ruleCode}</span>
                <span aria-hidden="true">·</span>
                <span>{lastEvaluation.latencyMs.toFixed(2)} ms</span>
                <button
                  type="button"
                  onClick={handleCopyResult}
                  className="inline-flex items-center gap-1 min-h-[32px] px-2 py-1 rounded bg-slate-900/70 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-slate-100 transition-colors cursor-pointer touch-manipulation"
                >
                  {copiedResponse ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedResponse ? 'Copied' : 'JSON'}</span>
                </button>
              </div>
            )}
          </div>

          {lastEvaluation && traceSummary ? (
            <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-4 space-y-3.5">
              {/* Plain-Language Verdict Headline & Impact */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                  <StatusIndicator status={lastEvaluation.decision} size="md" />
                  {lastEvaluation.piiSanitized && (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold px-2 py-0.5 rounded border border-amber-500/45 bg-amber-500/15 text-amber-200 whitespace-nowrap shrink-0">
                      <ShieldCheck className="w-3 h-3 text-amber-300 shrink-0" />
                      <span>PII-001: Sanitized</span>
                    </span>
                  )}
                  <span className="text-sm font-semibold text-slate-100">
                    {traceSummary.verdict.headline}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      traceSummary.verdict.tone === 'emerald'
                        ? 'text-emerald-300'
                        : traceSummary.verdict.tone === 'amber'
                          ? 'text-amber-300'
                          : 'text-rose-300'
                    }`}
                  >
                    {traceSummary.verdict.impactLabel}
                  </span>
                </div>

                {lastEvaluation.decision === 'NEEDS_APPROVAL' && onNavigateTab && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('approvals')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
                  >
                    <span>Review in Queue</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <p className="text-xs text-slate-300 leading-relaxed break-words">
                {lastEvaluation.reason}
              </p>

              {/* Quota Impact Row */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-800/80 text-xs">
                <div>
                  <div className="text-slate-500">Available Before</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                    ${lastEvaluation.quotaImpact.budgetBefore.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Available After</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                    ${lastEvaluation.quotaImpact.budgetAfter.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Reserved Pool</div>
                  <div
                    className={`font-mono tabular-nums mt-0.5 ${
                      (lastEvaluation.quotaImpact.reservedBudgetAfter ?? 0) > 0
                        ? 'text-amber-300'
                        : 'text-slate-200'
                    }`}
                  >
                    ${(lastEvaluation.quotaImpact.reservedBudgetAfter ?? 0).toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Window / Repeats</div>
                  <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                    {lastEvaluation.quotaImpact.callsInWindowAfter}/
                    {lastEvaluation.quotaImpact.maxCallsPerWindow} ·{' '}
                    {lastEvaluation.quotaImpact.identicalRepeatsInBurst}x
                  </div>
                </div>
              </div>

              {lastEvaluation.piiSanitized && lastEvaluation.sanitizedPayload?.parameters && (
                <div className="pt-3 border-t border-slate-800/80 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-amber-200">
                      Sanitized Evaluated Parameters (PII-001)
                    </span>
                    <span className="font-mono text-amber-300/90">
                      {lastEvaluation.piiRedactedCount} redacted
                    </span>
                  </div>
                  <pre className="p-2.5 bg-[#111722] border border-amber-500/30 rounded font-mono text-[11px] text-amber-100/90 overflow-x-auto">
                    {JSON.stringify(lastEvaluation.sanitizedPayload.parameters, null, 2)}
                  </pre>
                </div>
              )}

              {/* 7-Gate Rule Evaluation Checklist */}
              <div className="pt-3 border-t border-slate-800/80 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span className="font-medium text-slate-400">
                    Seven-Gate Pre-Execution Trace
                  </span>
                  <span className="font-mono tabular-nums">
                    {traceSummary.passedCount}/{lastEvaluation.ruleChecks.length} gates passed
                    {traceSummary.sanitizedCount > 0 ? ` · ${traceSummary.sanitizedCount} sanitized` : ''}
                  </span>
                </div>
                {lastEvaluation.ruleChecks.map((check) => {
                  const outcomeColor =
                    check.outcome === 'PASS'
                      ? 'text-emerald-400'
                      : check.outcome === 'SANITIZED'
                        ? 'text-amber-300'
                        : check.outcome === 'TRIGGER_APPROVAL'
                          ? 'text-amber-300'
                          : check.outcome === 'SKIPPED'
                            ? 'text-slate-500'
                            : 'text-rose-400';
                  const OutcomeIcon =
                    check.outcome === 'PASS'
                      ? CheckCircle2
                      : check.outcome === 'SANITIZED'
                        ? AlertTriangle
                        : check.outcome === 'TRIGGER_APPROVAL'
                          ? Clock
                          : check.outcome === 'SKIPPED'
                            ? MinusCircle
                            : ShieldAlert;

                  return (
                    <div
                      key={check.ruleId}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs py-1.5 border-b border-slate-800/40 last:border-b-0"
                    >
                      <div className="flex items-center gap-2 font-mono min-w-0 shrink-0">
                        <OutcomeIcon className={`w-3.5 h-3.5 shrink-0 ${outcomeColor}`} />
                        <span className="text-slate-500 shrink-0">{check.ruleId}</span>
                        <span className="text-slate-200 font-sans font-medium truncate">
                          {check.ruleName}
                        </span>
                      </div>
                      <div className="flex items-start sm:items-center justify-between sm:justify-end gap-3 pl-5 sm:pl-0 min-w-0">
                        <span className="text-slate-400 break-words sm:text-right" title={check.detail}>
                          {check.detail}
                        </span>
                        <span className={`font-medium shrink-0 whitespace-nowrap ${outcomeColor}`}>
                          {formatRuleOutcomeLabel(check.outcome)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-4 text-xs text-slate-400 leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                Select a preset or enter a custom payload and click{' '}
                <span className="text-slate-200 font-medium">Evaluate Action</span> to inspect the
                7-gate decision trace, security shields, and escrow impact.
              </span>
              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                7 gates · &lt;1ms engine
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
