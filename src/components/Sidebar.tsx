import { CheckCircle2, Clock, FolderSearch, RefreshCw, SkipForward, X } from 'lucide-react';
import { formatMmSs } from '../lib/waveform';
import { AlgoliaPrecedentLookup } from './AlgoliaQaInspector';
import type { AudioTask, TaskStatus, WorkspaceStats } from '../types';

interface SidebarProps {
  collapsed: boolean;
  tasks: AudioTask[];
  activeTaskId: string | null;
  statusFilter: TaskStatus;
  stats: WorkspaceStats;
  freshAudioDir: string;
  isScanning: boolean;
  canScan?: boolean;
  onChangeFilter: (status: TaskStatus) => void;
  onSelectTask: (taskId: string) => void;
  onRescanDir: () => void;
  onCloseMobile: () => void;
}

export function Sidebar({
  collapsed,
  tasks,
  activeTaskId,
  statusFilter,
  stats,
  freshAudioDir,
  isScanning,
  canScan = true,
  onChangeFilter,
  onSelectTask,
  onRescanDir,
  onCloseMobile,
}: SidebarProps) {
  if (collapsed) {
    return null;
  }

  const filteredTasks = tasks.filter((t) => t.status === statusFilter);

  const tabs: { key: TaskStatus; label: string; count: number }[] = [
    { key: 'pending', label: 'Pending', count: stats.pending },
    { key: 'skipped', label: 'Skipped', count: stats.skipped },
    { key: 'completed', label: 'Completed', count: stats.completed },
  ];

  const handlePickTask = (taskId: string) => {
    onSelectTask(taskId);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      onCloseMobile();
    }
  };

  return (
    <>
      {/* Mobile / Tablet Drawer Backdrop */}
      <div
        onClick={onCloseMobile}
        className="fixed inset-0 z-30 bg-foreground/25 dark:bg-black/55 backdrop-blur-xs lg:hidden"
        aria-hidden="true"
      />

      <aside className="fixed inset-y-0 left-0 z-40 w-[336px] max-w-[90vw] p-3 lg:static lg:z-auto lg:w-[336px] xl:w-[356px] lg:max-w-none shrink-0 lg:p-4 lg:pt-2 flex flex-col h-full overflow-hidden">
        <div className="clay-card flex-1 flex flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
          {/* Queue Header */}
          <div className="p-4 border-b border-border/80 space-y-3.5">
            <div className="flex items-start justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-foreground leading-snug">
                  Task Queue
                </h2>
                <p
                  title={freshAudioDir}
                  className="text-[11px] font-mono text-muted-foreground truncate mt-0.5 flex items-center gap-1.5"
                >
                  <FolderSearch className="w-3.5 h-3.5 shrink-0 text-primary" />
                  <span className="truncate">{freshAudioDir}</span>
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {canScan && (
                  <button
                    type="button"
                    onClick={onRescanDir}
                    disabled={isScanning}
                    title="Scan FRESH_AUDIO_DIR for new 30s clips"
                    className="clay-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-primary ${isScanning ? 'animate-spin' : ''}`} />
                    <span>{isScanning ? 'Scanning' : 'Scan'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="Close task queue drawer"
                  className="clay-btn-secondary p-1.5 lg:hidden cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filter Tabs: Pending / Skipped / Completed (2-line layout prevents label squashing) */}
            <div className="grid grid-cols-3 gap-1.5 p-1.5 rounded-[18px] bg-card shadow-[var(--clay-shadow-inset)]">
              {tabs.map((tab) => {
                const active = statusFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => onChangeFilter(tab.key)}
                    className={`min-w-0 px-2 py-2 rounded-[14px] transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
                      active
                        ? 'bg-primary text-primary-foreground shadow-[var(--clay-shadow-primary)]'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
                    }`}
                  >
                    <span className="text-[11px] font-semibold leading-none whitespace-nowrap">
                      {tab.label}
                    </span>
                    <span
                      className={`text-xs font-mono font-bold tabular-nums leading-none ${
                        active ? 'text-primary-foreground/95' : 'text-foreground'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Queued Task Cards */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
            {filteredTasks.length === 0 ? (
              <div className="clay-well p-6 text-center mt-2">
                <p className="text-xs font-semibold text-foreground">
                  No {statusFilter} tasks
                </p>
                <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                  {statusFilter === 'pending'
                    ? 'All queued audio clips have been reviewed or skipped.'
                    : `Switch tabs or scan ${freshAudioDir} for additional clips.`}
                </p>
              </div>
            ) : (
              filteredTasks.map((task) => {
                const isSelected = task.id === activeTaskId;
                const previewTags = task.metadata_tags.slice(0, 3);

                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => handlePickTask(task.id)}
                    className={`w-full text-left rounded-[20px] p-3.5 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-card ring-2 ring-primary shadow-[var(--clay-shadow-card)] -translate-y-0.5'
                        : 'bg-card/85 hover:bg-card shadow-[var(--clay-shadow-sm)] border border-border/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-primary shrink-0">
                        #{task.task_number}
                      </span>

                      <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums text-muted-foreground shrink-0">
                        {task.status === 'completed' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-primary" />
                        ) : task.status === 'skipped' ? (
                          <SkipForward className="w-3.5 h-3.5 text-accent" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                        )}
                        <span>
                          {formatMmSs(task.start_time)}–{formatMmSs(task.end_time)}
                        </span>
                      </span>
                    </div>

                    <p className="mt-1.5 text-xs font-semibold text-foreground truncate font-mono">
                      {task.filename}
                    </p>

                    {previewTags.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {previewTags.map((tag) => (
                          <span
                            key={tag}
                            className="max-w-full truncate px-2 py-0.5 rounded-[12px] bg-muted text-[10px] font-mono text-muted-foreground"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
          <AlgoliaPrecedentLookup />
        </div>
      </aside>
    </>
  );
}
