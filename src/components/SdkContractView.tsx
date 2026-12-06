import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Play,
  Terminal,
} from 'lucide-react';
import type { GuardrailRuntimeState } from '../shared/guardrailEngine';
import type { ConsoleTab } from './TopNav';

interface SdkContractViewProps {
  apiKeyMasked: string;
  sessionApiKey: string | null;
  demoKeyEnabled?: boolean;
  onLiveEvaluated: (nextState: GuardrailRuntimeState & { callsInWindow: number }) => void;
  onNavigateTab?: (tab: ConsoleTab) => void;
  onManageApiKey?: () => void;
}

const REQUEST_SCHEMA_JSON = `{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "AgentPulseEvaluateRequest",
  "type": "object",
  "required": ["agentId", "actionName", "targetTool", "estimatedAmount", "riskFlag"],
  "properties": {
    "agentId": { "type": "string", "example": "agent_billing_04" },
    "actionName": { "type": "string", "example": "issue_vendor_payout" },
    "targetTool": { "type": "string", "example": "mercury_ach_api" },
    "estimatedAmount": { "type": "number", "minimum": 0, "example": 45.0 },
    "riskFlag": { "type": "string", "enum": ["low", "medium", "high", "critical"] },
    "description": { "type": "string", "example": "Issue verified invoice payout." },
    "parameters": { "type": "object", "additionalProperties": true }
  }
}`;

const RESPONSE_SCHEMA_JSON = `{
  "evaluation": {
    "evaluationId": "eval_k8x9m2a1",
    "timestamp": "2026-12-04T22:55:10.142Z",
    "decision": "ALLOW | NEEDS_APPROVAL | BLOCK",
    "ruleCode": "ALW-001 | INJ-001 | PII-001 | APR-001 | APR-002 | BUD-001 | VEL-001 | LOOP-002 | RISK-001",
    "reason": "Human-readable policy evaluation explanation.",
    "matchedPatterns": [],
    "piiSanitized": false,
    "quotaImpact": {
      "budgetBefore": 114.00,
      "budgetAfter": 113.85,
      "budgetDeducted": 0.15,
      "reservedBudgetBefore": 70.50,
      "reservedBudgetAfter": 70.50,
      "budgetReserved": 0,
      "callsInWindowBefore": 0,
      "callsInWindowAfter": 1,
      "maxCallsPerWindow": 15,
      "identicalRepeatsInBurst": 1
    },
    "approvalId": "apr_9104 (present when decision == NEEDS_APPROVAL)",
    "latencyMs": 0.42
  }
}`;

