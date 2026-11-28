import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg']);

// ── Runtime Pipeline Configuration ────────────────────────────────────────
const pipelineConfig = {
  freshAudioDir: process.env.FRESH_AUDIO_DIR || path.join(__dirname, 'fresh_audio'),
  hfEndpointUrl:
    process.env.HF_ASR_ENDPOINT_URL ||
    'https://api-inference.huggingface.co/models/openai/whisper-large-v3',
  hfApiToken: process.env.HF_API_TOKEN || '',
  hfLanguage: process.env.HF_LANGUAGE || 'en',
  hfPrompt: process.env.HF_PROMPT || '',
  hfUseMockFallback: !process.env.HF_API_TOKEN,
  mcpUrl: process.env.MCP_SERVER_URL || '',
  mcpAuthToken: process.env.MCP_AUTH_TOKEN || '',
  mcpConnected: Boolean(process.env.MCP_SERVER_URL),
};

// ── In-memory Task Queue & Dataset Store (persisted to data/ on submit) ──
const projects = [
  {
    id: 'proj-field-asr',
    name: 'Naija & Field ASR Review',
    description: 'Pre-segmented 30s audio clips queued from FRESH_AUDIO_DIR',
    created_at: new Date().toISOString(),
  },
];

let activeProjectId = projects[0].id;
let taskSequence = 101;
const tasks = new Map(); // id -> TaskRecord
const taskOrder = []; // ordered task IDs
const datasetRows = new Map(); // task_id -> DatasetRow

function nowIso() {
  return new Date().toISOString();
}

function resolveAudioDir() {
  return path.resolve(pipelineConfig.freshAudioDir || path.join(__dirname, 'fresh_audio'));
}

// ── WAV Encoder & Parser (for >30s audio slicing & metadata inspection) ───
function encodeMonoWavBuffer(samples, sampleRate = 16000) {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), offset);
    offset += 2;
  }
  return buf;
}

function parsePcmWavInfo(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (
      buf.length < 44 ||
      buf.toString('ascii', 0, 4) !== 'RIFF' ||
      buf.toString('ascii', 8, 12) !== 'WAVE'
    ) {
      return null;
    }
    let offset = 12;
    let sampleRate = 16000;
    let channels = 1;
    let bitsPerSample = 16;
    let dataOffset = -1;
    let dataSize = 0;

    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      if (chunkId === 'fmt ' && offset + 24 <= buf.length) {
        channels = buf.readUInt16LE(offset + 10);
        sampleRate = buf.readUInt32LE(offset + 12);
        bitsPerSample = buf.readUInt16LE(offset + 22);
      } else if (chunkId === 'data') {
        dataOffset = offset + 8;
        dataSize = Math.min(chunkSize, buf.length - dataOffset);
        break;
      }
      offset += 8 + chunkSize + (chunkSize % 2);
    }

    if (dataOffset < 0 || sampleRate <= 0 || channels <= 0) return null;
    const bytesPerSample = Math.max(1, bitsPerSample / 8);
    const totalFrames = Math.floor(dataSize / (channels * bytesPerSample));
    const duration = Number((totalFrames / sampleRate).toFixed(2));

    let peak = 0;
    let sumSq = 0;
    let count = 0;
    if (bitsPerSample === 16) {
      const stride = Math.max(1, Math.floor(totalFrames / 4000));
      for (let f = 0; f < totalFrames; f += stride) {
        const sample = buf.readInt16LE(dataOffset + f * channels * 2) / 32768;
        const abs = Math.abs(sample);
        if (abs > peak) peak = abs;
        sumSq += sample * sample;
        count++;
      }
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0.12;
    const peakDb = peak > 0 ? Number((20 * Math.log10(peak)).toFixed(1)) : -6.0;
    const snrEstimate = Number(
      Math.min(34, Math.max(14, 28 + 20 * Math.log10(Math.max(0.01, rms)))).toFixed(1)
    );

    return {
      buf,
      sampleRate,
      channels,
      bitsPerSample,
      dataOffset,
      dataSize,
      totalFrames,
      duration,
      peakDb,
      snrEstimate,
    };
  } catch {
    return null;
  }
}

function inferTimeRangeFromFilename(filename, segmentIdx, duration) {
  const match = filename.match(/(\d{1,3})m(\d{2})s/i);
  if (match) {
    const start = Number(match[1]) * 60 + Number(match[2]);
    return { startTime: start, endTime: Number((start + duration).toFixed(2)) };
  }
  const start = segmentIdx * 30;
  return { startTime: start, endTime: Number((start + duration).toFixed(2)) };
}

