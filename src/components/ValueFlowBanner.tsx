import { Bot, RotateCcw, ShieldCheck } from 'lucide-react';
import type { ConsoleTab } from './TopNav';

interface ValueFlowBannerProps {
  onNavigateTab: (tab: ConsoleTab) => void;
  onRestoreSample?: () => void;
  onResetClean?: () => void;
  isBusy?: boolean;
}

export function ValueFlowBanner({
  onNavigateTab,
  onRestoreSample,
  onResetClean,
  isBusy = false,
}: ValueFlowBannerProps) {
  return (
    <section
      aria-labelledby="agentpulse-value-heading"
      className="bg-[#111722]/80 backdrop-blur-md border border-slate-800/80 rounded-xl px-4 py-3.5 sm:px-6 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.04)]"
    >
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <span className="w-8 h-8 rounded-lg bg-blue-500/10 border border-blue-500/25 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
          <ShieldCheck className="w-4 h-4 text-blue-400" />
        </span>
        <p
          id="agentpulse-value-heading"
          className="text-xs sm:text-sm text-slate-200 leading-relaxed min-w-0"
        >
          <span className="font-display font-semibold text-slate-50">
            Pre-execution 7-gate guardrails
          </span>{' '}
          <span className="text-slate-400">
            — enforce budgets, rate limits, injection blocks, and human escrow in under 1ms before any tool runs.
          </span>
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {onRestoreSample && onResetClean && (
          <div className="flex lg:hidden items-center gap-2">
            <button
              type="button"
              onClick={onRestoreSample}
              disabled={isBusy}
              className="inline-flex items-center min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-lg text-xs font-medium text-slate-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 touch-manipulation"
            >
              Sample Data
            </button>
            <button
              type="button"
              onClick={onResetClean}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700/80 rounded-lg text-xs font-medium text-slate-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 touch-manipulation"
            >
              <RotateCcw className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>Reset</span>
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => onNavigateTab('agent-runner')}
          className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 touch-manipulation shadow-xs"
        >
          <Bot className="w-3.5 h-3.5 text-blue-100 shrink-0" />
          <span>Test Live Agent</span>
        </button>
      </div>
    </section>
  );
}
