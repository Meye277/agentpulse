import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ListChecks,
  Loader2,
  X,
} from 'lucide-react';
import type { ApprovalItem } from '../shared/guardrailEngine';
import type { ConsoleTab } from './TopNav';
import { RiskLevelText, StatusIndicator } from './StatusIndicator';

interface ApprovalQueueViewProps {
  approvals: ApprovalItem[];
  remainingBudget: number;
  availableBudget: number;
  reservedBudget: number;
  onResolve: (
    approvalId: string,
    resolution: 'APPROVED' | 'REJECTED',
    reviewerNote?: string
  ) => Promise<string | null>;
  compact?: boolean;
  onViewAll?: () => void;
  onNavigateTab?: (tab: ConsoleTab) => void;
}

function formatTimestamp(iso: string): string {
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

export function ApprovalQueueView({
  approvals,
  remainingBudget,
  availableBudget,
  reservedBudget,
  onResolve,
  compact = false,
  onViewAll,
  onNavigateTab,
}: ApprovalQueueViewProps) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expandedCompactIds, setExpandedCompactIds] = useState<Record<string, boolean>>({});
  const [busyState, setBusyState] = useState<{
    id: string;
    resolution: 'APPROVED' | 'REJECTED';
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resolutionNotice, setResolutionNotice] = useState<{
    resolution: 'APPROVED' | 'REJECTED';
    text: string;
  } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const handleAction = async (item: ApprovalItem, resolution: 'APPROVED' | 'REJECTED') => {
    const id = item.id;
    if (inFlightRef.current.has(id)) return;
    inFlightRef.current.add(id);
    setBusyState({ id, resolution });
    setErrorMsg(null);
    try {
      const err = await onResolve(id, resolution, notes[id]);
      if (err) {
        setErrorMsg(err);
      } else {
        setNotes((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        const amt = item.payload.estimatedAmount.toFixed(2);
        const text =
          resolution === 'APPROVED'
            ? `Approved ${item.payload.actionName} (moved $${amt} Reserved -> Deducted) · Recorded in Audit Log.`
            : `Rejected ${item.payload.actionName} (released $${amt} back to Available · $${amt} saved) · Recorded in Audit Log.`;
        setResolutionNotice({ resolution, text });
        if (noticeTimerRef.current !== null) {
          window.clearTimeout(noticeTimerRef.current);
        }
        noticeTimerRef.current = window.setTimeout(() => setResolutionNotice(null), 4500);
      }
    } finally {
      inFlightRef.current.delete(id);
      setBusyState(null);
    }
  };

  const toggleCompactPayload = (id: string) => {
    setExpandedCompactIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)] overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <ListChecks className="w-4 h-4 text-amber-400 shrink-0" />
          <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
            Pending Approval Queue
          </h3>
          <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
            ({approvals.length})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:gap-4 shrink-0">
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            Available: <span className="text-slate-200">${availableBudget.toFixed(2)}</span>
            <span className="mx-1.5 text-slate-600">·</span>
            Reserved:{' '}
            <span className={reservedBudget > 0 ? 'text-amber-300' : 'text-slate-400'}>
              ${reservedBudget.toFixed(2)}
            </span>
          </span>
          {compact && onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="min-h-[34px] py-1 px-2 -mr-2 text-xs font-medium text-blue-400 hover:text-blue-300 hover:bg-blue-500/10 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 touch-manipulation"
            >
              Open Full Queue
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 sm:px-5 py-3 bg-rose-950/40 border-b border-rose-500/30 text-xs text-rose-300 font-mono flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-300 hover:text-rose-100 cursor-pointer shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {resolutionNotice && (
        <div
          aria-live="polite"
          className={`px-4 sm:px-5 py-3 border-b text-xs font-mono flex items-center justify-between gap-3 ${
            resolutionNotice.resolution === 'APPROVED'
              ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
              : 'bg-slate-900/90 border-slate-700/80 text-slate-200'
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">{resolutionNotice.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setResolutionNotice(null)}
            className="text-slate-400 hover:text-slate-200 cursor-pointer shrink-0"
            aria-label="Dismiss confirmation"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {approvals.length === 0 ? (
        <div className="px-4 sm:px-5 py-8 text-center space-y-3">
          <div className="space-y-1.5">
            <p className="text-sm text-slate-300 font-medium">
              No pending actions require operator approval
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Any agent action exceeding your approval threshold or triggering escalation rules pauses
              here at $0.00 charged until you approve or reject it.
            </p>
          </div>
          {!compact && onNavigateTab && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onNavigateTab('agent-runner')}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/40 rounded-md text-xs font-medium text-blue-200 transition-colors cursor-pointer whitespace-nowrap touch-manipulation"
              >
                <span>Test in Gemini Agent Runner</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-blue-400" />
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('console')}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-md text-xs font-medium text-slate-300 transition-colors cursor-pointer whitespace-nowrap touch-manipulation"
              >
                <span>Back to Runtime Console</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="divide-y divide-slate-800/80">
          {approvals.map((item) => {
            const exceedsCurrentBudget = item.payload.estimatedAmount > remainingBudget;
            const isItemBusy = busyState?.id === item.id;
            const isApproving = isItemBusy && busyState?.resolution === 'APPROVED';
            const isRejecting = isItemBusy && busyState?.resolution === 'REJECTED';
            const availableAfterReject = availableBudget + item.payload.estimatedAmount;
            const hasParams =
              Boolean(item.payload.parameters) &&
              Object.keys(item.payload.parameters ?? {}).length > 0;
            const showParams = !compact || Boolean(expandedCompactIds[item.id]);

            return (
              <div
                key={item.id}
                className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-900/40 transition-colors"
              >
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
                    <StatusIndicator status="NEEDS_APPROVAL" />
                    <span className="font-mono text-slate-100 font-semibold break-all">
                      {item.payload.actionName}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-300 break-all">{item.payload.targetTool}</span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-400 break-all">{item.payload.agentId}</span>
                  </div>

                  <p className="text-xs text-slate-200 leading-relaxed">{item.reason}</p>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                    <span>ID: {item.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>Rule: {item.ruleCode}</span>
                    <span aria-hidden="true">·</span>
                    <span>Queued: {formatTimestamp(item.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Risk: <RiskLevelText riskFlag={item.payload.riskFlag} />
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        exceedsCurrentBudget ? 'text-rose-400 font-semibold' : 'text-amber-300 font-medium'
                      }
                    >
                      Escrowed: ${item.payload.estimatedAmount.toFixed(2)}
                    </span>
                  </div>

                  {exceedsCurrentBudget ? (
                    <div className="flex items-start gap-1.5 text-xs text-rose-300 pt-0.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                      <span>
                        Exceeds unspent session cap (${remainingBudget.toFixed(2)} unspent).
                        Increase Max/Unspent Budget in Policy or reject to release $
                        {item.payload.estimatedAmount.toFixed(2)}.
                      </span>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400 tabular-nums">
                      Approving moves ${item.payload.estimatedAmount.toFixed(2)} from Reserved to Deducted
                      (Available stays ${availableBudget.toFixed(2)}) · Rejecting releases it back to
                      Available (${availableAfterReject.toFixed(2)}).
                    </div>
                  )}

                  {compact && hasParams && (
                    <button
                      type="button"
                      onClick={() => toggleCompactPayload(item.id)}
                      className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-200 transition-colors cursor-pointer pt-0.5"
                    >
                      {showParams ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      <span>{showParams ? 'Hide parameters' : 'Inspect parameters'}</span>
                    </button>
                  )}

                  {hasParams && showParams && (
                    <pre className="mt-2 p-3 bg-[#0B0F17] border border-slate-800/90 rounded-md font-mono text-[11px] text-slate-300 overflow-x-auto">
                      {JSON.stringify(item.payload.parameters, null, 2)}
                    </pre>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0 pt-1 lg:pt-0">
                  {!compact && (
                    <input
                      type="text"
                      value={notes[item.id] ?? ''}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder="Reviewer note (optional)"
                      aria-label={`Reviewer note for ${item.payload.actionName}`}
                      className="min-h-[42px] px-3 py-1.5 bg-[#0B0F17] border border-slate-700/90 rounded-md text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-full sm:w-48"
                    />
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isItemBusy || exceedsCurrentBudget}
                      onClick={() => void handleAction(item, 'APPROVED')}
                      title={
                        exceedsCurrentBudget
                          ? `Insufficient budget ($${remainingBudget.toFixed(2)} available)`
                          : undefined
                      }
                      className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-3.5 py-2 bg-emerald-600/90 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:opacity-70 text-white text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums touch-manipulation"
                    >
                      {isApproving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isApproving
                          ? 'Approving...'
                          : `Approve (-$${item.payload.estimatedAmount.toFixed(2)})`}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isItemBusy}
                      onClick={() => void handleAction(item, 'REJECTED')}
                      className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-3.5 py-2 bg-slate-900 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-500/40 disabled:opacity-50 text-slate-200 hover:text-rose-200 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums touch-manipulation"
                    >
                      {isRejecting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <X className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isRejecting
                          ? 'Rejecting...'
                          : item.payload.estimatedAmount > 0
                            ? `Reject (Save $${item.payload.estimatedAmount.toFixed(2)})`
                            : 'Reject'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