// ── External Integrations (MCP Cleaning & HF ASR) ─────────────────────────
async function runBackendCleaningAndEnrichment(fileName, filePath, wavInfo) {
  const defaultMeta = {
    cleaner_method: 'builtin',
    sample_rate: wavInfo?.sampleRate || 16000,
    channels: wavInfo?.channels || 1,
    peak_db: wavInfo?.peakDb ?? null,
    snr_db: wavInfo?.snrEstimate ?? null,
  };

  const defaultTags = [
    'cleaner:default_16khz',
    ...(wavInfo?.sampleRate ? [`sr:${wavInfo.sampleRate}Hz`] : []),
    ...(wavInfo?.snrEstimate ? [`snr:${wavInfo.snrEstimate}dB`] : []),
  ];

  if (pipelineConfig.mcpConnected && pipelineConfig.mcpUrl.trim()) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (pipelineConfig.mcpAuthToken.trim()) {
        headers.Authorization = `Bearer ${pipelineConfig.mcpAuthToken.trim()}`;
      }
      const resp = await fetch(pipelineConfig.mcpUrl.trim(), {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          method: 'tools/call',
          params: {
            name: 'audio_clean_and_enrich',
            arguments: {
              file_name: fileName,
              file_path: filePath,
              ...defaultMeta,
            },
          },
        }),
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        const mcpTags = Array.isArray(data?.tags)
          ? data.tags.map(String)
          : ['cleaner:mcp_server'];
        return {
          cleanerMethod: 'mcp',
          tags: Array.from(new Set(mcpTags)),
          enrichmentMeta: {
            ...defaultMeta,
            cleaner_method: 'mcp',
            ...(data?.metadata || {}),
          },
        };
      }
    } catch {
      clearTimeout(timeout);
    }
  }

  return {
    cleanerMethod: 'builtin',
    tags: Array.from(new Set(defaultTags)),
    enrichmentMeta: defaultMeta,
  };
}

async function runBackendAsr(filePath) {
  const canCallHf =
    !pipelineConfig.hfUseMockFallback &&
    pipelineConfig.hfEndpointUrl.trim().length > 0 &&
    pipelineConfig.hfApiToken.trim().length > 0;

  if (!canCallHf) {
    return {
      text: '',
      source: 'unconfigured',
      confidence: null,
    };
  }

  try {
    const audioBytes = fs.readFileSync(filePath);
    const headers = {
      Authorization: `Bearer ${pipelineConfig.hfApiToken.trim()}`,
      'Content-Type': 'audio/wav',
    };
    if (pipelineConfig.hfLanguage && pipelineConfig.hfLanguage !== 'auto') {
      headers['X-Whisper-Language'] = pipelineConfig.hfLanguage;
    }
    const resp = await fetch(pipelineConfig.hfEndpointUrl.trim(), {
      method: 'POST',
      headers,
      body: audioBytes,
    });
    if (resp.ok) {
      const payload = await resp.json();
      const rawText = Array.isArray(payload)
        ? payload[0]?.text || ''
        : payload?.text || payload?.generated_text || '';
      return {
        text: String(rawText).trim(),
        source: 'huggingface',
        confidence: typeof payload?.confidence === 'number' ? payload.confidence : null,
      };
    }
  } catch (err) {
    console.warn(`HF ASR request failed for ${filePath}:`, err.message);
  }

  return {
    text: '',
    source: 'asr_error',
    confidence: null,
  };
}

