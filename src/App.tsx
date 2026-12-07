import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Info, RefreshCw, SkipForward, X } from 'lucide-react';
import { AlgoliaQaInspector } from './components/AlgoliaQaInspector';
import { CloudSttModal } from './components/CloudSttModal';
import { DatasetDrawer } from './components/DatasetDrawer';
import { LabelStudioPanel } from './components/LabelStudioPanel';
import { LoginPage } from './components/LoginPage';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { TopBar, type AppView } from './components/TopBar';
import { VoiceArtistPortal } from './components/VoiceArtistPortal';
import { useAuth } from './contexts/AuthContext';
import { loadThemePreference, persistThemePreference, reviewApi } from './lib/api';
import { cloudApi, DEFAULT_HF_STT_MODEL } from './lib/cloudApi';
import type {
  AudioTask,
  DatasetRow,
  PipelineConfigState,
  ProjectRecord,
  TaskStatus,
  ToastNotice,
  WorkspaceResponse,
  WorkspaceStats,
} from './types';

export function App() {
  const { user, profile, loading: authLoading, isCloud, signOut } = useAuth();

  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadThemePreference());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );
  const [activeView, setActiveView] = useState<AppView>('review');

  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<AudioTask[]>([]);
  const [stats, setStats] = useState<WorkspaceStats>({
    total: 0,
    pending: 0,
    skipped: 0,
    completed: 0,
  });
  const [datasetRows, setDatasetRows] = useState<DatasetRow[]>([]);
  const [pipelineConfig, setPipelineConfig] = useState<PipelineConfigState | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<TaskStatus>('pending');
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isRerunningAsr, setIsRerunningAsr] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  useEffect(() => {
    if (profile?.role === 'voice_artist') {
      setActiveView('voice');
    }
  }, [profile?.role]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    persistThemePreference(theme);
  }, [theme]);

  const pushToast = useCallback((toast: Omit<ToastNotice, 'id'>) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const applyWorkspace = useCallback((data: WorkspaceResponse, preferredTaskId?: string | null) => {
    setProject(data.project);
    if (Array.isArray(data.projects) && data.projects.length > 0) {
      setProjects(data.projects);
    } else if (data.project) {
      setProjects([data.project]);
    }
    setTasks(data.tasks);
    setStats(data.stats);
    setDatasetRows(data.datasetRows);
    setPipelineConfig(data.pipelineConfig);

    setActiveTaskId((prevId) => {
      const targetId = preferredTaskId !== undefined ? preferredTaskId : prevId;
      if (targetId && data.tasks.some((t) => t.id === targetId)) {
        return targetId;
      }
      if (preferredTaskId === null) {
        return null;
      }
      const nextPending = data.tasks.find((t) => t.status === 'pending');
      return nextPending?.id || data.tasks[0]?.id || null;
    });
  }, []);

  const fetchInitialWorkspace = useCallback(async () => {
    if (isCloud && (!user || !profile)) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const data =
        isCloud && profile
          ? await cloudApi.getWorkspace(profile, selectedProjectId)
          : await reviewApi.getWorkspace();
      applyWorkspace(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to connect to review backend');
    } finally {
      setLoading(false);
    }
  }, [applyWorkspace, isCloud, user, profile, selectedProjectId]);

  useEffect(() => {
    if (!authLoading) {
      void fetchInitialWorkspace();
    }
  }, [authLoading, fetchInitialWorkspace]);

  const activeTask = useMemo(
    () => tasks.find((t) => t.id === activeTaskId) || null,
    [tasks, activeTaskId]
  );

  function pickNextTaskId(updatedTasks: AudioTask[], currentTaskId: string): string | null {
    const currentIdx = updatedTasks.findIndex((t) => t.id === currentTaskId);
    const afterPending = updatedTasks
      .slice(currentIdx + 1)
      .find((t) => t.status === 'pending');
    if (afterPending) return afterPending.id;

    const anyPending = updatedTasks.find((t) => t.status === 'pending' && t.id !== currentTaskId);
    if (anyPending) return anyPending.id;

    return null;
  }

  const handleSubmitAnnotation = useCallback(
    async (
      task: AudioTask,
      annotationPayload: Record<string, unknown>,
      meta: { is_update: boolean; time_spent_ms: number }
    ) => {
      setIsSubmitting(true);
      try {
        const res =
          isCloud && profile
            ? await cloudApi.submitAnnotation(profile, task, annotationPayload, meta)
            : await reviewApi.submitAnnotation({
                task_id: task.id,
                annotation: annotationPayload,
                meta: {
                  ...meta,
                  reviewer: profile?.display_name || 'annotator',
                },
              });

        const nextId = meta.is_update ? task.id : pickNextTaskId(res.tasks, task.id);
        applyWorkspace(res, nextId);
        if (!nextId && res.stats.pending === 0) {
          setStatusFilter('completed');
        }
        pushToast({
          tone: 'success',
          title: meta.is_update
            ? `Task #${task.task_number} annotation updated`
            : `Task #${task.task_number} verified & saved`,
          detail: meta.is_update
            ? 'Updated verified annotation.'
            : nextId
            ? 'Claimed next 30-second clip in Label Studio.'
            : 'All pending tasks in your queue are complete!',
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: 'Failed to submit annotation',
          detail: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setIsSubmitting(false);
      }
    },
    [applyWorkspace, isCloud, profile, project?.id, pushToast]
  );

  const handleSkipTask = useCallback(
    async (task: AudioTask) => {
      setIsSubmitting(true);
      try {
        const res =
          isCloud && profile
            ? await cloudApi.skipTask(profile, task.id, '', project?.id)
            : await reviewApi.skipTask(task.id);
        const nextId = pickNextTaskId(res.tasks, task.id);
        applyWorkspace(res, nextId);
        pushToast({
          tone: 'info',
          title: `Task #${task.task_number} skipped`,
          detail: isCloud ? 'Released lease and claimed next available clip.' : 'Moved to Skipped queue.',
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: 'Failed to skip task',
          detail: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setIsSubmitting(false);
      }
    },
    [applyWorkspace, isCloud, profile, project?.id, pushToast]
  );

  const handleRerunAsr = useCallback(
    async (taskId: string) => {
      setIsRerunningAsr(true);
      try {
        if (isCloud) {
          const targetTask = tasks.find((t) => t.id === taskId);
          if (!targetTask) throw new Error('Task not found');
          const modelUrl =
            project?.hf_model_url || pipelineConfig?.hfEndpointUrl || DEFAULT_HF_STT_MODEL;
          const language = project?.hf_language || pipelineConfig?.hfLanguage || 'auto';
          const result = await cloudApi.runHfSttForTask(targetTask, {
            hfModelUrl: modelUrl,
            hfLanguage: language,
          });
          setTasks((prev) =>
            prev.map((t) =>
              t.id === taskId
                ? {
                    ...t,
                    raw_asr_text: result.text,
                    verified_transcription: result.text,
                    asr_source: result.source,
                  }
                : t
            )
          );
          pushToast({
            tone: 'success',
            title: 'Hugging Face STT refreshed',
            detail: `Model: ${result.source}`,
          });
          return;
        }
        const res = await reviewApi.rerunAsr(taskId);
        applyWorkspace(res, taskId);
        pushToast({
          tone: 'info',
          title: 'ASR Hypothesis refreshed',
          detail: res.pipelineConfig.hfUseMockFallback
            ? 'Generated via Draft ASR fallback.'
            : 'Updated from Hugging Face Inference Endpoint.',
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: 'ASR refresh failed',
          detail: err instanceof Error ? err.message : 'Unknown error',
        });
      } finally {
        setIsRerunningAsr(false);
      }
    },
    [applyWorkspace, isCloud, pipelineConfig, project, pushToast, tasks]
  );

  const handleRescanDir = useCallback(async () => {
    if (isCloud) {
      await fetchInitialWorkspace();
      return;
    }
    setIsScanning(true);
    try {
      const res = await reviewApi.scanFolder(false);
      applyWorkspace(res);
      if (res.scanResult.error) {
        pushToast({
          tone: 'warning',
          title: 'Directory scan notice',
          detail: res.scanResult.error,
        });
      } else {
        pushToast({
          tone: 'success',
          title: `Scanned ${res.scanResult.scanned} audio clips`,
          detail:
            res.scanResult.added > 0
              ? `Added ${res.scanResult.added} new tasks to the queue.`
              : 'Queue is up to date.',
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Scan failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setIsScanning(false);
    }
  }, [applyWorkspace, fetchInitialWorkspace, isCloud, pushToast]);

  async function handleSaveConfig(payload: {
    freshAudioDir: string;
    hfEndpointUrl: string;
    hfApiToken?: string;
    hfLanguage: string;
    hfPrompt: string;
    hfUseMockFallback: boolean;
    mcpUrl: string;
    mcpAuthToken?: string;
    mcpConnected: boolean;
  }) {
    const res = await reviewApi.updateConfig(payload);
    applyWorkspace(res);
    pushToast({
      tone: res.scanResult.error ? 'warning' : 'success',
      title: 'Pipeline settings updated',
      detail:
        res.scanResult.error ||
        `Active cleaner: ${
          res.pipelineConfig.activeCleaner === 'mcp'
            ? 'Custom MCP Server'
            : 'Default Built-in Cleaner'
        }`,
    });
  }

  function handleChangeFilter(nextStatus: TaskStatus) {
    setStatusFilter(nextStatus);
    const firstInFilter = tasks.find((t) => t.status === nextStatus);
    if (firstInFilter) {
      setActiveTaskId(firstInFilter.id);
    }
  }

  function handleJumpToTask(taskId: string) {
    const found = tasks.find((t) => t.id === taskId);
    if (found) {
      setStatusFilter(found.status);
      setActiveTaskId(found.id);
      setActiveView('review');
    }
  }

  const handleInspectByObjectId = useCallback(
    async (objectId: string) => {
      const existing = tasks.find((t) => t.object_id === objectId || t.id === objectId);
      if (existing) {
        setStatusFilter(existing.status);
        setActiveTaskId(existing.id);
        setActiveView('review');
        return;
      }
      if (!isCloud) {
        pushToast({ tone: 'warning', title: 'Task not in local queue', detail: objectId });
        return;
      }
      try {
        const fetched = await cloudApi.fetchTaskByObjectIdOrId(objectId);
        if (!fetched) {
          pushToast({
            tone: 'warning',
            title: 'Task not yet seeded in Supabase',
            detail: `Algolia record ${objectId} has not been imported into the active project.`,
          });
          return;
        }
        setTasks((prev) => [fetched, ...prev.filter((t) => t.id !== fetched.id)]);
        setStatusFilter(fetched.status);
        setActiveTaskId(fetched.id);
        setActiveView('review');
      } catch (err) {
        pushToast({
          tone: 'error',
          title: 'Failed to load task',
          detail: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    },
    [isCloud, pushToast, tasks]
  );

  async function handleExportCsv() {
    if (stats.completed === 0) return;
    try {
      if (isCloud) {
        await cloudApi.exportVerifiedCsv();
      } else {
        reviewApi.downloadDatasetCsv();
      }
      pushToast({
        tone: 'success',
        title: `Exported ${stats.completed} verified annotations`,
        detail: 'Downloaded audio_label_verified_dataset.csv',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'CSV export failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  async function handleExportJsonl() {
    if (stats.completed === 0) return;
    try {
      if (isCloud) {
        await cloudApi.exportAnnotationsJsonl();
      } else {
        reviewApi.downloadAnnotationsJsonl();
      }
      pushToast({
        tone: 'success',
        title: `Exported ${stats.completed} annotations`,
        detail: 'Downloaded annotations.jsonl',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'JSONL export failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  if (authLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-background text-sm text-muted-foreground">
        Checking session...
      </div>
    );
  }

  if (isCloud && !user) {
    return <LoginPage />;
  }

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-background text-sm text-muted-foreground">
        Loading workspace...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="h-screen flex items-center justify-center bg-background p-6">
        <div className="clay-card max-w-md w-full p-8 text-center space-y-4">
          <h1 className="font-display text-lg font-bold text-foreground">
            Unable to Load Review Queue
          </h1>
          <p className="text-xs text-muted-foreground">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchInitialWorkspace()}
            className="clay-btn-primary px-5 py-2.5 text-xs font-semibold cursor-pointer"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const isStaff = !profile || profile.role === 'admin' || profile.role === 'qa';

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-background text-foreground">
      <TopBar
        projectName={project?.name || 'Audio Review'}
        projects={projects}
        activeProjectId={selectedProjectId || project?.id || null}
        onSelectProject={(id) => {
          setSelectedProjectId(id);
          setActiveTaskId(null);
        }}
        activeTask={activeTask}
        stats={stats}
        pipelineConfig={pipelineConfig}
        theme={theme}
        sidebarCollapsed={sidebarCollapsed}
        isScanning={isScanning}
        isCloud={isCloud}
        profile={profile}
        activeView={activeView}
        onChangeView={setActiveView}
        onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onRescanDir={() => void handleRescanDir()}
        onOpenSettings={() => setSettingsOpen(true)}
        onExportCsv={() => void handleExportCsv()}
        onExportJsonl={() => void handleExportJsonl()}
        onSignOut={() => void signOut()}
      />

      {activeView === 'voice' && profile ? (
        <div className="flex-1 flex min-h-0 overflow-y-auto">
          <VoiceArtistPortal profile={profile} onNotify={pushToast} />
        </div>
      ) : activeView === 'qa' && isStaff ? (
        <div className="flex-1 flex min-h-0 overflow-y-auto">
          <AlgoliaQaInspector
            projectId={project?.id}
            onInspectTaskByObjectId={handleInspectByObjectId}
            onNotify={pushToast}
          />
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <Sidebar
            collapsed={sidebarCollapsed}
            tasks={tasks}
            activeTaskId={activeTaskId}
            statusFilter={statusFilter}
            stats={stats}
            freshAudioDir={pipelineConfig?.freshAudioDir || './fresh_audio'}
            isScanning={isScanning}
            canScan={!isCloud && isStaff}
            onChangeFilter={handleChangeFilter}
            onSelectTask={setActiveTaskId}
            onRescanDir={() => void handleRescanDir()}
            onCloseMobile={() => setSidebarCollapsed(true)}
          />

          {/* Main Embedded Label Studio Workspace */}
          <main
            className={`flex-1 flex flex-col min-w-0 p-3 sm:p-4 pt-2 ${
              sidebarCollapsed ? '' : 'lg:pl-1'
            } overflow-hidden`}
          >
            <div className="flex-1 flex flex-col min-h-0 overflow-y-auto pr-0.5 sm:pr-1">
              {activeTask ? (
                <div className="max-w-[1220px] w-full mx-auto pb-4">
                  <LabelStudioPanel
                    task={activeTask}
                    isSubmitting={isSubmitting}
                    isRerunningAsr={isRerunningAsr}
                    onSubmitAnnotation={handleSubmitAnnotation}
                    onSkipTask={handleSkipTask}
                    onRerunAsr={handleRerunAsr}
                  />
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center p-6">
                  <div className="clay-card max-w-lg w-full text-center p-10 space-y-5">
                    <div className="w-16 h-16 rounded-[20px] bg-primary text-primary-foreground flex items-center justify-center mx-auto shadow-[var(--clay-shadow-primary)]">
                      <CheckCircle2 className="w-8 h-8" />
                    </div>

                    <div>
                      <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">
                        Queue Complete
                      </h1>
                      <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
                        All available clips in{' '}
                        <span className="font-mono text-foreground">{project?.name}</span> have been
                        processed ({stats.completed} completed, {stats.skipped} skipped).
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                      {stats.skipped > 0 && (
                        <button
                          type="button"
                          onClick={() => handleChangeFilter('skipped')}
                          className="clay-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold cursor-pointer"
                        >
                          <SkipForward className="w-4 h-4 text-accent" />
                          <span>Review Skipped ({stats.skipped})</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleRescanDir()}
                        disabled={isScanning}
                        className="clay-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-4 h-4 text-primary ${isScanning ? 'animate-spin' : ''}`}
                        />
                        <span>{isCloud ? 'Check for New Tasks' : 'Scan Folder'}</span>
                      </button>

                      {isStaff && (
                        <button
                          type="button"
                          onClick={() => void handleExportCsv()}
                          disabled={stats.completed === 0}
                          className="clay-btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold cursor-pointer disabled:opacity-45"
                        >
                          <FileSpreadsheet className="w-4 h-4" />
                          <span>Export CSV ({stats.completed})</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {isStaff && (
              <DatasetDrawer
                rows={datasetRows}
                onJumpToTask={handleJumpToTask}
                onExportCsv={() => void handleExportCsv()}
              />
            )}
          </main>
        </div>
      )}

      {settingsOpen && pipelineConfig && !isCloud && (
        <SettingsModal
          config={pipelineConfig}
          onSave={handleSaveConfig}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {settingsOpen && isCloud && project && profile && (
        <CloudSttModal
          projectName={project.name}
          initialModelUrl={
            project.hf_model_url || pipelineConfig?.hfEndpointUrl || DEFAULT_HF_STT_MODEL
          }
          initialLanguage={project.hf_language || pipelineConfig?.hfLanguage || 'auto'}
          pendingCount={stats.pending}
          onSave={async (payload) => {
            await cloudApi.saveProjectSttConfig(project.id, payload);
            setProject((prev) =>
              prev
                ? { ...prev, hf_model_url: payload.hfModelUrl, hf_language: payload.hfLanguage }
                : prev
            );
            setPipelineConfig((prev) =>
              prev
                ? {
                    ...prev,
                    hfEndpointUrl: payload.hfModelUrl,
                    hfLanguage: payload.hfLanguage,
                  }
                : prev
            );
            pushToast({
              tone: 'success',
              title: 'STT model updated',
              detail: `Active model: ${payload.hfModelUrl}`,
            });
          }}
          onBatchTranscribe={async (payload) => {
            const res = await cloudApi.batchPreTranscribePending(profile, project.id, payload);
            await fetchInitialWorkspace();
            return res;
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* Clay Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2.5 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="clay-card-sm px-4 py-3 flex items-start gap-3 text-xs"
            >
              {t.tone === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              ) : (
                <Info
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    t.tone === 'warning'
                      ? 'text-accent'
                      : t.tone === 'error'
                      ? 'text-destructive'
                      : 'text-primary'
                  }`}
                />
              )}
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-foreground">{t.title}</p>
                {t.detail && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">{t.detail}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
