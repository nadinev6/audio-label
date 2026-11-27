import type { LabelStudioTask, WorkspaceResponse } from '../types';

async function jsonFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

export const reviewApi = {
  getWorkspace: () => jsonFetch<WorkspaceResponse>('/api/workspace'),

  getTasks: () =>
    jsonFetch<{ tasks: LabelStudioTask[]; total: number }>('/api/tasks'),

  scanFolder: (forceReprocessPending = false) =>
    jsonFetch<WorkspaceResponse & { scanResult: { scanned: number; added: number; error?: string } }>(
      '/api/pipeline/scan',
      {
        method: 'POST',
        body: JSON.stringify({ forceReprocessPending }),
      }
    ),

  updateConfig: (payload: {
    freshAudioDir: string;
    hfEndpointUrl: string;
    hfApiToken?: string;
    hfLanguage: string;
    hfPrompt: string;
    hfUseMockFallback: boolean;
    mcpUrl: string;
    mcpAuthToken?: string;
    mcpConnected: boolean;
  }) =>
    jsonFetch<WorkspaceResponse & { scanResult: { scanned: number; added: number; error?: string } }>(
      '/api/pipeline/config',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  testMcp: (mcpUrl: string, mcpAuthToken: string) =>
    jsonFetch<{ ok: boolean; detail: string }>('/api/pipeline/test-mcp', {
      method: 'POST',
      body: JSON.stringify({ mcpUrl, mcpAuthToken }),
    }),

  submitAnnotation: (payload: {
    task_id: string | number;
    annotation: Record<string, unknown>;
    meta?: Record<string, unknown>;
  }) =>
    jsonFetch<WorkspaceResponse>('/api/annotations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitTask: (
    taskId: string,
    payload: {
      verified_transcription: string;
      metadata_tags: string[];
      reviewer?: string;
    }
  ) =>
    jsonFetch<WorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  skipTask: (taskId: string) =>
    jsonFetch<WorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/skip`, {
      method: 'POST',
    }),

  requeueTask: (taskId: string) =>
    jsonFetch<WorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/requeue`, {
      method: 'POST',
    }),

  rerunAsr: (taskId: string) =>
    jsonFetch<WorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/rerun-asr`, {
      method: 'POST',
    }),

  downloadDatasetCsv: () => {
    const a = document.createElement('a');
    a.href = '/api/export.csv';
    a.download = 'audio_label_verified_dataset.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },

  saveToNewCsv: async (payload: {
    filename?: string;
    currentTask?: {
      task_id: string;
      corrected_text: string;
      tags?: string[];
    };
  }) => {
    const res = await jsonFetch<
      WorkspaceResponse & {
        ok: boolean;
        filename: string;
        savedPath: string;
        rowCount: number;
        csv: string;
      }
    >('/api/export/new-csv', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    return res;
  },

  downloadAnnotationsJsonl: () => {
    const a = document.createElement('a');
    a.href = '/api/export.jsonl';
    a.download = 'annotations.jsonl';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },
};

const THEME_KEY = 'als_clay_theme_v1';

export function loadThemePreference(): 'dark' | 'light' {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function persistThemePreference(theme: 'dark' | 'light'): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore storage errors
  }
}