// Slice >30s 16-bit PCM WAV files into sequential 30s segments inside .segments/
function expandAudioEntryToSegments(audioDir, fileName) {
  const fullPath = path.join(audioDir, fileName);
  const ext = path.extname(fileName).toLowerCase();
  if (ext !== '.wav') {
    return [
      {
        segmentFile: fileName,
        fullPath,
        audioUrl: `/audio/${encodeURIComponent(fileName)}`,
        duration: 30,
        wavInfo: null,
      },
    ];
  }

  const wavInfo = parsePcmWavInfo(fullPath);
  if (!wavInfo || wavInfo.duration <= 31 || wavInfo.bitsPerSample !== 16 || wavInfo.channels !== 1) {
    return [
      {
        segmentFile: fileName,
        fullPath,
        audioUrl: `/audio/${encodeURIComponent(fileName)}`,
        duration: wavInfo?.duration || 30,
        wavInfo,
      },
    ];
  }

  const segDir = path.join(audioDir, '.segments');
  fs.mkdirSync(segDir, { recursive: true });
  const framesPerChunk = 30 * wavInfo.sampleRate;
  const base = path.basename(fileName, ext);
  const out = [];
  let idx = 0;

  for (let startFrame = 0; startFrame < wavInfo.totalFrames; startFrame += framesPerChunk) {
    const endFrame = Math.min(wavInfo.totalFrames, startFrame + framesPerChunk);
    const frameCount = endFrame - startFrame;
    const chunkDur = Number((frameCount / wavInfo.sampleRate).toFixed(2));
    if (idx > 0 && chunkDur < 0.25) break;

    const startSec = Math.floor(startFrame / wavInfo.sampleRate);
    const mm = String(Math.floor(startSec / 60)).padStart(2, '0');
    const ss = String(startSec % 60).padStart(2, '0');
    const segName = `${base}_${mm}m${ss}s.wav`;
    const segPath = path.join(segDir, segName);

    if (!fs.existsSync(segPath)) {
      const floatSamples = new Float32Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        floatSamples[i] = wavInfo.buf.readInt16LE(wavInfo.dataOffset + (startFrame + i) * 2) / 32768;
      }
      fs.writeFileSync(segPath, encodeMonoWavBuffer(floatSamples, wavInfo.sampleRate));
    }

    const chunkInfo = parsePcmWavInfo(segPath);
    out.push({
      segmentFile: segName,
      fullPath: segPath,
      audioUrl: `/audio/.segments/${encodeURIComponent(segName)}`,
      duration: chunkDur,
      wavInfo: chunkInfo,
    });
    idx++;
  }
  return out;
}

let scanPromise = null;
async function scanFreshAudioDir({ forceReprocessPending = false } = {}) {
  if (scanPromise) return scanPromise;

  scanPromise = (async () => {
    const audioDir = resolveAudioDir();
    fs.mkdirSync(audioDir, { recursive: true });

    const rawFiles = fs
      .readdirSync(audioDir, { withFileTypes: true })
      .filter((d) => d.isFile() && AUDIO_EXTENSIONS.has(path.extname(d.name).toLowerCase()))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    let added = 0;
    let segCounter = 0;

    for (const rawName of rawFiles) {
      const slices = expandAudioEntryToSegments(audioDir, rawName);
      for (const slice of slices) {
        const existing = Array.from(tasks.values()).find(
          (t) => t.audio_path === slice.audioUrl && t.project_id === activeProjectId
        );

        if (existing && !forceReprocessPending) {
          segCounter++;
          continue;
        }

        const idx = existing ? existing.sequence_index : segCounter;
        const { startTime, endTime } = inferTimeRangeFromFilename(
          slice.segmentFile,
          idx,
          slice.duration
        );

        const cleanRes = await runBackendCleaningAndEnrichment(
          slice.segmentFile,
          slice.fullPath,
          slice.wavInfo
        );
        const asrRes = await runBackendAsr(slice.fullPath);

        if (existing) {
         if (existing.status === 'pending') {
         existing.cleaner_method = cleanRes.cleanerMethod;
         existing.enrichment_metadata = cleanRes.enrichmentMeta;
         existing.metadata_tags = cleanRes.tags;
         existing.raw_asr_text = asrRes.text;
         existing.asr_source = asrRes.source;
         existing.asr_confidence = asrRes.confidence;
         if (!existing.verified_transcription) {
           existing.verified_transcription = asrRes.text;
         }
         existing.updated_at = nowIso();
       }
     } else {
          const taskNum = taskSequence++;
          const id = `task-${taskNum}`;
          const task = {
            id,
            task_number: taskNum,
            sequence_index: idx,
            project_id: activeProjectId,
            filename: slice.segmentFile,
            source_file: rawName,
            audio_path: slice.audioUrl,
            start_time: startTime,
            end_time: endTime,
            duration: slice.duration,
            status: 'pending',
            cleaner_method: cleanRes.cleanerMethod,
            enrichment_metadata: cleanRes.enrichmentMeta,
            metadata_tags: cleanRes.tags,
            raw_asr_text: asrRes.text,
            verified_transcription: asrRes.text,
            asr_source: asrRes.source,
            asr_confidence: asrRes.confidence,
            reviewer: null,
            created_at: nowIso(),
            updated_at: nowIso(),
          };
          tasks.set(id, task);
          taskOrder.push(id);
          added++;
        }
        segCounter++;
      }
    }

    return { scanned: segCounter, added };
  })();

  try {
    return await scanPromise;
  } finally {
    scanPromise = null;
  }
}

