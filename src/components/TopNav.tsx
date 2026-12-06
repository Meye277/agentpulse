import {
  Activity,
  Bot,
  Code2,
  ListChecks,
  RotateCcw,
  ScrollText,
  ShieldCheck,
} from 'lucide-react';

export type ConsoleTab = 'console' | 'agent-runner' | 'approvals' | 'audit' | 'contract';

interface TopNavProps {
  activeTab: ConsoleTab;
  onSelectTab: (tab: ConsoleTab) => void;
  pendingCount: number;
  auditCount: number;
  onRestoreSample: () => void;
  onResetClean: () => void;
  isBusy: boolean;
  isLoading: boolean;
}

export function TopNav({
  activeTab,
  onSelectTab,
  pendingCount,
  auditCount,
  onRestoreSample,
  onResetClean,
  isBusy,
  isLoading,
}: TopNavProps) {
  const navItems: Array<{
    id: ConsoleTab;
    label: string;
    icon: typeof Activity;
    count?: number;
  }> = [
    { id: 'console', label: 'Console', icon: Activity },
    { id: 'agent-runner', label: 'Agent Runner', icon: Bot },
    { id: 'approvals', label: 'Approvals', icon: ListChecks, count: pendingCount },
    { id: 'audit', label: 'Audit', icon: ScrollText, count: auditCount },
    { id: 'contract', label: 'SDK', icon: Code2 },
  ];

  return (
    <header className="sticky top-0 z-30 h-14 bg-[#0B0F17]/85 backdrop-blur-xl border-b border-slate-800/80">
      <div className="max-w-[1440px] mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-5">
        {/* Left: Brand Logo + Compact 7-Gate Status Pill */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onSelectTab('console')}
            className="flex items-center gap-2 text-left cursor-pointer rounded-lg py-1 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <span className="w-7 h-7 rounded-lg bg-blue-500/12 border border-blue-500/30 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4 text-blue-400" />
            </span>
            <span className="font-display text-sm sm:text-base font-semibold tracking-tight text-slate-50 whitespace-nowrap">
              AgentPulse
            </span>
          </button>

          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-medium text-emerald-300 whitespace-nowrap shrink-0">
            <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
            <span>7-Gate Active</span>
          </span>
        </div>

        {/* Center: Clean Horizontal Segmented Tab Bar */}
        <nav
          aria-label="Primary Workspace"
          className="flex items-center gap-1 p-1 bg-[#111722]/90 border border-slate-800/80 rounded-xl overflow-x-auto no-scrollbar min-w-0"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const hasPendingHighlight = item.id === 'approvals' && (item.count ?? 0) > 0;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-2.5 sm:px-3 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  isActive
                    ? 'bg-slate-800 text-slate-50 border border-slate-700/80 shadow-xs'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isActive ? 'text-blue-400' : 'text-slate-500'
                  }`}
                />
                <span>{item.label}</span>
                {typeof item.count === 'number' && (
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      hasPendingHighlight
                        ? 'text-amber-300 font-semibold'
                        : isActive
                          ? 'text-slate-300'
                          : 'text-slate-500'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Quiet Session Controls (Desktop) */}
        <div className="hidden lg:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRestoreSample}
            disabled={isBusy || isLoading}
            className="inline-flex items-center min-h-[34px] px-3 py-1 bg-[#111722] hover:bg-slate-800 border border-slate-800/80 rounded-lg text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Sample Data
          </button>
          <button
            type="button"
            onClick={onResetClean}
            disabled={isBusy || isLoading}
            title="Reset runtime session state"
            className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 bg-[#111722] hover:bg-slate-800 border border-slate-800/80 rounded-lg text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Reset</span>
          </button>
        </div>
      </div>
    </header>
  );
}
