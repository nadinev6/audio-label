import {
  AudioWaveform,
  FileJson,
  FileSpreadsheet,
  GitCompare,
  Headphones,
  LogOut,
  Mic,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings2,
  Sun,
} from 'lucide-react';
import type { AudioTask, PipelineConfigState, ProjectRecord, UserProfile, WorkspaceStats } from '../types';

export type AppView = 'review' | 'voice' | 'qa';

interface TopBarProps {
  projectName: string;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  activeTask: AudioTask | null;
  stats: WorkspaceStats;
  pipelineConfig: PipelineConfigState | null;
  theme: 'dark' | 'light';
  sidebarCollapsed: boolean;
  isScanning: boolean;
  isCloud: boolean;
  profile: UserProfile | null;
  activeView: AppView;
  onChangeView: (view: AppView) => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onRescanDir: () => void;
  onOpenSettings: () => void;
  onExportCsv: () => void;
  onExportJsonl: () => void;
  onSignOut: () => void;
}

export function TopBar({
  projectName,
  projects,
  activeProjectId,
  onSelectProject,
  activeTask,
  stats,
  pipelineConfig,
  theme,
  sidebarCollapsed,
  isScanning,
  isCloud,
  profile,
  activeView,
  onChangeView,
  onToggleSidebar,
  onToggleTheme,
  onRescanDir,
  onOpenSettings,
  onExportCsv,
  onExportJsonl,
  onSignOut,
}: TopBarProps) {
  const isMcpConnected = pipelineConfig?.activeCleaner === 'mcp';
  const role = profile?.role || 'admin';
  const isStaff = role === 'admin' || role === 'qa';
  const canReview = role === 'admin' || role === 'qa' || role === 'labeler' || role === 'both';
  const canVoice = role === 'admin' || role === 'voice_artist' || role === 'both';

  return (
    <header className="shrink-0 px-3 sm:px-5 pt-3 sm:pt-4 pb-2 bg-background">
      <div className="clay-card-sm px-3 sm:px-4 py-2.5 sm:py-3 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        {/* Left: Sidebar Toggle, App Title & View Navigation */}
        <div className="flex items-center gap-2.5 min-w-0">
          {activeView === 'review' && (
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
          )}

          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-9 h-9 rounded-[16px] bg-primary text-primary-foreground flex items-center justify-center shadow-[var(--clay-shadow-primary)]">
              <AudioWaveform className="w-5 h-5" />
            </div>
            <span className="font-display font-bold text-base tracking-tight text-foreground whitespace-nowrap">
              Audio Label
            </span>
          </div>

          {/* Role-Aware Mode Switcher */}
          <nav className="inline-flex items-center gap-1 p-1 rounded-xl bg-muted shadow-[var(--clay-shadow-inset)]">
            {canReview && (
              <button
                type="button"
                onClick={() => onChangeView('review')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  activeView === 'review'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Headphones className="w-3.5 h-3.5 text-primary" />
                <span>Review</span>
              </button>
            )}
            {canVoice && (
              <button
                type="button"
                onClick={() => onChangeView('voice')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  activeView === 'voice'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Mic className="w-3.5 h-3.5 text-primary" />
                <span>Voice Studio</span>
              </button>
            )}
            {isStaff && (
              <button
                type="button"
                onClick={() => onChangeView('qa')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  activeView === 'qa'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <GitCompare className="w-3.5 h-3.5 text-accent" />
                <span>QA &amp; Algolia</span>
              </button>
            )}
          </nav>

          {projects.length > 1 ? (
            <select
              aria-label="Active project cohort"
              value={activeProjectId || projects[0]?.id || ''}
              onChange={(e) => onSelectProject(e.target.value)}
              className="hidden md:inline-block max-w-[210px] truncate px-2.5 py-1.5 rounded-xl bg-muted border border-border/60 text-xs font-medium text-foreground cursor-pointer"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.region ? `[${p.region}] ` : ''}
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="hidden 2xl:flex items-center gap-2 text-xs text-muted-foreground min-w-0">
              <span aria-hidden="true">/</span>
              <span className="truncate max-w-[160px] font-medium text-foreground">
                {projectName}
              </span>
              {activeView === 'review' && activeTask && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="font-mono font-semibold text-primary whitespace-nowrap">
                    Task #{activeTask.task_number}
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        {/* Center: Progress Counter & Mode Pill */}
        <div className="hidden lg:flex items-center gap-2.5 shrink-0">
          {canReview && (
            <div className="px-3.5 py-1.5 rounded-full bg-muted text-xs font-mono tabular-nums text-foreground shadow-[var(--clay-shadow-inset)]">
              <span className="font-semibold text-primary">{stats.completed}</span>
              <span className="text-muted-foreground"> / {stats.total} Verified</span>
            </div>
          )}

          {!isCloud && isStaff && (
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
          )}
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

          {isStaff && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={
                isCloud
                  ? 'Configure Hugging Face STT model (default: openai/whisper-large-v3) or fine-tuned endpoint'
                  : 'Configure FRESH_AUDIO_DIR, Hugging Face ASR & Custom MCP Server'
              }
              className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5 text-primary" />
              <span className="hidden md:inline">{isCloud ? 'STT Model' : 'Pipeline'}</span>
            </button>
          )}

          {!isCloud && isStaff && (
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
          )}

          {isStaff && (
            <>
              <button
                type="button"
                onClick={onExportJsonl}
                disabled={stats.completed === 0}
                title="Download verified annotations as JSONL"
                className="clay-btn-secondary hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5 text-accent" />
                <span>JSONL</span>
              </button>

              <button
                type="button"
                onClick={onExportCsv}
                disabled={stats.completed === 0}
                title="Download verified dataset as CSV"
                className="clay-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Export CSV</span>
                <span className="font-mono tabular-nums opacity-90">({stats.completed})</span>
              </button>
            </>
          )}

          {isCloud && profile && (
            <div className="inline-flex items-center gap-1.5 pl-1">
              <span className="hidden sm:inline-block px-2.5 py-1 rounded-full bg-muted text-[11px] font-medium text-foreground">
                {profile.display_name} · <span className="text-primary">{profile.role}</span>
              </span>
              <button
                type="button"
                onClick={onSignOut}
                title="Sign out"
                className="clay-btn-secondary p-2 cursor-pointer"
                aria-label="Sign out"
              >
                <LogOut className="w-3.5 h-3.5 text-muted-foreground" />
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