// ── HTTP Server & Routes ────────────────────────────────────────────────────

const app = express();

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  next();
});
app.use(express.json({ limit: '25mb' }));

function resolveAudioPath(audioUrl) {
  if (!audioUrl) return null;
  const clean = String(audioUrl).split('?', 1)[0].split('#', 1)[0].replace(/^\/+/, '');
  const target = path.resolve(resolveAudioDir(), clean);
  const root = resolveAudioDir();
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!target.startsWith(prefix) && target !== root) return null;
  return target;
}

function buildPipelineConfig() {
  return {
    freshAudioDir: pipelineConfig.freshAudioDir,
    hfEndpointUrl: pipelineConfig.hfEndpointUrl,
    hfHasToken: Boolean(pipelineConfig.hfApiToken),
    hfLanguage: pipelineConfig.hfLanguage,
    hfPrompt: pipelineConfig.hfPrompt,
    hfUseMockFallback: pipelineConfig.hfUseMockFallback,
    mcpUrl: pipelineConfig.mcpUrl,
    mcpConnected: pipelineConfig.mcpConnected,
    activeCleaner: pipelineConfig.mcpConnected ? 'mcp' : 'builtin',
  };
}

function buildWorkspace() {
  const taskList = taskOrder.map((id) => tasks.get(id)).filter(Boolean);
  const stats = {
    total: taskList.length,
    pending: taskList.filter((t) => t.status === 'pending').length,
    skipped: taskList.filter((t) => t.status === 'skipped').length,
    completed: taskList.filter((t) => t.status === 'completed').length,
  };
  return {
    project: projects[0],
    tasks: taskList,
    stats,
    datasetRows: Array.from(datasetRows.values()),
    pipelineConfig: buildPipelineConfig(),
  };
}

app.get('/audio/:path(*)', (req, res) => {
  const requested = req.params.path || '';
  if (requested.includes('..')) {
    return res.status(400).json({ detail: 'Invalid audio path' });
  }
  const filePath = path.resolve(resolveAudioDir(), requested);
  const root = resolveAudioDir();
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!filePath.startsWith(prefix) && filePath !== root) {
    return res.status(400).json({ detail: 'Invalid audio path' });
  }
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ detail: 'Audio file not found' });
  }
  res.sendFile(filePath);
});

app.get('/api/workspace', (_req, res) => {
  res.json(buildWorkspace());
});

app.get('/api/tasks', (_req, res) => {
  const taskList = taskOrder.map((id) => tasks.get(id)).filter(Boolean);
  res.json({ tasks: taskList, total: taskList.length });
});

app.post('/api/pipeline/scan', async (req, res) => {
  try {
    const { forceReprocessPending } = req.body || {};
    const result = await scanFreshAudioDir({ forceReprocessPending: Boolean(forceReprocessPending) });
    res.json({ ...buildWorkspace(), scanResult: { scanned: result.scanned, added: result.added, error: undefined } });
  } catch (err) {
    res.status(500).json({
      ...buildWorkspace(),
      scanResult: { scanned: 0, added: 0, error: err instanceof Error ? err.message : 'Scan failed' },
    });
  }
});

app.post('/api/pipeline/config', async (req, res) => {
  try {
    const payload = req.body || {};
    pipelineConfig.freshAudioDir = String(payload.freshAudioDir || pipelineConfig.freshAudioDir);
    pipelineConfig.hfEndpointUrl = String(payload.hfEndpointUrl || pipelineConfig.hfEndpointUrl);
    if (payload.hfApiToken !== undefined) pipelineConfig.hfApiToken = String(payload.hfApiToken);
    pipelineConfig.hfLanguage = String(payload.hfLanguage || pipelineConfig.hfLanguage);
    pipelineConfig.hfPrompt = String(payload.hfPrompt || pipelineConfig.hfPrompt);
    pipelineConfig.hfUseMockFallback = Boolean(payload.hfUseMockFallback);
    pipelineConfig.mcpUrl = String(payload.mcpUrl || '');
    pipelineConfig.mcpAuthToken = String(payload.mcpAuthToken || '');
    pipelineConfig.mcpConnected = Boolean(payload.mcpConnected);
    const result = await scanFreshAudioDir({ forceReprocessPending: true });
    res.json({ ...buildWorkspace(), scanResult: { scanned: result.scanned, added: result.added, error: undefined } });
  } catch (err) {
    res.status(500).json({
      ...buildWorkspace(),
      scanResult: { scanned: 0, added: 0, error: err instanceof Error ? err.message : 'Config update failed' },
    });
  }
});

