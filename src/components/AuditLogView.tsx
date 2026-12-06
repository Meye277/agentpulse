import { Fragment, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  ScrollText,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AuditLogEntry, AuditStatus } from '../shared/guardrailEngine';
import { describeDecisionVerdict, formatRuleOutcomeLabel } from '../shared/decisionTraceHelpers';
import { RiskLevelText, StatusIndicator } from './StatusIndicator';

interface AuditLogViewProps {
  entries: AuditLogEntry[];
  compact?: boolean;
  onViewAll?: () => void;
}

const FILTER_OPTIONS: Array<{ value: 'ALL' | AuditStatus; label: string }> = [
  { value: 'ALL', label: 'All' },
  { value: 'ALLOW', label: 'ALLOW' },
  { value: 'NEEDS_APPROVAL', label: 'NEEDS_APPROVAL' },
  { value: 'BLOCK', label: 'BLOCK' },
  { value: 'APPROVED', label: 'APPROVED' },
  { value: 'REJECTED', label: 'REJECTED' },
];

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export function AuditLogView({ entries, compact = false, onViewAll }: AuditLogViewProps) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | AuditStatus>('ALL');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exportedNotice, setExportedNotice] = useState(false);

  const matchingAll = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (statusFilter !== 'ALL' && entry.status !== statusFilter) return false;
      if (!q) return true;
      return (
        entry.actionName.toLowerCase().includes(q) ||
        entry.targetTool.toLowerCase().includes(q) ||
        entry.agentId.toLowerCase().includes(q) ||
        entry.ruleCode.toLowerCase().includes(q) ||
        entry.reason.toLowerCase().includes(q)
      );
    });
  }, [entries, statusFilter, query]);

  const filtered = useMemo(
    () => (compact ? matchingAll.slice(0, 6) : matchingAll),
    [matchingAll, compact]
  );

  const handleExportJson = () => {
    if (matchingAll.length === 0) return;
    try {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          filter: { status: statusFilter, query: query.trim() || null },
          totalEntries: matchingAll.length,
          entries: matchingAll,
        },
        null,
        2
      );
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `agentpulse-audit-log-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setExportedNotice(true);
      window.setTimeout(() => setExportedNotice(false), 2000);
    } catch {
      // Ignore export errors in restricted environments
    }
  };

  return (
    <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ScrollText className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
              {compact ? 'Recent Execution Audit Log' : 'Execution Audit Log'}
            </h3>
            <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
              {!compact && (statusFilter !== 'ALL' || query.trim())
                ? `(${matchingAll.length} of ${entries.length})`
                : `(${entries.length})`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!compact && matchingAll.length > 0 && (
              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-md text-xs font-medium text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
              >
                {exportedNotice ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
                <span>{exportedNotice ? 'Exported JSON' : 'Export JSON'}</span>
              </button>
            )}

            {compact && onViewAll && (
              <button
                type="button"
                onClick={onViewAll}
                className="min-h-[34px] py-1 px-2 -mr-2 text-xs font-medium text-blue-400 hover:text-blue-300 hover:bg-blue-500/10 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
              >
                View Full Log
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          {!compact && (
            <div className="relative w-full sm:w-64 shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter action, tool, agent, rule..."
                aria-label="Filter audit log entries"
                className="w-full min-h-[42px] sm:min-h-[38px] pl-8 pr-8 py-1.5 bg-[#0B0F17] border border-slate-700/90 rounded-md text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer touch-manipulation"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <div className="max-w-full flex items-center gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-md overflow-x-auto no-scrollbar">
            {FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={`min-h-[36px] px-2.5 py-1.5 text-[11px] font-mono font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation ${
                  statusFilter === opt.value
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="px-4 sm:px-5 py-10 text-center space-y-2.5">
          <p className="text-sm text-slate-300 font-medium">
            {entries.length === 0
              ? 'No runtime evaluations recorded in this session'
              : 'No audit log entries match the active filters'}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            {entries.length === 0
              ? 'Run a one-click demo scenario or custom payload to inspect live guardrail evaluations.'
              : 'Clear the search query or switch the status filter to inspect other events.'}
          </p>
          {entries.length > 0 && (statusFilter !== 'ALL' || query.trim() !== '') && (
            <div>
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('ALL');
                  setQuery('');
                }}
                className="inline-flex items-center justify-center min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-md text-xs font-medium text-slate-200 transition-colors cursor-pointer touch-manipulation"
              >
                Clear Filters
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Mobile Scannable Card List */}
          <div className="md:hidden divide-y divide-slate-800/80">
            {filtered.map((entry) => {
              const isExpanded = expandedId === entry.id;
              const verdict = describeDecisionVerdict(entry.status, entry.estimatedAmount, {
                budgetAfter: entry.budgetAfter,
                approvalId: entry.approvalId,
              });
              return (
                <div key={entry.id} className="p-4 space-y-2.5">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                    className="w-full text-left space-y-2.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold text-slate-100 truncate">
                          {entry.actionName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
                          {entry.targetTool} · {entry.agentId}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {entry.piiSanitized && (
                          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border border-amber-500/45 bg-amber-500/15 text-amber-200 whitespace-nowrap">
                            PII-001: Sanitized
                          </span>
                        )}
                        <StatusIndicator status={entry.status} />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 py-2 px-2.5 bg-[#0B0F17] border border-slate-800/80 rounded-md text-[11px] font-mono tabular-nums">
                      <div>
                        <span className="text-slate-500 block">Cost</span>
                        <span className="text-slate-200 font-medium">
                          ${entry.estimatedAmount.toFixed(2)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Avail. Budget</span>
                        <span className="text-slate-200">${entry.budgetAfter.toFixed(2)}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Time</span>
                        <span className="text-slate-300">{formatDateTime(entry.timestamp)}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                      <p className="min-w-0 line-clamp-2 leading-snug">
                        <span className="font-mono text-slate-500 mr-1.5">[{entry.ruleCode}]</span>
                        {entry.reason}
                      </p>
                      <div className="flex items-center gap-1.5 shrink-0 text-slate-500">
                        <RiskLevelText riskFlag={entry.riskFlag} />
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </div>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="pt-2.5 border-t border-slate-800/70 space-y-2.5 text-xs">
                      <div className="text-slate-200 font-medium">
                        {verdict.headline} ·{' '}
                        <span className="font-mono text-slate-300">{verdict.impactLabel}</span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 space-y-1">
                        <div>Event ID: {entry.id}</div>
                        <div>Window Calls At Eval: {entry.callsInWindow}</div>
                        {entry.approvalId && <div>Approval Ref: {entry.approvalId}</div>}
                        {entry.webhookDelivery && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>Webhook:</span>
                            <span
                              className={
                                entry.webhookDelivery.status === 'DELIVERED'
                                  ? 'text-emerald-400'
                                  : entry.webhookDelivery.status === 'FAILED'
                                    ? 'text-rose-400'
                                    : 'text-amber-300'
                              }
                            >
                              {entry.webhookDelivery.statusText}
                            </span>
                            <span className="text-slate-500">
                              ({entry.webhookDelivery.targetHost})
                            </span>
                          </div>
                        )}
                      </div>
                      {entry.ruleChecks && entry.ruleChecks.length > 0 && (
                        <div className="space-y-1 bg-[#0B0F17] border border-slate-800 rounded p-2.5">
                          <div className="text-[11px] font-medium text-slate-400">Rule Checks</div>
                          {entry.ruleChecks.map((check) => (
                            <div
                              key={check.ruleId}
                              className="flex items-center justify-between gap-2 text-[11px] font-mono"
                            >
                              <span className="text-slate-300 truncate">
                                {check.ruleId} · {check.ruleName}
                              </span>
                              <span
                                className={
                                  check.outcome === 'PASS'
                                    ? 'text-emerald-400 shrink-0'
                                    : check.outcome === 'SANITIZED' ||
                                        check.outcome === 'TRIGGER_APPROVAL'
                                      ? 'text-amber-300 shrink-0'
                                      : check.outcome === 'SKIPPED'
                                        ? 'text-slate-500 shrink-0'
                                        : 'text-rose-400 shrink-0'
                                }
                              >
                                {formatRuleOutcomeLabel(check.outcome)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      <pre className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded font-mono text-[11px] text-slate-300 overflow-x-auto">
                        {JSON.stringify(entry.parameters ?? {}, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop High-Density Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/90 text-[11px] font-medium text-slate-400 bg-[#0E131D]/60">
                  <th className="py-2.5 pl-5 pr-3 w-8" aria-label="Expand" />
                  <th className="py-2.5 px-3 whitespace-nowrap">Time</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Action / Tool</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Agent</th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">Cost</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Risk</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Decision</th>
                  <th className="py-2.5 px-3 whitespace-nowrap text-right">Avail. Budget</th>
                  <th className="py-2.5 pl-3 pr-5 whitespace-nowrap">Rule Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filtered.map((entry) => {
                  const isExpanded = expandedId === entry.id;
                  const verdict = describeDecisionVerdict(entry.status, entry.estimatedAmount, {
                    budgetAfter: entry.budgetAfter,
                    approvalId: entry.approvalId,
                  });
                  return (
                    <Fragment key={entry.id}>
                      <tr
                        tabIndex={0}
                        role="button"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setExpandedId(isExpanded ? null : entry.id);
                          }
                        }}
                        className="hover:bg-slate-800/30 focus-visible:outline-none focus-visible:bg-slate-800/40 transition-colors cursor-pointer"
                      >
                        <td className="py-2.5 pl-5 pr-3 text-slate-500">
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                          {formatDateTime(entry.timestamp)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono text-slate-100 font-medium">
                            {entry.actionName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {entry.targetTool}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">
                          {entry.agentId}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-200 tabular-nums text-right whitespace-nowrap">
                          ${entry.estimatedAmount.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <RiskLevelText riskFlag={entry.riskFlag} />
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <StatusIndicator status={entry.status} />
                            {entry.piiSanitized && (
                              <span
                                title="PII-001 sanitized sensitive parameters"
                                className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded border border-amber-500/45 bg-amber-500/15 text-amber-200 whitespace-nowrap"
                              >
                                <ShieldCheck className="w-3 h-3 text-amber-300 shrink-0" />
                                <span>PII-001</span>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-300 tabular-nums text-right whitespace-nowrap">
                          ${entry.budgetAfter.toFixed(2)}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-slate-300 max-w-md">
                          <div className="truncate" title={entry.reason}>
                            <span className="font-mono text-slate-500 mr-1.5">
                              [{entry.ruleCode}]
                            </span>
                            {entry.reason}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[#0B0F17]/90">
                          <td colSpan={9} className="px-5 py-4 border-t border-slate-800/60">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                              <div className="space-y-2">
                                <div className="font-medium text-slate-200">
                                  {verdict.headline} ·{' '}
                                  <span className="font-mono text-slate-300">
                                    {verdict.impactLabel}
                                  </span>
                                </div>
                                <div className="font-mono text-[11px] text-slate-400 space-y-1">
                                  <div>Event ID: {entry.id}</div>
                                  <div>Timestamp: {entry.timestamp}</div>
                                  <div>Window Calls At Eval: {entry.callsInWindow}</div>
                                  {entry.approvalId && (
                                    <div>Approval Ref: {entry.approvalId}</div>
                                  )}
                                  {entry.webhookDelivery && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span>Webhook Delivery:</span>
                                      <span
                                        className={
                                          entry.webhookDelivery.status === 'DELIVERED'
                                            ? 'text-emerald-400 font-medium'
                                            : entry.webhookDelivery.status === 'FAILED'
                                              ? 'text-rose-400 font-medium'
                                              : 'text-amber-300 font-medium'
                                        }
                                      >
                                        {entry.webhookDelivery.statusText}
                                      </span>
                                      <span className="text-slate-500">
                                        &rarr; {entry.webhookDelivery.targetHost}
                                      </span>
                                    </div>
                                  )}
                                  <div className="text-slate-200 pt-1 font-sans">
                                    {entry.reason}
                                  </div>
                                </div>
                                {entry.ruleChecks && entry.ruleChecks.length > 0 && (
                                  <div className="pt-2 space-y-1">
                                    <div className="text-[11px] font-medium text-slate-400">
                                      Rule Evaluation Breakdown
                                    </div>
                                    {entry.ruleChecks.map((check) => (
                                      <div
                                        key={check.ruleId}
                                        className="flex items-center justify-between gap-2 text-[11px] font-mono"
                                      >
                                        <span className="text-slate-300">
                                          {check.ruleId} · {check.ruleName}
                                        </span>
                                        <span
                                          className={
                                            check.outcome === 'PASS'
                                              ? 'text-emerald-400'
                                              : check.outcome === 'SANITIZED' ||
                                                  check.outcome === 'TRIGGER_APPROVAL'
                                                ? 'text-amber-300'
                                                : check.outcome === 'SKIPPED'
                                                  ? 'text-slate-500'
                                                  : 'text-rose-400'
                                          }
                                        >
                                          {formatRuleOutcomeLabel(check.outcome)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="space-y-2">
                                <div className="font-medium text-slate-300">
                                  Action Parameters Payload
                                </div>
                                <pre className="p-3 bg-[#111722] border border-slate-800 rounded font-mono text-[11px] text-slate-300 overflow-x-auto">
                                  {JSON.stringify(entry.parameters ?? {}, null, 2)}
                                </pre>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
