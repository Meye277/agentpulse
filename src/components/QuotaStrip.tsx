import { ArrowUpRight, Lock, ShieldCheck, Wallet } from 'lucide-react';
import {
  computeAvailableBudget,
  computeDeductedBudget,
  type GovernanceMetrics,
  type GuardrailPolicy,
} from '../shared/guardrailEngine';

interface QuotaStripProps {
  policy: GuardrailPolicy;
  reservedBudget: number;
  callsInWindow: number;
  pendingCount: number;
  governanceMetrics?: GovernanceMetrics;
  onOpenApprovals: () => void;
}

export function QuotaStrip({
  policy,
  reservedBudget,
  callsInWindow,
  pendingCount,
  governanceMetrics,
  onOpenApprovals,
}: QuotaStripProps) {
  const deducted = computeDeductedBudget(policy);
  const availableBudget = computeAvailableBudget(policy, reservedBudget);

  const availablePct =
    policy.maxBudget > 0
      ? Math.max(0, Math.min(100, (availableBudget / policy.maxBudget) * 100))
      : 0;
  const reservedPct =
    policy.maxBudget > 0
      ? Math.max(0, Math.min(100 - availablePct, (reservedBudget / policy.maxBudget) * 100))
      : 0;

  const savedSpend = governanceMetrics?.savedSpend ?? 0;
  const autoBlockedCount = governanceMetrics?.autoBlockedCount ?? 0;
  const rejectedCount = governanceMetrics?.rejectedCount ?? 0;
  const blockedInjectionCount = governanceMetrics?.blockedInjectionCount ?? 0;
  const piiSanitizedCount = governanceMetrics?.piiSanitizedCount ?? 0;
  const totalPrevented = autoBlockedCount + rejectedCount;

  return (
    <section aria-label="Executive Runtime Metrics">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* 1. Available Budget (Emerald Accent + Progress Bar) */}
        <div className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 hover:border-emerald-500/35 transition-colors rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-300 truncate">
              <Wallet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">Available Budget</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0 hidden sm:inline">
              Cap ${policy.maxBudget.toFixed(0)}
            </span>
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-xl sm:text-2xl font-semibold tracking-tight text-emerald-300 tabular-nums">
                ${availableBudget.toFixed(2)}
              </span>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0 hidden sm:inline">
                ${deducted.toFixed(2)} spent
              </span>
            </div>

            <div className="h-1.5 w-full bg-slate-800/90 rounded-full overflow-hidden flex">
              <div
                className="h-full bg-emerald-500 transition-all duration-150"
                style={{ width: `${availablePct}%` }}
              />
              {reservedPct > 0 && (
                <div
                  className="h-full bg-amber-400/75 transition-all duration-150"
                  style={{ width: `${reservedPct}%` }}
                  title={`$${reservedBudget.toFixed(2)} reserved in escrow`}
                />
              )}
            </div>
          </div>

          <div className="text-[11px] text-slate-400 font-mono tabular-nums truncate">
            {callsInWindow}/{policy.maxCallsPerWindow} calls · {policy.windowSeconds}s window
          </div>
        </div>

        {/* 2. Reserved Escrow (Amber Accent) */}
        <div className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 hover:border-amber-500/35 transition-colors rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-300 truncate">
              <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">Reserved Escrow</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0 hidden sm:inline">
              {policy.approvalThreshold > 0 ? `$${policy.approvalThreshold.toFixed(0)}+ gate` : 'Gate off'}
            </span>
          </div>

          <div className="font-mono text-xl sm:text-2xl font-semibold tracking-tight tabular-nums text-amber-300">
            ${reservedBudget.toFixed(2)}
          </div>

          <div className="text-[11px] text-slate-400 truncate">
            {reservedBudget > 0
              ? 'Held in pending approval escrow'
              : 'No funds held in escrow'}
          </div>
        </div>

        {/* 3. Spend Saved (Cyan/Blue Accent) */}
        <div className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 hover:border-cyan-500/35 transition-colors rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-300 truncate">
              <ShieldCheck className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="truncate">Spend Saved</span>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0 hidden sm:inline">
              {totalPrevented} stopped
            </span>
          </div>

          <div className="font-mono text-xl sm:text-2xl font-semibold tracking-tight tabular-nums text-cyan-300">
            ${savedSpend.toFixed(2)}
          </div>

          <div className="text-[11px] text-slate-400 truncate font-mono tabular-nums">
            {totalPrevented === 0 && blockedInjectionCount === 0 && piiSanitizedCount === 0
              ? 'Blocked & rejected spend'
              : `${autoBlockedCount} blocked · ${rejectedCount} rejected${
                  blockedInjectionCount > 0 ? ` · ${blockedInjectionCount} INJ` : ''
                }`}
          </div>
        </div>

        {/* 4. Pending Approvals (Clickable Card -> Approvals Tab) */}
        <button
          type="button"
          onClick={onOpenApprovals}
          className="group text-left bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 hover:border-blue-500/50 hover:bg-[#151D2B]/90 transition-all duration-150 rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 touch-manipulation"
        >
          <div className="flex items-center justify-between gap-2 text-xs w-full">
            <span className="font-medium text-slate-300 group-hover:text-slate-100 truncate transition-colors">
              Pending Approvals
            </span>
            <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-blue-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform shrink-0" />
          </div>

          <div
            className={`font-mono text-xl sm:text-2xl font-semibold tracking-tight tabular-nums ${
              pendingCount > 0 ? 'text-amber-300' : 'text-slate-100'
            }`}
          >
            {pendingCount}
          </div>

          <div className="text-[11px] text-slate-400 group-hover:text-blue-300 transition-colors truncate w-full">
            {pendingCount > 0
              ? `Open queue (${pendingCount} awaiting review)`
              : 'All clear · Open queue'}
          </div>
        </button>
      </div>
    </section>
  );
}

