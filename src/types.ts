export type TaskStatus = 'pending' | 'skipped' | 'completed';

export type CleanerMode = 'builtin' | 'mcp';

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  created_at: string;
}

export interface EnrichmentMetadata {
  cleaner_method: CleanerMode;
  sample_rate: number;
  channels: number;
  peak_db: number;
  snr_db: number;
  [key: string]: string | number;
}

export interface LabelStudioResultItem {
  id?: string;
  from_name: string;
  to_name: string;
  type: string;
  value: Record<string, unknown>;
}

export interface LabelStudioPrediction {
  id?: number;
  model_version?: string;
  score?: number;
  result: LabelStudioResultItem[];
}

export interface LabelStudioAnnotation {
  id: string;
  pk?: string | null;
  result: LabelStudioResultItem[];
}

export interface LabelStudioTask {
  id: number;
  task_id?: string;
  data: {
    audio: string;
    task_id?: string;
    filename?: string;
    start_time?: number;
    end_time?: number;
    duration?: number;
    cleaner_method?: CleanerMode;
  };
  predictions: LabelStudioPrediction[];
  annotations: LabelStudioAnnotation[];
}

export interface AudioTask {
  id: string;
  task_number: number;
  sequence_index: number;
  project_id: string;
  filename: string;
  source_file: string;
  audio_path: string;
  start_time: number;
  end_time: number;
  duration: number;
  status: TaskStatus;
  cleaner_method: CleanerMode;
  enrichment_metadata: EnrichmentMetadata;
  metadata_tags: string[];
  raw_asr_text: string;
  verified_transcription: string;
  asr_source: string;
  asr_confidence: number;
  reviewer: string | null;
  created_at: string;
  updated_at: string;
  label_studio_task?: LabelStudioTask;
}

export interface DatasetRow {
  task_id: string;
  task_number: number;
  audio_path: string;
  filename: string;
  start_time: number;
  end_time: number;
  raw_asr_text: string;
  verified_transcription: string;
  enrichment_metadata: string;
  reviewer: string;
  updated_at: string;
}

export interface PipelineConfigState {
  freshAudioDir: string;
  hfEndpointUrl: string;
  hfHasToken: boolean;
  hfLanguage: string;
  hfPrompt: string;
  hfUseMockFallback: boolean;
  mcpUrl: string;
  mcpConnected: boolean;
  activeCleaner: CleanerMode;
}

export interface WorkspaceStats {
  total: number;
  pending: number;
  skipped: number;
  completed: number;
}

export interface WorkspaceResponse {
  project: ProjectRecord;
  projects: ProjectRecord[];
  tasks: AudioTask[];
  stats: WorkspaceStats;
  datasetRows: DatasetRow[];
  pipelineConfig: PipelineConfigState;
}

export interface ToastNotice {
  id: string;
  title: string;
  detail?: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}
