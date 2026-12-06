import { CheckCircle2, Clock, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import type { AuditStatus, DecisionType, RiskFlag } from '../shared/guardrailEngine';

interface StatusBadgeProps {
  status: AuditStatus | DecisionType;
  size?: 'sm' | 'md';
}

export function StatusIndicator({ status, size = 'sm' }: StatusBadgeProps) {
  const padding = size === 'md' ? 'px-2.5 py-1 text-xs' : 'px-2 py-0.5 text-[11px]';

  switch (status) {
    case 'ALLOW':
      return (
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold tracking-tight rounded border border-emerald-500/40 bg-emerald-500/12 text-emerald-300 whitespace-nowrap shrink-0 ${padding}`}
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>ALLOW</span>
        </span>
      );
    case 'APPROVED':
      return (
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold tracking-tight rounded border border-teal-400/40 bg-teal-500/15 text-teal-200 whitespace-nowrap shrink-0 ${padding}`}
        >
          <ShieldCheck className="w-3.5 h-3.5 text-teal-300 shrink-0" />
          <span>APPROVED</span>
        </span>
      );
    case 'NEEDS_APPROVAL':
      return (
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold tracking-tight rounded border border-amber-500/45 bg-amber-500/12 text-amber-200 whitespace-nowrap shrink-0 ${padding}`}
        >
          <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>NEEDS_APPROVAL</span>
        </span>
      );
    case 'BLOCK':
      return (
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold tracking-tight rounded border border-rose-500/45 bg-rose-500/14 text-rose-200 whitespace-nowrap shrink-0 ${padding}`}
        >
          <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span>BLOCK</span>
        </span>
      );
    case 'REJECTED':
      return (
        <span
          className={`inline-flex items-center gap-1.5 font-mono font-semibold tracking-tight rounded border border-red-400/40 bg-red-950/60 text-red-200 whitespace-nowrap shrink-0 ${padding}`}
        >
          <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          <span>REJECTED</span>
        </span>
      );
  }
}

export function RiskLevelText({ riskFlag }: { riskFlag: RiskFlag }) {
  const tone =
    riskFlag === 'critical'
      ? 'text-rose-400 font-semibold'
      : riskFlag === 'high'
        ? 'text-orange-300 font-medium'
        : riskFlag === 'medium'
          ? 'text-amber-300'
          : 'text-slate-400';

  return <span className={`font-mono text-xs ${tone}`}>{riskFlag}</span>;
}
