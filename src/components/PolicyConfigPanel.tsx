import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Gauge,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Shield,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  computeAvailableBudget,
  type GuardrailPolicy,
  type HighRiskBehavior,
  type WebhookAlertRecord,
} from '../shared/guardrailEngine';

interface WebhookTestOutcome {
  ok: boolean;
  statusCode?: number;
  message: string;
  timestamp?: string;
}

export interface PolicyFocusRequest {
  area: 'webhook' | 'apikey';
  nonce: number;
}

interface PolicyConfigPanelProps {
  policy: GuardrailPolicy;
  reservedBudget?: number;
  sessionStartedAt: string;
  apiKeyMasked: string;
  apiKeySource: 'env' | 'custom' | 'generated';
  demoKeyEnabled?: boolean;
  sessionApiKey: string | null;
  onDismissSessionKey: () => void;
  approvalWebhookUrl: string;
  webhookSource?: 'env' | 'custom' | 'cleared' | 'none';
  recentWebhookAlerts?: WebhookAlertRecord[];
  focusRequest?: PolicyFocusRequest | null;
  onSavePolicy: (nextPolicy: GuardrailPolicy) => Promise<string | null>;
  onUpdateApiKey: (nextKey: string) => Promise<string | null>;
  onRotateApiKey: () => Promise<void>;
  onUpdateWebhookUrl: (nextUrl: string) => Promise<string | null>;
  onTestWebhook: () => Promise<WebhookTestOutcome>;
  isSaving: boolean;
}

type NumericFieldKey =
  | 'maxBudget'
  | 'remainingBudget'
  | 'approvalThreshold'
  | 'maxCallsPerWindow'
  | 'windowSeconds'
  | 'maxIdenticalRepeats';

type AccordionKey = 'budget' | 'shields' | 'webhooks';

function extractNumericInputs(p: GuardrailPolicy): Record<NumericFieldKey, string> {
  return {
    maxBudget: String(p.maxBudget),
    remainingBudget: String(p.remainingBudget),
    approvalThreshold: String(p.approvalThreshold),
    maxCallsPerWindow: String(p.maxCallsPerWindow),
    windowSeconds: String(p.windowSeconds),
    maxIdenticalRepeats: String(p.maxIdenticalRepeats),
  };
}