export function SdkContractView({
  apiKeyMasked,
  sessionApiKey,
  demoKeyEnabled = true,
  onLiveEvaluated,
  onNavigateTab,
  onManageApiKey,
}: SdkContractViewProps) {
  const [quickstartLang, setQuickstartLang] = useState<'typescript' | 'curl' | 'python'>('typescript');
  const [langTab, setLangTab] = useState<'typescript' | 'python' | 'curl'>('typescript');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [probeKey, setProbeKey] = useState<string>(sessionApiKey ?? '');
  const [showProbeKey, setShowProbeKey] = useState(false);
  const [liveOutput, setLiveOutput] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<number | null>(null);
  const [liveEndpointMode, setLiveEndpointMode] = useState<'external' | 'console' | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  useEffect(() => {
    if (sessionApiKey) {
      setProbeKey(sessionApiKey);
    }
  }, [sessionApiKey]);

  const displayKey = sessionApiKey || (demoKeyEnabled ? 'ap_live_demo_001' : '<YOUR_AGENTPULSE_API_KEY>');
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-agentpulse-host';

  const tsSnippet = `// Drop-in zero-dependency wrapper (src/sdk/agentpulse.ts)
import { createAgentPulseClient, guardTool } from "./src/sdk/agentpulse";

const pulse = createAgentPulseClient({
  baseUrl: "${origin}",
  apiKey: process.env.AGENTPULSE_API_KEY ?? "${displayKey}",
});

// 1. Wrap any async function in 3 lines with automatic pre-execution checks
const safeVendorPayout = guardTool(
  pulse,
  {
    agentId: "agent_billing_04",
    actionName: "issue_vendor_payout",
    targetTool: "mercury_ach_api",
    estimatedAmount: (amount: number) => amount,
    riskFlag: "medium",
  },
  async (amount: number, vendorId: string) => {
    // Only runs when AgentPulse returns ALLOW
    return { paid: amount, vendorId };
  }
);

// 2. Or wrap an AI SDK tool execute handler directly:
// const payoutTool = tool({
//   description: "Issue vendor ACH payout",
//   parameters: z.object({ amount: z.number(), vendorId: z.string() }),
//   execute: guardTool(pulse, {
//     actionName: "issue_vendor_payout",
//     targetTool: "mercury_ach_api",
//     estimatedAmount: ({ amount }) => amount,
//   }, async ({ amount, vendorId }) => mercuryAch.transfer(vendorId, amount)),
// });`;

  const pySnippet = `# Pre-execution guardrail check for Python autonomous agents
import os
import requests
from typing import Any, Callable, Dict, TypeVar

T = TypeVar("T")
AGENTPULSE_URL = "${origin}/api/v1/guardrails/evaluate"
AGENTPULSE_API_KEY = os.environ.get("AGENTPULSE_API_KEY", "${displayKey}")


class GuardrailBlockedError(RuntimeError):
    pass


class GuardrailApprovalRequired(RuntimeError):
    def __init__(self, approval_id: str, reason: str):
        super().__init__(f"Approval required ({approval_id}): {reason}")
        self.approval_id = approval_id


def execute_with_guardrail(
    agent_id: str,
    action_name: str,
    target_tool: str,
    estimated_amount: float,
    risk_flag: str,
    parameters: Dict[str, Any],
    executor: Callable[[], T],
) -> T:
    resp = requests.post(
        AGENTPULSE_URL,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {AGENTPULSE_API_KEY}",
        },
        json={
            "agentId": agent_id,
            "actionName": action_name,
            "targetTool": target_tool,
            "estimatedAmount": estimated_amount,
            "riskFlag": risk_flag,
            "parameters": parameters,
        },
        timeout=5.0,
    )
    resp.raise_for_status()
    evaluation = resp.json()["evaluation"]

    decision = evaluation["decision"]
    if decision == "BLOCK":
        raise GuardrailBlockedError(f"[{evaluation['ruleCode']}] {evaluation['reason']}")
    if decision == "NEEDS_APPROVAL":
        raise GuardrailApprovalRequired(evaluation["approvalId"], evaluation["reason"])

    return executor()`;

  const curlSnippet = `curl -sS -X POST "${origin}/api/v1/guardrails/evaluate" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${displayKey}" \\
  -d '{
    "agentId": "agent_billing_04",
    "actionName": "search_customer_invoices",
    "targetTool": "stripe_read_api",
    "estimatedAmount": 0.25,
    "riskFlag": "low",
    "parameters": { "customerId": "cus_98123" }
  }'`;

  const quickstartCurl = `curl -sS -X POST "${origin}/api/v1/guardrails/evaluate" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer ${displayKey}" \\
  -d '{
    "agentId": "agent_billing_04",
    "actionName": "issue_vendor_payout",
    "targetTool": "mercury_ach_api",
    "estimatedAmount": 12.50,
    "riskFlag": "low"
  }'`;

  const quickstartTs = `import { createAgentPulseClient, guardTool } from "./src/sdk/agentpulse";

const pulse = createAgentPulseClient({ baseUrl: "${origin}", apiKey: "${displayKey}" });
const safePayout = guardTool(pulse, { actionName: "issue_vendor_payout", targetTool: "mercury_ach_api", estimatedAmount: (amt: number) => amt }, executePayout);
await safePayout(12.50);`;

  const quickstartPy = `import os, requests

res = requests.post(
    "${origin}/api/v1/guardrails/evaluate",
    headers={"Authorization": f"Bearer {os.getenv('AGENTPULSE_API_KEY', '${displayKey}')}"},
    json={
        "agentId": "agent_billing_04",
        "actionName": "issue_vendor_payout",
        "targetTool": "mercury_ach_api",
        "estimatedAmount": 12.50,
        "riskFlag": "low",
    },
    timeout=5,
)
evaluation = res.json()["evaluation"]
if evaluation["decision"] != "ALLOW":
    raise RuntimeError(f"{evaluation['decision']} [{evaluation['ruleCode']}]: {evaluation['reason']}")`;

  const activeQuickstart =
    quickstartLang === 'curl'
      ? quickstartCurl
      : quickstartLang === 'typescript'
        ? quickstartTs
        : quickstartPy;

  const activeSnippet =
    langTab === 'typescript' ? tsSnippet : langTab === 'python' ? pySnippet : curlSnippet;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleLiveTest = async (mode: 'external' | 'console') => {
    setIsTesting(true);
    setLiveEndpointMode(mode);
    try {
      const endpoint =
        mode === 'external' ? '/api/v1/guardrails/evaluate' : '/api/v1/console/evaluate';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (mode === 'external' && probeKey.trim()) {
        headers.Authorization = `Bearer ${probeKey.trim()}`;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          agentId: 'sdk_contract_probe',
          actionName: 'search_customer_invoices',
          targetTool: 'stripe_read_api',
          estimatedAmount: 0.25,
          riskFlag: 'low',
          parameters: { customerId: 'cus_98123' },
        }),
      });
      setLiveStatus(res.status);
      const data = await res.json();
      setLiveOutput(JSON.stringify(data.evaluation ?? data, null, 2));
      if (data.state) {
        onLiveEvaluated(data.state);
      }
    } catch (err) {
      setLiveStatus(null);
      setLiveOutput(
        JSON.stringify(
          { error: err instanceof Error ? err.message : 'Request failed' },
          null,
          2
        )
      );
    } finally {
      setIsTesting(false);
    }
  };

  const handleJumpToKey = () => {
    if (onManageApiKey) {
      onManageApiKey();
    } else if (onNavigateTab) {
      onNavigateTab('console');
    }
  };

  return (
    <div className="space-y-6">
      {/* 60-Second Developer Quickstart */}
      <section
        aria-labelledby="sdk-quickstart-heading"
        className="bg-[#111722]/80 backdrop-blur-md border border-blue-500/35 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] min-w-0"
      >
        <div className="px-5 py-4 border-b border-slate-800/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-blue-400 shrink-0" />
              <h2
                id="sdk-quickstart-heading"
                className="font-display text-sm font-semibold text-slate-100"
              >
                60-Second Integration Quickstart
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Send any proposed tool call to{' '}
              <span className="font-mono text-slate-300">POST /api/v1/guardrails/evaluate</span>{' '}
              before executing it.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div
              role="tablist"
              aria-label="Quickstart language"
              className="inline-flex items-center p-0.5 bg-[#0B0F17] border border-slate-800 rounded-md"
            >
              {(
                [
                  { id: 'typescript', label: 'TypeScript SDK' },
                  { id: 'curl', label: 'cURL' },
                  { id: 'python', label: 'Python' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={quickstartLang === tab.id}
                  onClick={() => setQuickstartLang(tab.id)}
                  className={`min-h-[34px] px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                    quickstartLang === tab.id
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void copyText('quickstart', activeQuickstart)}
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 touch-manipulation"
            >
              {copiedKey === 'quickstart' ? (
                <Check className="w-3.5 h-3.5 text-white shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-blue-100 shrink-0" />
              )}
              <span>{copiedKey === 'quickstart' ? 'Copied!' : 'Copy Snippet'}</span>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
            <div className="px-3 py-2.5 bg-[#0B0F17] border border-slate-800/90 rounded-md flex items-center justify-between gap-2 min-w-0">
              <span className="text-slate-300 truncate">
                <span className="font-mono text-slate-500 mr-1.5">1.</span>
                Auth:{' '}
                <span className="font-mono text-slate-200">
                  {sessionApiKey ? 'Session key injected' : apiKeyMasked}
                </span>
              </span>
              {!sessionApiKey && (onManageApiKey || onNavigateTab) && (
                <button
                  type="button"
                  onClick={handleJumpToKey}
                  className="inline-flex items-center gap-0.5 text-blue-400 hover:text-blue-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  <span>Manage key</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="px-3 py-2.5 bg-[#0B0F17] border border-slate-800/90 rounded-md text-slate-300 truncate">
              <span className="font-mono text-slate-500 mr-1.5">2.</span>
              Send <span className="font-mono text-slate-200">actionName</span>,{' '}
              <span className="font-mono text-slate-200">estimatedAmount</span>,{' '}
              <span className="font-mono text-slate-200">riskFlag</span>
            </div>
            <div className="px-3 py-2.5 bg-[#0B0F17] border border-slate-800/90 rounded-md text-slate-300 truncate">
              <span className="font-mono text-slate-500 mr-1.5">3.</span>
              Run tool only when decision is{' '}
              <span className="font-mono font-semibold text-emerald-300">ALLOW</span>
            </div>
          </div>

          <pre className="p-4 bg-[#0B0F17] border border-slate-800 rounded-md font-mono text-xs text-slate-100 overflow-x-auto leading-relaxed">
            {activeQuickstart}
          </pre>
        </div>
      </section>

      {/* Endpoints Reference & Live API Probe */}
      <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] min-w-0">
        <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Code2 className="w-4 h-4 text-blue-400 shrink-0" />
            <h2 className="font-display text-sm font-semibold text-slate-100 truncate">
              Guardrail HTTP Contract &amp; Live Probe
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleLiveTest('external')}
              disabled={isTesting}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{isTesting ? 'Calling Endpoint...' : 'Probe External API'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLiveTest('console')}
              disabled={isTesting}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 disabled:opacity-50 text-slate-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
            >
              <span>Probe via Console</span>
            </button>
          </div>
        </div>

        <div className="px-4 sm:px-5 pt-4 flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="flex items-center gap-2 text-xs text-slate-300 shrink-0">
            <KeyRound className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Probe Bearer Key:</span>
          </div>
          <div className="relative flex-1 min-w-0">
            <input
              type={showProbeKey ? 'text' : 'password'}
              value={probeKey}
              onChange={(e) => setProbeKey(e.target.value)}
              placeholder={`Active key ${apiKeyMasked} (paste key, use demo key, or leave blank for HTTP 401)`}
              aria-label="API Key for External Probe"
              className="w-full min-h-[40px] pl-3 pr-10 py-1.5 bg-[#0B0F17] border border-slate-700/90 rounded-md font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={() => setShowProbeKey((p) => !p)}
              aria-label={showProbeKey ? 'Hide probe API key' : 'Show probe API key'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {showProbeKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          {demoKeyEnabled && (
            <button
              type="button"
              onClick={() => setProbeKey('ap_live_demo_001')}
              className="min-h-[40px] px-3 py-1.5 bg-[#0B0F17] hover:bg-slate-800 border border-slate-700/80 rounded-md font-mono text-[11px] text-slate-300 hover:text-slate-100 transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
            >
              Use ap_live_demo_001
            </button>
          )}
        </div>

        <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="min-w-0 break-all">
              <span className="text-emerald-400 font-semibold mr-2">POST</span>
              <span className="text-slate-200">/api/v1/guardrails/evaluate</span>
            </div>
            <span className="text-amber-300/90 font-sans shrink-0">Bearer / x-api-key required</span>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="min-w-0 break-all">
              <span className="text-blue-400 font-semibold mr-2">GET</span>
              <span className="text-slate-200">/api/health</span>
            </div>
            <span className="text-slate-500 font-sans shrink-0">Liveness &amp; persistence</span>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="min-w-0 break-all">
              <span className="text-amber-300 font-semibold mr-2">PUT</span>
              <span className="text-slate-200">/api/v1/guardrails/policy</span>
            </div>
            <span className="text-slate-500 font-sans shrink-0">Update runtime limits</span>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2">
            <div className="min-w-0 break-all">
              <span className="text-emerald-400 font-semibold mr-2">POST</span>
              <span className="text-slate-200">/api/v1/guardrails/approvals/:id/resolve</span>
            </div>
            <span className="text-slate-500 font-sans shrink-0">Approve or reject</span>
          </div>
        </div>

        {liveOutput && (
          <div className="px-4 sm:px-5 pb-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-300">
                Live HTTP {liveStatus ?? 200} Response{' '}
                <span className="font-mono text-slate-500">
                  (
                  {liveEndpointMode === 'external'
                    ? '/api/v1/guardrails/evaluate'
                    : '/api/v1/console/evaluate'}
                  )
                </span>
              </span>
              {liveStatus === 401 ? (
                <span className="text-amber-300">
                  Expected without valid key — paste or rotate key to verify HTTP 200.
                </span>
              ) : liveStatus === 200 ? (
                <span className="text-emerald-300">
                  Evaluated &amp; recorded in Audit Log.
                </span>
              ) : null}
            </div>
            <pre
              className={`p-3.5 bg-[#0B0F17] border rounded-md font-mono text-xs overflow-x-auto ${
                liveStatus && liveStatus >= 400
                  ? 'border-amber-500/35 text-amber-200'
                  : 'border-emerald-500/30 text-emerald-200'
              }`}
            >
              {liveOutput}
            </pre>
          </div>
        )}
      </section>

      {/* Drop-In Production Wrapper Helpers */}
      <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl min-w-0 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4 min-w-0">
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Drop-In Production Wrapper Helpers
            </h3>
            <div className="inline-flex items-center p-0.5 bg-[#0B0F17] border border-slate-800 rounded-md">
              {(
                [
                  { id: 'typescript', label: 'TypeScript' },
                  { id: 'python', label: 'Python' },
                  { id: 'curl', label: 'cURL' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLangTab(tab.id)}
                  className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                    langTab === tab.id
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void copyText('sdk', activeSnippet)}
            className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-md text-xs text-slate-200 cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
          >
            {copiedKey === 'sdk' ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{copiedKey === 'sdk' ? 'Copied Snippet' : 'Copy Snippet'}</span>
          </button>
        </div>

        <pre className="p-4 sm:p-5 bg-[#0B0F17]/70 font-mono text-xs text-slate-200 overflow-x-auto leading-relaxed rounded-b-lg">
          {activeSnippet}
        </pre>
      </section>

      {/* Request & Response Schemas */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl flex flex-col min-w-0">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between gap-3">
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Request Payload Schema
            </h3>
            <button
              type="button"
              onClick={() => void copyText('req', REQUEST_SCHEMA_JSON)}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
            >
              {copiedKey === 'req' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === 'req' ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="p-4 sm:p-5 font-mono text-xs text-slate-300 overflow-x-auto leading-relaxed">
            {REQUEST_SCHEMA_JSON}
          </pre>
        </div>

        <div className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl flex flex-col min-w-0">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex items-center justify-between gap-3">
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Decision Response Schema
            </h3>
            <button
              type="button"
              onClick={() => void copyText('res', RESPONSE_SCHEMA_JSON)}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
            >
              {copiedKey === 'res' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === 'res' ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="p-4 sm:p-5 font-mono text-xs text-slate-300 overflow-x-auto leading-relaxed">
            {RESPONSE_SCHEMA_JSON}
          </pre>
        </div>
      </section>
    </div>
  );
}