app.post('/api/pipeline/test-mcp', async (req, res) => {
  const { mcpUrl, mcpAuthToken } = req.body || {};
  if (!mcpUrl || !String(mcpUrl).trim()) {
    return res.status(400).json({ ok: false, detail: 'MCP URL is required' });
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const headers = { 'Content-Type': 'application/json' };
    if (String(mcpAuthToken || '').trim()) headers.Authorization = `Bearer ${String(mcpAuthToken).trim()}`;
    const resp = await fetch(String(mcpUrl).trim(), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        method: 'tools/call',
        params: { name: 'audio_clean_and_enrich', arguments: { file_name: '__probe__', file_path: '__probe__.wav', sample_rate: 16000, channels: 1 } },
      }),
    });
    clearTimeout(timeout);
    if (resp.ok) {
      return res.json({ ok: true, detail: 'MCP server reachable' });
    }
    return res.json({ ok: false, detail: `MCP responded ${resp.status}` });
  } catch (err) {
    return res.json({ ok: false, detail: err instanceof Error ? err.message : 'MCP test failed' });
  }
});

app.post('/api/annotations', (req, res) => {
  const { task_id, annotation, meta } = req.body || {};
  if (!task_id) return res.status(400).json({ detail: 'task_id is required' });
  const row = {
    task_id,
    annotation: annotation || {},
    meta: meta || {},
    submitted_at: nowIso(),
    export_version: 1,
  };
  try {
    fs.mkdirSync(path.join(resolveAudioDir(), '..', 'data'), { recursive: true });
    fs.appendFileSync(path.join(resolveAudioDir(), '..', 'data', 'annotations.jsonl'), JSON.stringify(row) + '\n', 'utf8');
  } catch {
    // best-effort persistence; keep going
  }
  const ds = datasetRows.get(task_id);
  if (ds) {
    datasetRows.set(task_id, { ...ds, reviewer: (meta && meta.reviewer) || ds.reviewer, updated_at: nowIso() });
  } else {
    const task = tasks.get(task_id);
    datasetRows.set(task_id, {
      task_id,
      task_number: task?.task_number ?? 0,
      audio_path: task?.audio_path ?? '',
      filename: task?.filename ?? '',
      start_time: task?.start_time ?? 0,
      end_time: task?.end_time ?? 0,
      raw_asr_text: task?.raw_asr_text ?? '',
      verified_transcription: task?.verified_transcription ?? '',
      reviewer: (meta && meta.reviewer) || '',
      updated_at: nowIso(),
    });
  }
  res.json(buildWorkspace());
});

function mutateTask(id, patch) {
  const task = tasks.get(id);
  if (!task) return null;
  Object.assign(task, patch, { updated_at: nowIso() });
  return task;
}

app.post('/api/tasks/:id/submit', (req, res) => {
  const { id } = req.params;
  const { verified_transcription, metadata_tags, reviewer } = req.body || {};
  const task = mutateTask(id, {
    status: 'completed',
    verified_transcription: verified_transcription != null ? verified_transcription : tasks.get(id)?.verified_transcription,
    metadata_tags: Array.isArray(metadata_tags) ? metadata_tags : tasks.get(id)?.metadata_tags,
    reviewer: reviewer ?? null,
  });
  if (!task) return res.status(404).json({ detail: 'Task not found' });
  res.json(buildWorkspace());
});

app.post('/api/tasks/:id/skip', (req, res) => {
  const { id } = req.params;
  const task = mutateTask(id, { status: 'skipped' });
  if (!task) return res.status(404).json({ detail: 'Task not found' });
  res.json(buildWorkspace());
});

app.post('/api/tasks/:id/requeue', (req, res) => {
  const { id } = req.params;
  const task = mutateTask(id, { status: 'pending' });
  if (!task) return res.status(404).json({ detail: 'Task not found' });
  res.json(buildWorkspace());
});

