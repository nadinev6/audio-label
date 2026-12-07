import { R2_WORKER_URL, SUPABASE_STORAGE_BUCKET, supabase } from './supabase';
import type {
  AudioTask,
  DatasetRow,
  IaaAnnotationPair,
  ProjectRecord,
  UserProfile,
  VoiceUploadRecord,
  WorkspaceResponse,
} from '../types';

function requireSupabase() {
  if (!supabase) {
    throw new Error('Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
  return supabase;
}

export function computeWordEditDistance(a: string, b: string): number {
  const wordsA = a.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const wordsB = b.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const m = wordsA.length;
  const n = wordsB.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = wordsA[i - 1] === wordsB[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

export function computeWordAgreementPct(a: string, b: string): number {
  const wordsA = a.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const wordsB = b.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const maxLen = Math.max(wordsA.length, wordsB.length);
  if (maxLen === 0) return 100;
  const dist = computeWordEditDistance(a, b);
  return Math.max(0, Math.round((1 - dist / maxLen) * 100));
}

async function getAccessToken(): Promise<string> {
  const client = requireSupabase();
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Not signed in');
  return token;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'recording.webm';
}

export async function signR2Keys(keys: string[]): Promise<Record<string, string>> {
  const uniqueKeys = Array.from(
    new Set(keys.filter((k) => k && !/^https?:\/\//i.test(k)).map((k) => k.replace(/^\/+/, '')))
  );
  if (uniqueKeys.length === 0) return {};

  // Optional external Worker override if configured
  if (R2_WORKER_URL) {
    const token = await getAccessToken();
    const resp = await fetch(`${R2_WORKER_URL}/sign-audio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ keys: uniqueKeys }),
    });
    if (!resp.ok) {
      console.warn('Failed to sign Worker audio keys:', resp.status);
      return {};
    }
    const data = (await resp.json()) as { urls?: Record<string, string> };
    return data.urls || {};
  }

  // Default: Supabase Storage private bucket signed URLs (2-hour TTL, native Range seeking)
  const client = requireSupabase();
  const { data, error } = await client.storage
    .from(SUPABASE_STORAGE_BUCKET)
    .createSignedUrls(uniqueKeys, 7200);

  if (error || !data) {
    console.warn('Failed to sign Supabase Storage keys:', error?.message);
    return {};
  }

  const out: Record<string, string> = {};
  for (const item of data) {
    if (item.path && item.signedUrl) {
      out[item.path] = item.signedUrl;
    }
  }
  return out;
}

interface RawTaskRow {
  id: string;
  task_number: number;
  sequence_index: number;
  project_id: string;
  object_id?: string;
  filename: string;
  source_file: string;
  audio_key: string;
  audio_url: string;
  start_time: number;
  end_time: number;
  duration: number;
  status: 'pending' | 'skipped' | 'completed' | 'flagged';
  cleaner_method: 'builtin' | 'mcp';
  enrichment_metadata: Record<string, string | number>;
  metadata_tags: string[];
  raw_asr_text: string;
  asr_source: string;
  asr_confidence: number | null;
  required_annotations: number;
  completed_annotations: number;
  created_at: string;
  updated_at: string;
}

function mapTaskRow(
  row: RawTaskRow,
  signedMap: Record<string, string>,
  myAnnotation?: { verified_transcription: string; reviewer_id: string }
): AudioTask {
  const directUrl = row.audio_url && /^https?:\/\//i.test(row.audio_url) ? row.audio_url : '';
  const resolvedUrl = directUrl || signedMap[row.audio_key] || row.audio_url || row.audio_key;

  return {
    id: row.id,
    task_number: row.task_number,
    sequence_index: row.sequence_index,
    project_id: row.project_id,
    object_id: row.object_id,
    filename: row.filename,
    source_file: row.source_file || row.filename,
    audio_path: resolvedUrl,
    start_time: Number(row.start_time || 0),
    end_time: Number(row.end_time || row.duration || 30),
    duration: Number(row.duration || 30),
    status: row.status === 'flagged' ? 'pending' : row.status,
    cleaner_method: row.cleaner_method || 'builtin',
    enrichment_metadata: {
      cleaner_method: row.cleaner_method || 'builtin',
      sample_rate: Number(row.enrichment_metadata?.sample_rate || 16000),
      channels: Number(row.enrichment_metadata?.channels || 1),
      peak_db: Number(row.enrichment_metadata?.peak_db || -6),
      snr_db: Number(row.enrichment_metadata?.snr_db || 25),
      ...row.enrichment_metadata,
    },
    metadata_tags: Array.isArray(row.metadata_tags) ? row.metadata_tags : [],
    raw_asr_text: row.raw_asr_text || '',
    verified_transcription: myAnnotation?.verified_transcription || row.raw_asr_text || '',
    asr_source: row.asr_source || 'offline_whisper',
    asr_confidence: row.asr_confidence,
    reviewer: myAnnotation?.reviewer_id || null,
    required_annotations: row.required_annotations,
    completed_annotations: row.completed_annotations,
    is_iaa: (row.required_annotations || 1) >= 2,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const cloudApi = {
  async getWorkspace(profile: UserProfile, preferredProjectId?: string | null): Promise<WorkspaceResponse> {
    const client = requireSupabase();

    const { data: projectRows, error: projErr } = await client
      .from('projects')
      .select('*')
      .eq('active', true)
      .order('created_at', { ascending: true });

    if (projErr) throw new Error(projErr.message);

    const matchedProject = preferredProjectId
      ? projectRows?.find((p) => p.id === preferredProjectId)
      : profile.country
      ? projectRows?.find(
          (p) =>
            typeof p.region === 'string' &&
            p.region.toLowerCase() === profile.country!.toLowerCase()
        )
      : undefined;

    const project: ProjectRecord = matchedProject || projectRows?.[0] || {
      id: 'default',
      name: 'Audio Label Cloud',
      description: 'No active project seeded yet',
      created_at: new Date().toISOString(),
    };

    const activeProjectUuid = matchedProject?.id ?? projectRows?.[0]?.id ?? null;

    const { data: statsData, error: statsErr } = await client.rpc('get_workspace_stats', {
      p_project_id: activeProjectUuid,
    });
    if (statsErr) throw new Error(statsErr.message);

    // Claim next task for roles allowed to label ('labeler', 'both', 'qa', 'admin')
    let claimedRows: RawTaskRow[] = [];
    if (activeProjectUuid && ['labeler', 'both', 'qa', 'admin'].includes(profile.role)) {
      const { data: claimed, error: claimErr } = await client.rpc('claim_next_task', {
        p_project_id: activeProjectUuid,
      });
      if (claimErr) throw new Error(claimErr.message);
      claimedRows = (claimed as RawTaskRow[] | null) || [];
    }

    // Fetch recent tasks visible to this user
    let visibleRows: RawTaskRow[] = [];
    if (activeProjectUuid) {
      const { data: tRows, error: tErr } = await client
        .from('tasks')
        .select('*')
        .eq('project_id', activeProjectUuid)
        .order('updated_at', { ascending: false })
        .limit(profile.role === 'admin' || profile.role === 'qa' ? 100 : 30);

      if (tErr) throw new Error(tErr.message);
      visibleRows = (tRows as RawTaskRow[] | null) || [];
    }

    // Merge claimed task at top
    const rowById = new Map<string, RawTaskRow>();
    for (const r of claimedRows) rowById.set(r.id, r);
    for (const r of visibleRows) {
      if (!rowById.has(r.id)) rowById.set(r.id, r);
    }
    const mergedRows = Array.from(rowById.values());

    // Fetch user's own annotations for these tasks
    const taskIds = mergedRows.map((r) => r.id);
    const myAnnotationMap = new Map<
      string,
      { verified_transcription: string; reviewer_id: string; updated_at: string }
    >();
    const datasetRows: DatasetRow[] = [];

    if (taskIds.length > 0) {
      let annQuery = client
        .from('annotations')
        .select('task_id, reviewer_id, verified_transcription, updated_at')
        .in('task_id', taskIds)
        .order('updated_at', { ascending: false });

      if (profile.role === 'labeler' || profile.role === 'both') {
        annQuery = annQuery.eq('reviewer_id', profile.id);
      }

      const { data: annRows } = await annQuery;
      for (const a of annRows || []) {
        if (!myAnnotationMap.has(a.task_id)) {
          myAnnotationMap.set(a.task_id, a);
        }
        const t = rowById.get(a.task_id);
        if (t) {
          datasetRows.push({
            task_id: a.task_id,
            task_number: t.task_number,
            audio_path: t.audio_url || t.audio_key,
            filename: t.filename,
            start_time: Number(t.start_time || 0),
            end_time: Number(t.end_time || t.duration || 30),
            raw_asr_text: t.raw_asr_text || '',
            verified_transcription: a.verified_transcription || '',
            enrichment_metadata: JSON.stringify(t.enrichment_metadata || {}),
            reviewer: a.reviewer_id,
            updated_at: a.updated_at,
          });
        }
      }
    }

    // Sign R2 keys in one batch request
    const signedMap = await signR2Keys(mergedRows.map((r) => r.audio_key));
    const tasks = mergedRows.map((row) => mapTaskRow(row, signedMap, myAnnotationMap.get(row.id)));

    const statsObj = (statsData || {}) as Record<string, number>;

    return {
      project,
      projects: projectRows || [project],
      tasks,
      stats: {
        total: Number(statsObj.total || 0),
        pending: Number(statsObj.pending || 0),
        skipped: Number(statsObj.skipped || 0),
        completed: Number(statsObj.completed || 0),
      },
      datasetRows,
      pipelineConfig: {
        freshAudioDir: `Supabase Storage (${SUPABASE_STORAGE_BUCKET})`,
        hfEndpointUrl: '',
        hfHasToken: false,
        hfLanguage: 'auto',
        hfPrompt: '',
        hfUseMockFallback: true,
        mcpUrl: '',
        mcpConnected: false,
        activeCleaner: 'builtin',
      },
    };
  },

  async submitAnnotation(
    profile: UserProfile,
    task: AudioTask,
    annotationPayload: Record<string, unknown>,
    meta: { is_update: boolean; time_spent_ms: number; warnings?: unknown[] }
  ): Promise<WorkspaceResponse> {
    const client = requireSupabase();
    const verifiedText = String(annotationPayload.verified_transcription || '').trim();
    const lsResult = Array.isArray(annotationPayload.result) ? annotationPayload.result : [];
    const extractedTags = new Set<string>(task.metadata_tags || []);
    for (const item of lsResult as Array<{ type?: string; value?: { labels?: string[] } }>) {
      if (item?.type === 'labels' && Array.isArray(item.value?.labels)) {
        item.value.labels.forEach((l) => extractedTags.add(String(l)));
      }
    }

    const editDistance = computeWordEditDistance(task.raw_asr_text || '', verifiedText);

    const { error } = await client.rpc('submit_task_annotation', {
      p_task_id: task.id,
      p_verified_transcription: verifiedText,
      p_ls_result: lsResult,
      p_metadata_tags: Array.from(extractedTags),
      p_edit_distance: editDistance,
      p_time_spent_ms: Math.round(meta.time_spent_ms || 0),
      p_validation_warnings: meta.warnings || [],
    });

    if (error) throw new Error(error.message);
    return this.getWorkspace(profile, task.project_id);
  },

  async skipTask(profile: UserProfile, taskId: string, reason = '', projectId?: string | null): Promise<WorkspaceResponse> {
    const client = requireSupabase();
    const { error } = await client.rpc('skip_claimed_task', {
      p_task_id: taskId,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    return this.getWorkspace(profile, projectId);
  },

  async requeueTask(profile: UserProfile, taskId: string): Promise<WorkspaceResponse> {
    const client = requireSupabase();
    const { error } = await client.rpc('requeue_task', { p_task_id: taskId });
    if (error) throw new Error(error.message);
    return this.getWorkspace(profile);
  },

  async fetchTaskByObjectIdOrId(idOrObjectId: string): Promise<AudioTask | null> {
    const client = requireSupabase();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      idOrObjectId
    );
    const { data, error } = await client
      .from('tasks')
      .select('*')
      .eq(isUuid ? 'id' : 'object_id', idOrObjectId)
      .maybeSingle();

    if (error || !data) return null;
    const row = data as RawTaskRow;
    const signedMap = await signR2Keys([row.audio_key]);
    return mapTaskRow(row, signedMap);
  },

  async getIaaPairs(projectId?: string): Promise<IaaAnnotationPair[]> {
    const client = requireSupabase();
    const { data, error } = await client.rpc('get_iaa_pairs', {
      p_project_id: projectId ?? null,
      p_limit: 100,
    });
    if (error) throw new Error(error.message);
    const pairs = (data as IaaAnnotationPair[] | null) || [];
    const signedMap = await signR2Keys(pairs.map((p) => p.audio_path));
    return pairs.map((p) => ({
      ...p,
      audio_path: signedMap[p.audio_path] || p.audio_path,
    }));
  },

  async setAnnotationQaStatus(
    annotationId: string,
    qaStatus: 'submitted' | 'approved' | 'rejected',
    qaNotes = ''
  ): Promise<void> {
    const client = requireSupabase();
    const { error } = await client.rpc('set_annotation_qa_status', {
      p_annotation_id: annotationId,
      p_qa_status: qaStatus,
      p_qa_notes: qaNotes,
    });
    if (error) throw new Error(error.message);
  },

  async uploadVoiceClip(
    profile: UserProfile,
    file: File,
    meta: {
      duration_s: number | null;
      country: string;
      dialects: string[];
      language: string;
      accent: string;
      gender: string;
      age_group: string;
      domain: string;
      consent_granted: boolean;
      notes: string;
    }
  ): Promise<VoiceUploadRecord> {
    if (!meta.consent_granted) {
      throw new Error('Recording consent is required before uploading.');
    }

    const client = requireSupabase();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeName = sanitizeFilename(file.name);
    const mimeType = file.type || 'audio/webm';
    let storageKey = `voice-uploads/${profile.id}/${timestamp}_${safeName}`;
    let fileSizeBytes = file.size;

    if (R2_WORKER_URL) {
      const token = await getAccessToken();
      const form = new FormData();
      form.append('file', file, file.name);
      const uploadResp = await fetch(`${R2_WORKER_URL}/uploads/voice`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      if (!uploadResp.ok) {
        const err = await uploadResp.json().catch(() => ({}));
        throw new Error(err.detail || `Audio upload failed (HTTP ${uploadResp.status})`);
      }
      const uploaded = (await uploadResp.json()) as {
        r2_key: string;
        file_size_bytes: number;
      };
      storageKey = uploaded.r2_key;
      fileSizeBytes = uploaded.file_size_bytes;
    } else {
      const { error: uploadErr } = await client.storage
        .from(SUPABASE_STORAGE_BUCKET)
        .upload(storageKey, file, {
          contentType: mimeType,
          upsert: false,
        });
      if (uploadErr) {
        throw new Error(`Supabase Storage upload failed: ${uploadErr.message}`);
      }
    }

    const insertPayload: Record<string, unknown> = {
      artist_id: profile.id,
      r2_key: storageKey,
      original_filename: safeName,
      mime_type: mimeType,
      file_size_bytes: fileSizeBytes,
      duration_s: meta.duration_s,
      country: meta.country,
      dialects: meta.dialects,
      language: meta.language,
      accent: meta.accent,
      gender: meta.gender,
      age_group: meta.age_group,
      domain: meta.domain,
      consent_granted: true,
      consent_version: 'v1-2026',
      notes: meta.notes,
      status: 'uploaded',
    };

    let { data, error } = await client
      .from('voice_uploads')
      .insert(insertPayload)
      .select('*')
      .single();

    // Graceful fallback if migration 003 hasn't been applied yet
    if (error && error.message.toLowerCase().includes('column')) {
      delete insertPayload.country;
      delete insertPayload.dialects;
      const retry = await client
        .from('voice_uploads')
        .insert(insertPayload)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) throw new Error(error.message);
    return data as VoiceUploadRecord;
  },

  async listVoiceUploads(): Promise<VoiceUploadRecord[]> {
    const client = requireSupabase();
    const { data, error } = await client
      .from('voice_uploads')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return (data as VoiceUploadRecord[] | null) || [];
  },

  async exportVerifiedCsv(): Promise<void> {
    const client = requireSupabase();
    const { data, error } = await client
      .from('annotations')
      .select(
        'id, task_id, reviewer_id, verified_transcription, metadata_tags, edit_distance, time_spent_ms, qa_status, submitted_at, tasks(task_number, object_id, filename, audio_key, start_time, end_time, duration, raw_asr_text)'
      )
      .neq('qa_status', 'rejected')
      .order('submitted_at', { ascending: false })
      .limit(10000);

    if (error) throw new Error(error.message);

    const headers = [
      'annotation_id',
      'task_id',
      'task_number',
      'object_id',
      'filename',
      'audio_key',
      'start_time',
      'end_time',
      'duration',
      'raw_asr_text',
      'verified_transcription',
      'metadata_tags',
      'edit_distance',
      'time_spent_ms',
      'qa_status',
      'reviewer_id',
      'submitted_at',
    ];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [headers.join(',')];

    for (const row of data || []) {
      const t = (Array.isArray(row.tasks) ? row.tasks[0] : row.tasks) as Record<
        string,
        unknown
      > | null;
      lines.push(
        [
          row.id,
          row.task_id,
          t?.task_number ?? '',
          t?.object_id ?? '',
          t?.filename ?? '',
          t?.audio_key ?? '',
          t?.start_time ?? '',
          t?.end_time ?? '',
          t?.duration ?? '',
          t?.raw_asr_text ?? '',
          row.verified_transcription,
          JSON.stringify(row.metadata_tags || []),
          row.edit_distance,
          row.time_spent_ms,
          row.qa_status,
          row.reviewer_id,
          row.submitted_at,
        ]
          .map(esc)
          .join(',')
      );
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'audio_label_verified_dataset.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  async exportAnnotationsJsonl(): Promise<void> {
    const client = requireSupabase();
    const { data, error } = await client
      .from('annotations')
      .select('*')
      .neq('qa_status', 'rejected')
      .order('submitted_at', { ascending: false })
      .limit(10000);

    if (error) throw new Error(error.message);
    const content = (data || []).map((r) => JSON.stringify(r)).join('\n');
    const blob = new Blob([content], { type: 'application/x-ndjson;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'annotations.jsonl';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
};
