export type TaskStatus = 'pending' | 'skipped' | 'completed';

export type CleanerMode = 'builtin' | 'mcp';

export interface ProjectRecord {
  id: string;
  slug?: string;
  name: string;
  description: string;
  region?: string;
  target_dialects?: string[];
  hf_model_url?: string;
  hf_language?: string;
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
  id?: number | string;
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
  annotations?: LabelStudioAnnotation[];
}

export interface AudioTask {
  id: string;
  task_number: number;
  sequence_index: number;
  project_id: string;
  object_id?: string;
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
  asr_confidence: number | null;
  reviewer: string | null;
  required_annotations?: number;
  completed_annotations?: number;
  is_iaa?: boolean;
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

export type UserRole = 'admin' | 'qa' | 'labeler' | 'voice_artist' | 'both';

export interface UserProfile {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  country?: string;
  dialects?: string[];
  languages: string[];
}

export interface PromptItemRecord {
  id: string;
  deck_id: string;
  sequence_number: number;
  prompt_text: string;
  notes: string;
  target_recordings: number;
  completed_recordings: number;
  created_at: string;
}

export interface PromptDeckRecord {
  id: string;
  project_id: string | null;
  title: string;
  country: string;
  dialect: string;
  description: string;
  active: boolean;
  created_at: string;
  items: PromptItemRecord[];
}

export interface VoiceUploadRecord {
  id: string;
  artist_id: string;
  r2_key: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  duration_s: number | null;
  country?: string;
  dialects?: string[];
  language: string;
  accent: string;
  gender: string;
  age_group: string;
  domain: string;
  recording_environment?: string;
  prompt_item_id?: string | null;
  prompt_text?: string;
  consent_granted: boolean;
  consent_version: string;
  notes: string;
  status: 'uploaded' | 'cleaning' | 'queued' | 'rejected';
  created_at: string;
}

export interface IaaAnnotationPair {
  task_id: string;
  task_number: number;
  filename: string;
  audio_path: string;
  raw_asr_text: string;
  annotations: {
    id: string;
    reviewer_id: string;
    reviewer_name: string;
    verified_transcription: string;
    metadata_tags: string[];
    time_spent_ms: number;
    qa_status: 'submitted' | 'approved' | 'rejected';
    submitted_at: string;
  }[];
}

export interface WorkspaceResponse {
  project: ProjectRecord;
  projects?: ProjectRecord[];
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
