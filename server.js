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