<div align="center">
  <img src="github.jpg" alt="Audio Label" width="100%" />
  <p><strong>Audio Label</strong></p>
  <p>
    <a href="https://github.com/nadinev6/audio-label/blob/main/LICENSE"><img src="https://img.shields.io/github/license/nadinev6/audio-label" alt="License" /></a>
    <a href="https://github.com/nadinev6/audio-label"><img src="https://img.shields.io/badge/source-GitHub-181717?logo=github" alt="Source on GitHub" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white" alt="Node.js 20+" />
    <img src="https://img.shields.io/badge/python-%3E%3D3.10-3776AB?logo=python&logoColor=white" alt="Python 3.10+" />
  </p>
</div>

Small self-hosted **audio-only** labeling shell plus an optional **FastAPI** backend for Hugging Face ASR transcription and manual review workflows. Upload audio files, split them into ideal-length segments, auto-transcribe via Whisper on Hugging Face, then manually review and correct transcripts.

**Upstream repository:** [https://github.com/nadinev6/audio-label](https://github.com/nadinev6/audio-label)

## Prerequisites

- Node.js 20+ recommended  
- Python 3.10+ (for the FastAPI backend)
- A Hugging Face account + access token: https://huggingface.co/settings/tokens

## Quick start (development)

**Terminal 1 — API:**

**Windows (one‑click):**

```powershell
powershell -ExecutionPolicy Bypass -File run-server.ps1
```

**Unix / manual (any OS):**

```bash
cd server
python -m venv .venv
# Windows: .venv\Scripts\activate
# Unix:    source .venv/bin/activate
pip install -r requirements.txt
python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

**Terminal 2 — Vite dev server (proxies `/api` → `http://127.0.0.1:8000`):**

```bash
npm install
npm run dev
```

Open http://localhost:5173 and sign in (dev mode: any email/password works).

### Audio file format

**Recommended: 16-bit PCM WAV, mono, 16 kHz.** This guarantees automatic segmentation
(files are sliced into ideal-length chunks server-side) plus ASR.

```bash
# Convert any audio to 16 kHz mono 16-bit PCM WAV
ffmpeg -i input.mp3 -ar 16000 -ac 1 -c:a pcm_s16le output.wav
```

MP3 / FLAC / OGG / M4A are accepted by Whisper but will NOT be auto-split
(treated as a single segment).

> Note: HF must be able to fetch the audio URL you pass to `/api/asr/transcribe`.
> Local `/audio/*` files (localhost) are **not** reachable by HF — host them
> publicly or POST raw bytes to the ASR endpoint.

### Labeling workflow

1. **Create a project.** Navigate to Teams → New Project. Note its **Project ID**.
2. **Upload audio.** Go to **Label Studio** → **Import audio files**. Select one or
   many WAV files (or drag a folder), enter the Project ID, optional language,
   and target segment seconds (default 20s). Click **Upload, split & create tasks**.
3. **Auto-transcribe.** Open a task under the review page and click **Run ASR
   (Hugging Face)** to fill the model transcript from Whisper.
4. **Review & correct.** Edit the transcript, tag issue types, add notes, then
   **Submit Annotation**.
5. **Export.** Use **Export approved rows** on the Label Studio page to pull
   approved data.

## Production-ish layout

1. `npm run build` → static assets in `dist/`.
2. Serve `dist/` with any static host (Nginx, S3, etc.).
3. Run the FastAPI app (or your own service) behind the same origin or reverse-proxy **`/api`** to that service so the UI can POST annotations.

Each JSON line in `data/annotations.jsonl` includes `submitted_at`, `export_version`, `task_id`, `annotation`, and optional `meta`.

## Configuration (.env)

Copy `.env.example` to `.env` and set:

```env
# Hugging Face ASR (required for transcription)
HF_API_TOKEN=hf_your_token_here
HF_ASR_MODEL=openai/whisper-large-v3

# Where uploaded audio is stored (optional; defaults to ./fresh_audio)
FRESH_AUDIO_DIR=

# Label Studio orchestration (optional)
LABEL_STUDIO_URL=http://localhost:8080
LABEL_STUDIO_API_KEY=your-token
LABEL_STUDIO_PROJECT_ID=your-project-id
```

## Backend API endpoints (ASR)

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/asr/transcribe` | Transcribe an audio URL via HF Whisper |
| `POST` | `/api/asr/import-audio` | Upload + split audio, create labeling tasks |
| `GET`  | `/api/asr/health` | ASR config status |
| `GET`  | `/audio/{filename}` | Serve stored audio to the player |

## Customizing labels

Edit the label config used by the project (JSON labels in the project form), e.g.:

```json
{
  "labels": [
    {"value": "phonetic_error", "title": "Phonetic error", "color": "#e74c3c"},
    {"value": "lexical_substitution", "title": "Lexical substitution", "color": "#f39c12"},
    {"value": "pidgin_loss", "title": "Pidgin loss", "color": "#9b59b6"},
    {"value": "no_issues", "title": "No issues", "color": "#2ecc71"}
  ],
  "transcript_field": "transcript",
  "audio_field": "audio_url"
}
```

Keep label strings aligned with your downstream pipeline; bump `EXPORT_VERSION`
when you change the shape meaningfully.

## License

This project is licensed under the Apache License 2.0 — see [LICENSE](LICENSE). Third-party attribution for the embedded frontend library is in [NOTICE](NOTICE).
