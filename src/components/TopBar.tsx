import {
  AudioWaveform,
  FileJson,
  FileSpreadsheet,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings2,
  Sun,
} from 'lucide-react';
import type { AudioTask, PipelineConfigState, WorkspaceStats } from '../types';

interface TopBarProps {
  projectName: string;
  activeTask: AudioTask | null;
  stats: WorkspaceStats;
  pipelineConfig: PipelineConfigState | null;
  theme: 'dark' | 'light';
  sidebarCollapsed: boolean;
  isScanning: boolean;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onRescanDir: () => void;
  onOpenSettings: () => void;
  onExportCsv: () => void;
  onExportJsonl: () => void;
}

export function TopBar({
  projectName,
  activeTask,
  stats,
  pipelineConfig,
  theme,
  sidebarCollapsed,
  isScanning,
  onToggleSidebar,
  onToggleTheme,
  onRescanDir,
  onOpenSettings,
  onExportCsv,
  onExportJsonl,
}: TopBarProps) {
  const isMcpConnected = pipelineConfig?.activeCleaner === 'mcp';

  return (
    <header className="shrink-0 px-3 sm:px-5 pt-3 sm:pt-4 pb-2 bg-background">
      <div className="clay-card-sm px-3 sm:px-4 py-2.5 sm:py-3 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        {/* Left: Sidebar Toggle, App Title & Task Breadcrumb */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarCollapsed ? 'Show task queue sidebar' : 'Collapse task queue sidebar'}
            className="clay-btn-secondary p-2.5 cursor-pointer shrink-0"
            aria-label="Toggle task queue sidebar"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4 text-primary" />
            ) : (
              <PanelLeftClose className="w-4 h-4 text-muted-foreground" />
            )}
          </button>

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-9 h-9 rounded-[16px] bg-primary text-primary-foreground flex items-center justify-center shadow-[var(--clay-shadow-primary)]">
              <AudioWaveform className="w-5 h-5" />
            </div>
            <span className="font-display font-bold text-base tracking-tight text-foreground whitespace-nowrap">
              Audio Label
            </span>
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs text-muted-foreground min-w-0">
            <span aria-hidden="true">/</span>
            <span className="truncate max-w-[160px] font-medium text-foreground">
              {projectName}
            </span>
            {activeTask && (
              <>
                <span aria-hidden="true">/</span>
                <span className="font-mono font-semibold text-primary whitespace-nowrap">
                  Task #{activeTask.task_number}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Center: Progress Counter & Active Cleaner Indicator */}
        <div className="hidden lg:flex items-center gap-2.5 shrink-0">
          <div className="px-3.5 py-1.5 rounded-full bg-muted text-xs font-mono tabular-nums text-foreground shadow-[var(--clay-shadow-inset)]">
            <span className="font-semibold text-primary">{stats.completed}</span>
            <span className="text-muted-foreground"> / {stats.total} Verified</span>
          </div>

          <button
            type="button"
            onClick={onOpenSettings}
            title="Configure FRESH_AUDIO_DIR, Hugging Face ASR & Custom MCP Server"
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-muted hover:bg-secondary/60 text-xs transition-all whitespace-nowrap cursor-pointer shadow-[var(--clay-shadow-inset)]"
          >
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                isMcpConnected ? 'bg-accent' : 'bg-primary'
              }`}
            />
            <span className="font-medium text-foreground">
              {isMcpConnected ? 'MCP Server Connected' : 'Default Cleaner'}
            </span>
          </button>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to light clay mode' : 'Switch to dark clay mode'}
            className="clay-btn-secondary p-2.5 cursor-pointer"
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onRescanDir}
            disabled={isScanning}
            title="Scan FRESH_AUDIO_DIR for new 30-second audio clips"
            className="clay-btn-secondary hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-primary ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? 'Scanning...' : 'Scan Folder'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5 text-primary" />
            <span className="hidden md:inline">Pipeline &amp; Connections</span>
            <span className="md:hidden">Settings</span>
          </button>

          <button
            type="button"
            onClick={onExportJsonl}
            disabled={stats.completed === 0}
            title="Download verified annotations as JSONL (data/annotations.jsonl)"
            className="clay-btn-secondary hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileJson className="w-3.5 h-3.5 text-accent" />
            <span>JSONL</span>
          </button>

          <button
            type="button"
            onClick={onExportCsv}
            disabled={stats.completed === 0}
            title="Download verified dataset as CSV (data/verified_dataset.csv)"
            className="clay-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Export CSV</span>
            <span className="font-mono tabular-nums opacity-90">({stats.completed})</span>
          </button>
        </div>
      </div>
    </header>
  );
}