app.post('/api/tasks/:id/rerun-asr', async (req, res) => {
  const { id } = req.params;
  const task = tasks.get(id);
  if (!task) return res.status(404).json({ detail: 'Task not found' });
  const fullPath = resolveAudioPath(task.audio_path);
  if (!fullPath || !fs.existsSync(fullPath)) {
    return res.status(404).json({ detail: 'Audio file not found for rerun' });
  }
  try {
    const asrRes = await runBackendAsr(fullPath);
    Object.assign(task, {
      raw_asr_text: asrRes.text,
      asr_source: asrRes.source,
      asr_confidence: asrRes.confidence,
      verified_transcription: task.verified_transcription || asrRes.text,
      updated_at: nowIso(),
    });
  } catch (err) {
    return res.status(500).json({ detail: err instanceof Error ? err.message : 'ASR rerun failed' });
  }
  res.json(buildWorkspace());
});

app.get('/api/export.csv', (_req, res) => {
  const rows = Array.from(datasetRows.values()).filter((r) => {
    const t = tasks.get(r.task_id);
    return t ? t.status === 'completed' : true;
  });
  const headers = ['task_id','task_number','filename','audio_path','start_time','end_time','duration','cleaner_method','enrichment_metadata','metadata_tags','raw_asr_text','verified_transcription','asr_source','asr_confidence','reviewer','created_at','updated_at'];
  const esc = (v) => String(v ?? '').replace(/"/g, '""');
  const lines = [headers.join(',')];
  for (const r of rows) {
    const t = tasks.get(r.task_id);
    const row = [
      r.task_id,
      r.task_number,
      r.filename,
      r.audio_path,
      r.start_time,
      r.end_time,
      r.duration,
      t?.cleaner_method ?? '',
      esc(JSON.stringify(t?.enrichment_metadata ?? {})),
      esc(JSON.stringify(t?.metadata_tags ?? [])),
      esc(r.raw_asr_text),
      esc(r.verified_transcription),
      t?.asr_source ?? '',
      t?.asr_confidence ?? '',
      r.reviewer ?? '',
      t?.created_at ?? '',
      t?.updated_at ?? '',
    ].map((v) => `"${esc(v)}"`);
    lines.push(row.join(','));
  }
  const csv = lines.join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="audio_label_dataset.csv"');
  res.send(csv);
});

app.post('/api/export/new-csv', (req, res) => {
  const { filename = 'audio_label_dataset.csv', currentTask } = req.body || {};
  const rows = Array.from(datasetRows.values());
  const headers = ['task_id','task_number','filename','audio_path','start_time','end_time','duration','cleaner_method','enrichment_metadata','metadata_tags','raw_asr_text','verified_transcription','asr_source','asr_confidence','reviewer','created_at','updated_at'];
  const esc = (v) => String(v ?? '').replace(/"/g, '""');
  const lines = [headers.join(',')];
  for (const r of rows) {
    const t = tasks.get(r.task_id);
    const row = [
      r.task_id, r.task_number, r.filename, r.audio_path, r.start_time, r.end_time, r.duration,
      t?.cleaner_method ?? '', esc(JSON.stringify(t?.enrichment_metadata ?? {})),
      esc(JSON.stringify(t?.metadata_tags ?? [])), esc(r.raw_asr_text), esc(r.verified_transcription),
      t?.asr_source ?? '', t?.asr_confidence ?? '', r.reviewer ?? '', t?.created_at ?? '', t?.updated_at ?? '',
    ].map((v) => `"${esc(v)}"`);
    lines.push(row.join(','));
  }
  const csv = lines.join('\n');
  try {
    const outDir = path.join(resolveAudioDir(), '..', 'data');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, filename), csv, 'utf8');
  } catch {
    // best-effort
  }
  res.json({ ok: true, filename, savedPath: path.join('data', filename), rowCount: rows.length, csv });
});

app.get('/api/export.jsonl', (_req, res) => {
  const filePath = path.join(resolveAudioDir(), '..', 'data', 'annotations.jsonl');
  if (!fs.existsSync(filePath)) return res.status(404).json({ detail: 'No annotations yet' });
  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Content-Disposition', 'attachment; filename="annotations.jsonl"');
  res.sendFile(filePath);
});

app.listen(PORT, HOST, () => {
  console.log(`audio-label server listening on http://${HOST}:${PORT}`);
});