export function PolicyConfigPanel({
  policy,
  reservedBudget = 0,
  sessionStartedAt,
  apiKeyMasked,
  apiKeySource,
  demoKeyEnabled = true,
  sessionApiKey,
  onDismissSessionKey,
  approvalWebhookUrl,
  webhookSource = 'none',
  recentWebhookAlerts = [],
  focusRequest,
  onSavePolicy,
  onUpdateApiKey,
  onRotateApiKey,
  onUpdateWebhookUrl,
  onTestWebhook,
  isSaving,
}: PolicyConfigPanelProps) {
  const [draft, setDraft] = useState<GuardrailPolicy>(policy);
  const [numInputs, setNumInputs] = useState<Record<NumericFieldKey, string>>(() =>
    extractNumericInputs(policy)
  );
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [newPattern, setNewPattern] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const [openSections, setOpenSections] = useState<Record<AccordionKey, boolean>>({
    budget: true,
    shields: true,
    webhooks: false,
  });

  const lastPolicySnapshotRef = useRef<string>(JSON.stringify(policy));
  const prevServerPolicyRef = useRef<GuardrailPolicy>(policy);
  const prevSessionStartRef = useRef<string>(sessionStartedAt);

  const [keyDraft, setKeyDraft] = useState('');
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [showSessionKey, setShowSessionKey] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);
  const [keyErrorMsg, setKeyErrorMsg] = useState<string | null>(null);

  const [webhookDraft, setWebhookDraft] = useState(approvalWebhookUrl);
  const [isTestingWebhook, setIsTestingWebhook] = useState(false);
  const [webhookStatusMsg, setWebhookStatusMsg] = useState<string | null>(null);
  const [webhookErrorMsg, setWebhookErrorMsg] = useState<string | null>(null);
  const [webhookTestResult, setWebhookTestResult] = useState<WebhookTestOutcome | null>(null);

  const isDirty =
    JSON.stringify(draft) !== JSON.stringify(policy) ||
    JSON.stringify(numInputs) !== JSON.stringify(extractNumericInputs(policy));
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  // Hard reset local form state whenever runtime session resets (clean or sample)
  useEffect(() => {
    if (sessionStartedAt !== prevSessionStartRef.current) {
      prevSessionStartRef.current = sessionStartedAt;
      lastPolicySnapshotRef.current = JSON.stringify(policy);
      prevServerPolicyRef.current = policy;
      setDraft(policy);
      setNumInputs(extractNumericInputs(policy));
      setPolicyError(null);
      setNewPattern('');
      setSavedNotice(false);
      setWebhookStatusMsg(null);
      setWebhookErrorMsg(null);
      setWebhookTestResult(null);
    }
  }, [sessionStartedAt, policy]);

  // Sync when server policy values change, preserving unsaved user edits during normal runs
  useEffect(() => {
    const serialized = JSON.stringify(policy);
    if (serialized !== lastPolicySnapshotRef.current) {
      const prevServer = prevServerPolicyRef.current;
      lastPolicySnapshotRef.current = serialized;
      prevServerPolicyRef.current = policy;

      if (!isDirtyRef.current) {
        setDraft(policy);
        setNumInputs(extractNumericInputs(policy));
        setPolicyError(null);
      } else if (prevServer.remainingBudget !== policy.remainingBudget) {
        setNumInputs((curr) => {
          if (curr.remainingBudget === String(prevServer.remainingBudget)) {
            return { ...curr, remainingBudget: String(policy.remainingBudget) };
          }
          return curr;
        });
        setDraft((d) =>
          d.remainingBudget === prevServer.remainingBudget
            ? { ...d, remainingBudget: policy.remainingBudget }
            : d
        );
      }
    }
  }, [policy]);

  useEffect(() => {
    setWebhookDraft(approvalWebhookUrl);
    if (!approvalWebhookUrl) {
      setWebhookTestResult(null);
      setWebhookErrorMsg(null);
    }
  }, [approvalWebhookUrl]);

  // Auto-open Webhooks & Alerts accordion when jumped to from another view
  useEffect(() => {
    if (!focusRequest) return;
    setOpenSections((prev) => ({ ...prev, webhooks: true }));
    const timer = window.setTimeout(() => {
      const targetId =
        focusRequest.area === 'webhook' ? 'approval-webhook-url' : 'agentpulse-custom-api-key';
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [focusRequest]);

  const toggleSection = (key: AccordionKey) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const isWebhookDirty = webhookDraft.trim() !== approvalWebhookUrl;

  const handleNumericInputChange = (field: NumericFieldKey, raw: string) => {
    setPolicyError(null);

    if (raw.trim() === '') {
      setNumInputs((prev) => ({ ...prev, [field]: raw }));
      return;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setNumInputs((prev) => ({ ...prev, [field]: raw }));
      return;
    }

    const shouldClampRemaining = field === 'maxBudget' && draft.remainingBudget > parsed;

    setNumInputs((prev) => ({
      ...prev,
      [field]: raw,
      ...(shouldClampRemaining ? { remainingBudget: String(parsed) } : {}),
    }));

    setDraft((prev) => ({
      ...prev,
      [field]: parsed,
      ...(field === 'maxBudget' && prev.remainingBudget > parsed
        ? { remainingBudget: parsed }
        : {}),
    }));
  };

  const handleAddPattern = () => {
    const cleaned = newPattern.trim().toLowerCase();
    if (!cleaned) return;
    if (cleaned.length > 64) {
      setPolicyError('Keyword patterns must be 64 characters or fewer.');
      return;
    }
    setPolicyError(null);
    if (!draft.highRiskPatterns.includes(cleaned)) {
      setDraft((prev) => ({
        ...prev,
        highRiskPatterns: [...prev.highRiskPatterns, cleaned],
      }));
    }
    setNewPattern('');
  };

  const handleRemovePattern = (pattern: string) => {
    setDraft((prev) => ({
      ...prev,
      highRiskPatterns: prev.highRiskPatterns.filter((p) => p !== pattern),
    }));
  };

  const handleDiscardEdits = () => {
    setDraft(policy);
    setNumInputs(extractNumericInputs(policy));
    setPolicyError(null);
    setNewPattern('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPolicyError(null);

    const maxBudget = Number(numInputs.maxBudget);
    const remainingBudget = Number(numInputs.remainingBudget);
    const approvalThreshold = Number(numInputs.approvalThreshold);
    const maxCallsPerWindow = Number(numInputs.maxCallsPerWindow);
    const windowSeconds = Number(numInputs.windowSeconds);
    const maxIdenticalRepeats = Number(numInputs.maxIdenticalRepeats);

    if (
      numInputs.maxBudget.trim() === '' ||
      !Number.isFinite(maxBudget) ||
      maxBudget < 0
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError('Max Budget Cap must be a non-negative number.');
      return;
    }
    if (
      numInputs.remainingBudget.trim() === '' ||
      !Number.isFinite(remainingBudget) ||
      remainingBudget < 0 ||
      remainingBudget > maxBudget
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError(`Remaining Budget must be between $0.00 and $${maxBudget.toFixed(2)}.`);
      return;
    }
    if (
      numInputs.approvalThreshold.trim() === '' ||
      !Number.isFinite(approvalThreshold) ||
      approvalThreshold < 0
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError('Approval Threshold must be a non-negative number.');
      return;
    }
    if (
      numInputs.maxCallsPerWindow.trim() === '' ||
      !Number.isInteger(maxCallsPerWindow) ||
      maxCallsPerWindow < 1
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError('Max Calls / Window must be a whole number of at least 1.');
      return;
    }
    if (
      numInputs.windowSeconds.trim() === '' ||
      !Number.isInteger(windowSeconds) ||
      windowSeconds < 5
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError('Velocity Window must be a whole number of at least 5 seconds.');
      return;
    }
    if (
      numInputs.maxIdenticalRepeats.trim() === '' ||
      !Number.isInteger(maxIdenticalRepeats) ||
      maxIdenticalRepeats < 1
    ) {
      setOpenSections((prev) => ({ ...prev, budget: true }));
      setPolicyError('Max Identical Repeats must be a whole number of at least 1.');
      return;
    }

    const validatedPolicy: GuardrailPolicy = {
      ...draft,
      maxBudget: Math.round(maxBudget * 100) / 100,
      remainingBudget: Math.round(remainingBudget * 100) / 100,
      approvalThreshold: Math.round(approvalThreshold * 100) / 100,
      maxCallsPerWindow,
      windowSeconds,
      maxIdenticalRepeats,
    };

    const err = await onSavePolicy(validatedPolicy);
    if (err) {
      setPolicyError(err);
      return;
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2200);
  };

  const handleCopySessionKey = async () => {
    if (!sessionApiKey) return;
    try {
      await navigator.clipboard.writeText(sessionApiKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1500);
    } catch {
      setKeyErrorMsg('Clipboard access was blocked by the browser. Copy the key manually.');
    }
  };

  const handleSaveKey = async () => {
    setKeyErrorMsg(null);
    setKeyStatusMsg(null);
    const trimmed = keyDraft.trim();
    if (trimmed.length < 8 || trimmed.length > 128 || /\s/.test(trimmed)) {
      setKeyErrorMsg('Key must be 8–128 non-whitespace characters.');
      return;
    }
    const err = await onUpdateApiKey(trimmed);
    if (err) {
      setKeyErrorMsg(err);
      return;
    }
    setKeyDraft('');
    setKeyStatusMsg('API key updated & persisted.');
    setTimeout(() => setKeyStatusMsg(null), 2500);
  };

  const handleRotateKey = async () => {
    setKeyErrorMsg(null);
    setKeyStatusMsg(null);
    await onRotateApiKey();
    setKeyStatusMsg('New API key generated. Copy it above before leaving this session.');
    setTimeout(() => setKeyStatusMsg(null), 3500);
  };

  const handleSaveWebhook = async (): Promise<boolean> => {
    setWebhookErrorMsg(null);
    setWebhookStatusMsg(null);
    setWebhookTestResult(null);
    const trimmed = webhookDraft.trim();
    const err = await onUpdateWebhookUrl(trimmed);
    if (err) {
      setWebhookErrorMsg(err);
      return false;
    }
    setWebhookStatusMsg(trimmed ? 'Webhook URL saved & persisted.' : 'Webhook URL cleared.');
    setTimeout(() => setWebhookStatusMsg(null), 2500);
    return true;
  };

  const handleClearWebhook = async () => {
    setWebhookDraft('');
    setWebhookErrorMsg(null);
    setWebhookStatusMsg(null);
    setWebhookTestResult(null);
    if (approvalWebhookUrl) {
      const err = await onUpdateWebhookUrl('');
      if (err) {
        setWebhookErrorMsg(err);
        return;
      }
      setWebhookStatusMsg('Webhook URL cleared.');
      setTimeout(() => setWebhookStatusMsg(null), 2500);
    }
  };

  const handleSendTestAlert = async () => {
    setWebhookErrorMsg(null);
    setWebhookStatusMsg(null);
    setWebhookTestResult(null);

    const trimmed = webhookDraft.trim();
    if (!trimmed) {
      setWebhookErrorMsg('Enter an Approval Webhook URL first.');
      return;
    }

    if (trimmed !== approvalWebhookUrl) {
      const err = await onUpdateWebhookUrl(trimmed);
      if (err) {
        setWebhookErrorMsg(err);
        return;
      }
    }

    setIsTestingWebhook(true);
    try {
      const outcome = await onTestWebhook();
      setWebhookTestResult(outcome);
    } finally {
      setIsTestingWebhook(false);
    }
  };

  const keySourceLabel =
    apiKeySource === 'env'
      ? 'Env Secret'
      : apiKeySource === 'custom'
        ? 'Custom Key'
        : 'Auto-Generated';

  const injEnabled = draft.enablePromptInjectionShield ?? true;
  const piiEnabled = draft.enablePiiRedaction ?? true;
  const activeShieldsCount = (injEnabled ? 1 : 0) + (piiEnabled ? 1 : 0);
  const latestAlert = recentWebhookAlerts[0] ?? null;

  return (
    <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl flex flex-col shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <SlidersHorizontal className="w-4 h-4 text-blue-400 shrink-0" />
          <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
            Policy Configuration
          </h3>
        </div>
        <span
          className={`text-xs font-mono whitespace-nowrap shrink-0 ${
            isDirty ? 'text-amber-300' : savedNotice ? 'text-emerald-300' : 'text-slate-500'
          }`}
        >
          {savedNotice ? 'Saved & active' : isDirty ? 'Unsaved changes' : 'Persisted'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="divide-y divide-slate-800/80">
        {/* Accordion 1: Budget & Velocity */}
        <div>
          <button
            type="button"
            aria-expanded={openSections.budget}
            onClick={() => toggleSection('budget')}
            className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-800/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-slate-800/40"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Gauge className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-100 truncate">
                Budget &amp; Velocity
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="font-mono text-[11px] text-slate-400 tabular-nums hidden sm:inline">
                ${draft.maxBudget.toFixed(0)} cap · {draft.maxCallsPerWindow}/{draft.windowSeconds}s
              </span>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                  openSections.budget ? 'rotate-180' : ''
                }`}
              />
            </div>
          </button>

          {openSections.budget && (
            <div className="px-5 pb-5 pt-2 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <label className="block space-y-1.5">
                  <span className="block text-xs font-medium text-slate-300">
                    Max Budget Cap ($)
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={numInputs.maxBudget}
                    onChange={(e) => handleNumericInputChange('maxBudget', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-300">Unspent Budget ($)</span>
                    {reservedBudget > 0 && (
                      <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                        ${computeAvailableBudget(draft, reservedBudget).toFixed(2)} avail
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max={draft.maxBudget}
                    value={numInputs.remainingBudget}
                    onChange={(e) => handleNumericInputChange('remainingBudget', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-300">Approval Threshold ($)</span>
                    <span className="text-[11px] text-slate-500">0 = off</span>
                  </div>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={numInputs.approvalThreshold}
                    onChange={(e) => handleNumericInputChange('approvalThreshold', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="block text-xs font-medium text-slate-300">
                    Max Calls / Window
                  </span>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    value={numInputs.maxCallsPerWindow}
                    onChange={(e) => handleNumericInputChange('maxCallsPerWindow', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="block text-xs font-medium text-slate-300">
                    Velocity Window (sec)
                  </span>
                  <input
                    type="number"
                    step="5"
                    min="5"
                    value={numInputs.windowSeconds}
                    onChange={(e) => handleNumericInputChange('windowSeconds', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="block text-xs font-medium text-slate-300">
                    Max Repeats (15s)
                  </span>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    value={numInputs.maxIdenticalRepeats}
                    onChange={(e) => handleNumericInputChange('maxIdenticalRepeats', e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-sm text-slate-100 tabular-nums focus:outline-none focus:border-blue-500"
                  />
                </label>
              </div>

              <div className="pt-4 border-t border-slate-800/70 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="space-y-0.5">
                    <span className="block text-xs font-medium text-slate-300">
                      High-Risk Keyword Action
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Behavior when tool or action matches a restricted keyword.
                    </span>
                  </div>
                  <div className="inline-flex items-center p-0.5 bg-[#0B0F17] border border-slate-800 rounded-lg shrink-0">
                    {(
                      [
                        { value: 'BLOCK', label: 'Block' },
                        { value: 'NEEDS_APPROVAL', label: 'Escrow' },
                      ] as Array<{ value: HighRiskBehavior; label: string }>
                    ).map((mode) => (
                      <button
                        key={mode.value}
                        type="button"
                        onClick={() => setDraft((prev) => ({ ...prev, highRiskBehavior: mode.value }))}
                        className={`min-h-[32px] px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                          draft.highRiskBehavior === mode.value
                            ? 'bg-slate-800 text-slate-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newPattern}
                    onChange={(e) => setNewPattern(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddPattern();
                      }
                    }}
                    placeholder="Add keyword (e.g. chmod, exec)"
                    className="flex-1 min-w-0 min-h-[38px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={handleAddPattern}
                    className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-lg border border-slate-700/80 transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {draft.highRiskPatterns.map((pattern) => (
                    <span
                      key={pattern}
                      className="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 bg-[#0B0F17] border border-slate-800 rounded-md text-xs font-mono text-slate-300"
                    >
                      <span>{pattern}</span>
                      <button
                        type="button"
                        onClick={() => handleRemovePattern(pattern)}
                        aria-label={`Remove pattern ${pattern}`}
                        className="min-w-[26px] min-h-[26px] inline-flex items-center justify-center rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer touch-manipulation"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {draft.highRiskPatterns.length === 0 && (
                    <span className="text-xs text-slate-500">
                      No restricted action keywords configured.
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Accordion 2: Security Shields: INJ-001 & PII-001 */}
        <div>
          <button
            type="button"
            aria-expanded={openSections.shields}
            onClick={() => toggleSection('shields')}
            className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-800/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-slate-800/40"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Shield className="w-4 h-4 text-cyan-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-100 truncate">
                Security Shields: INJ-001 &amp; PII-001
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  activeShieldsCount === 2 ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {activeShieldsCount}/2 Active
              </span>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                  openSections.shields ? 'rotate-180' : ''
                }`}
              />
            </div>
          </button>

          {openSections.shields && (
            <div className="px-5 pb-5 pt-2 space-y-3">
              <div className="flex items-center justify-between gap-4 py-2.5 border-b border-slate-800/60">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-[11px] font-semibold text-rose-300">
                      INJ-001
                    </span>
                    <span className="font-medium text-slate-200">
                      Prompt Injection &amp; Override Shield
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug">
                    Blocks tool names, descriptions, or parameters containing jailbreak or policy-bypass patterns.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={injEnabled}
                  aria-label="Toggle Prompt Injection & Override Shield"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      enablePromptInjectionShield: !injEnabled,
                    }))
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-manipulation ${
                    injEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                      injEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 pt-1">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-[11px] font-semibold text-amber-300">
                      PII-001
                    </span>
                    <span className="font-medium text-slate-200">
                      PII &amp; Secret Leak Redaction
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug">
                    Auto-masks API keys (sk-, AIza, Bearer), credit cards, and SSNs before logging.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={piiEnabled}
                  aria-label="Toggle PII & Secret Leak Redaction"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      enablePiiRedaction: !piiEnabled,
                    }))
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-manipulation ${
                    piiEnabled ? 'bg-emerald-500' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                      piiEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Policy Error & Apply Bar */}
        {(policyError || isDirty || savedNotice) && (
          <div className="px-5 py-3.5 bg-[#0E131D]/70 space-y-2.5">
            {policyError && (
              <div className="flex items-start gap-1.5 text-xs text-rose-400 font-mono">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{policyError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                {savedNotice ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Policy applied &amp; persisted</span>
                  </span>
                ) : (
                  <span className="text-amber-300">Unsaved policy edits</span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isDirty && (
                  <button
                    type="button"
                    onClick={handleDiscardEdits}
                    disabled={isSaving}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-slate-100 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Discard</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={isSaving || !isDirty}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 touch-manipulation"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isSaving ? 'Applying...' : 'Apply Policy'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </form>

      {/* Accordion 3: Webhooks & Alerts (and API Key Auth) */}
      <div className="border-t border-slate-800/80">
        <button
          type="button"
          aria-expanded={openSections.webhooks}
          onClick={() => toggleSection('webhooks')}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-800/30 transition-colors cursor-pointer focus-visible:outline-none focus-visible:bg-slate-800/40"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Bell className="w-4 h-4 text-blue-400 shrink-0" />
            <span className="text-xs font-semibold text-slate-100 truncate">
              Webhooks &amp; Alerts
            </span>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span
              className={`font-mono text-[11px] tabular-nums ${
                latestAlert
                  ? latestAlert.ok
                    ? 'text-emerald-300'
                    : 'text-rose-300'
                  : approvalWebhookUrl
                    ? 'text-emerald-300'
                    : 'text-slate-500'
              }`}
            >
              {latestAlert
                ? latestAlert.ok
                  ? 'Delivered'
                  : 'Alert Failed'
                : approvalWebhookUrl
                  ? 'Webhook Armed'
                  : `Key ${apiKeyMasked}`}
            </span>
            <ChevronDown
              className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                openSections.webhooks ? 'rotate-180' : ''
              }`}
            />
          </div>
        </button>

        {openSections.webhooks && (
          <div className="px-5 pb-5 pt-2 space-y-5 bg-[#0E131D]/40">
            {/* Real-Time Approval Alert Webhook Section */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label htmlFor="approval-webhook-url" className="text-xs font-medium text-slate-200">
                    Alert Webhook URL
                  </label>
                  {webhookSource === 'env' && (
                    <span className="font-mono text-[11px] text-slate-400">(Env Secret)</span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  POST on NEEDS_APPROVAL / BLOCK
                </span>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <input
                  id="approval-webhook-url"
                  type="url"
                  value={webhookDraft}
                  onChange={(e) => {
                    setWebhookDraft(e.target.value);
                    setWebhookErrorMsg(null);
                    setWebhookTestResult(null);
                  }}
                  placeholder="https://hooks.example.com/agentpulse-alerts"
                  className="flex-1 min-w-0 min-h-[38px] px-3 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
                />

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {isWebhookDirty && (
                    <button
                      type="button"
                      onClick={() => void handleSaveWebhook()}
                      disabled={isSaving || isTestingWebhook}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save URL</span>
                    </button>
                  )}
                  {(webhookDraft.trim() || approvalWebhookUrl) && (
                    <button
                      type="button"
                      onClick={() => void handleClearWebhook()}
                      disabled={isSaving || isTestingWebhook}
                      className="inline-flex items-center justify-center gap-1 min-h-[38px] px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-slate-100 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 touch-manipulation"
                      title="Clear configured webhook URL"
                    >
                      <X className="w-3.5 h-3.5 text-slate-400" />
                      <span>Clear</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSendTestAlert()}
                    disabled={
                      isSaving || isTestingWebhook || (!webhookDraft.trim() && !approvalWebhookUrl)
                    }
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 disabled:opacity-50 text-slate-200 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                  >
                    {isTestingWebhook ? (
                      <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5 text-blue-400" />
                    )}
                    <span>{isTestingWebhook ? 'Sending...' : 'Test Alert'}</span>
                  </button>
                </div>
              </div>

              <div className="text-[11px] leading-relaxed">
                {webhookErrorMsg ? (
                  <div className="flex items-start gap-1.5 text-rose-400 font-mono">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{webhookErrorMsg}</span>
                  </div>
                ) : webhookTestResult ? (
                  <div
                    className={`flex items-start gap-1.5 font-mono ${
                      webhookTestResult.ok ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {webhookTestResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    )}
                    <span>{webhookTestResult.message}</span>
                  </div>
                ) : webhookStatusMsg ? (
                  <div className="flex items-start gap-1.5 text-emerald-400 font-mono">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{webhookStatusMsg}</span>
                  </div>
                ) : (
                  <span className="text-slate-400">
                    Fires an async JSON alert to Slack, PagerDuty, or HTTP whenever an action triggers{' '}
                    <span className="font-mono text-amber-300">NEEDS_APPROVAL</span> or{' '}
                    <span className="font-mono text-rose-300">BLOCK</span>.
                  </span>
                )}
              </div>
            </div>

            {/* External Agent API Key Security Section */}
            <div
              id="agentpulse-api-key-section"
              className="pt-4 border-t border-slate-800/70 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <KeyRound className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-xs font-medium text-slate-200">AgentPulse API Key</span>
                  <span className="font-mono text-[11px] text-slate-400">({keySourceLabel})</span>
                </div>
                <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                  {apiKeyMasked}
                </span>
              </div>

              {sessionApiKey && (
                <div className="p-3 bg-emerald-950/25 border border-emerald-500/35 rounded-lg space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-emerald-200">
                      Session Key Ready — copy now (hidden after reload)
                    </span>
                    <button
                      type="button"
                      onClick={onDismissSessionKey}
                      className="text-slate-400 hover:text-slate-200 cursor-pointer"
                      aria-label="Dismiss session key notice"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[160px]">
                      <input
                        type={showSessionKey ? 'text' : 'password'}
                        readOnly
                        value={sessionApiKey}
                        aria-label="Newly generated AgentPulse API key"
                        className="w-full min-h-[36px] pl-2.5 pr-8 py-1 bg-[#0B0F17] border border-emerald-500/30 rounded-md font-mono text-xs text-emerald-100 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSessionKey((p) => !p)}
                        aria-label={showSessionKey ? 'Hide session API key' : 'Show session API key'}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {showSessionKey ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopySessionKey()}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                    >
                      {copiedKey ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      <span>{copiedKey ? 'Copied' : 'Copy Key'}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <input
                    id="agentpulse-custom-api-key"
                    type={showKeyInput ? 'text' : 'password'}
                    value={keyDraft}
                    onChange={(e) => {
                      setKeyDraft(e.target.value);
                      setKeyErrorMsg(null);
                    }}
                    placeholder="Set custom API key (8–128 chars)"
                    aria-label="Custom AgentPulse API Key"
                    className="w-full min-h-[38px] pl-3 pr-10 py-1.5 bg-[#0B0F17] border border-slate-800 rounded-lg font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKeyInput((prev) => !prev)}
                    aria-label={showKeyInput ? 'Hide API key input' : 'Show API key input'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    {showKeyInput ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {keyDraft.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleSaveKey()}
                      disabled={isSaving}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Key</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRotateKey()}
                    disabled={isSaving}
                    className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-slate-200 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 touch-manipulation"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                    <span>Rotate Key</span>
                  </button>
                </div>
              </div>

              <div className="text-[11px] leading-relaxed">
                {keyErrorMsg ? (
                  <div className="flex items-start gap-1.5 text-rose-400 font-mono">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{keyErrorMsg}</span>
                  </div>
                ) : keyStatusMsg ? (
                  <div className="flex items-start gap-1.5 text-emerald-400 font-mono">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{keyStatusMsg}</span>
                  </div>
                ) : (
                  <span className="text-slate-400">
                    Used via <span className="font-mono text-slate-300">Authorization: Bearer</span> on{' '}
                    <span className="font-mono text-slate-300">POST /api/v1/guardrails/evaluate</span>
                    {demoKeyEnabled ? (
                      <>
                        {' '}
                        (demo key:{' '}
                        <span className="font-mono text-slate-300">ap_live_demo_001</span>).
                      </>
                    ) : (
                      '.'
                    )}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
