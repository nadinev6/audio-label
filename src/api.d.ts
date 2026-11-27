export interface LabelStudioHealth {
  base_url?: string;
  project_id?: string;
  api_key_present?: boolean;
  configured?: boolean;
}

export interface LabelStudioTask {
  id: string;
  audio_url: string;
  dataset_id?: string;
  meta?: Record<string, string>;
}

export interface LabelStudioImportRequest {
  project_id?: string;
  assignee?: string;
  tasks: LabelStudioTask[];
}

export interface LabelStudioImportResult {
  ok?: boolean;
  project_id?: string;
  tasks: LabelStudioTask[];
}

export interface LabelStudioExportRequest {
  project_id?: string;
}

export interface LabelStudioExportRow {
  task_id: string;
  audio_url?: string;
}

export interface LabelStudioExportResult {
  ok?: boolean;
  project_id?: string;
  count: number;
  rows: LabelStudioExportRow[];
}

export interface LabelStudioApi {
  health: () => Promise<LabelStudioHealth>;
  import: (data: LabelStudioImportRequest) => Promise<LabelStudioImportResult>;
  export: (data: LabelStudioExportRequest) => Promise<LabelStudioExportResult>;
}

export const api: {
  labelStudio: LabelStudioApi;
};