interface CompactQuotaBarProps {
  policy: GuardrailPolicy;
  reservedBudget: number;
  callsInWindow: number;
  pendingCount: number;
  savedSpend: number;
  webhookConfigured: boolean;
  onOpenApprovals: () => void;
  onConfigureWebhook: () => void;
}

export function CompactQuotaBar({
  policy,
  reservedBudget,
  callsInWindow,
  pendingCount,
  savedSpend,
  webhookConfigured,
  onOpenApprovals,
  onConfigureWebhook,
}: CompactQuotaBarProps) {
  const availableBudget = computeAvailableBudget(policy, reservedBudget);

  return (
    <section
      aria-label="Live Runtime Guardrail Summary"
      className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.03)]"
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono tabular-nums">
        <div className="flex items-center gap-1.5">
          <span className="text-slate-500 font-sans">Available</span>
          <span className="text-emerald-300 font-semibold">${availableBudget.toFixed(2)}</span>
          <span className="text-slate-500">/ ${policy.maxBudget.toFixed(0)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-slate-500 font-sans">Reserved</span>
          <span className={reservedBudget > 0 ? 'text-amber-300 font-semibold' : 'text-slate-400'}>
            ${reservedBudget.toFixed(2)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-slate-500 font-sans">Velocity</span>
          <span className="text-slate-200">
            {callsInWindow}/{policy.maxCallsPerWindow}
          </span>
          <span className="text-slate-500">({policy.windowSeconds}s)</span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-slate-500 font-sans">Saved</span>
          <span className={savedSpend > 0 ? 'text-cyan-300 font-semibold' : 'text-slate-300'}>
            ${savedSpend.toFixed(2)}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={onOpenApprovals}
          className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
            pendingCount > 0
              ? 'text-amber-300 hover:text-amber-200'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <span>
            {pendingCount > 0 ? `${pendingCount} Pending` : '0 Pending'}
          </span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
        <span aria-hidden="true" className="text-slate-700">
          ·
        </span>
        <button
          type="button"
          onClick={onConfigureWebhook}
          className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors cursor-pointer whitespace-nowrap"
        >
          <span>{webhookConfigured ? 'Webhook Armed' : 'Configure Alerts'}</span>
        </button>
      </div>
    </section>
  );
}
