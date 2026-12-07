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

Small self-hosted **audio-only** labeling shell: [Label Studio](https://labelstud.io/) embedded in the browser (`@heartexlabs/label-studio`) plus an optional **Node/Express** service (`server.js`) that watches `FRESH_AUDIO_DIR`, slices WAVs >30s into 30s segments, runs optional MCP cleaning/enrichment, runs Hugging Face Whisper ASR, and serves tasks to the UI for review. Submissions are appended to `data/annotations.jsonl` for downstream pipelines.

**Upstream repository:** [https://github.com/nadinev6/audio-label](https://github.com/nadinev6/audio-label)

## Why `@heartexlabs/label-studio@1.4.0`?

The npm tarball for **1.8.x** currently ships without the prebuilt `build/` assets and relies on a `postinstall` script that is not viable on all environments. Version **1.4.0** includes `build/static/js/main.js` and `build/static/css/main.css`, so Vite can bundle reliably. You can revisit upgrading once a future release publishes complete build artifacts again.

## Prerequisites

- Node.js 20+ recommended  
- Python 3.10+ (optional, for the legacy JSONL API in `server/label_studio_orchestrator.py`)

## Quick start (development)

**Terminal 1 — Express API (serves tasks, runs ASR + MCP):**

```bash
npm run dev
```

This starts the Express server on `http://localhost:3000` (proxied via Vite in Terminal 2). The server reads `FRESH_AUDIO_DIR` (default `./fresh_audio`), scans for audio files, segments them, runs optional MCP cleaning + HF ASR, and exposes `/api/workspace`, `/api/pipeline/scan`, etc.

**Terminal 2 — Vite dev server (proxies `/api` → `http://localhost:3000`):**

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`). The UI loads tasks from the Express API — no static `public/tasks.json` to edit.

### Configuration (.env)

Copy `.env.example` to `.env` and set:

```env
# Audio directory (served via /audio/)
FRESH_AUDIO_DIR=D:/path/to/your/fresh_audio

# Hugging Face ASR (required for transcription)
HF_API_TOKEN=hf_your_token_here
HF_ASR_ENDPOINT_URL=https://api-inference.huggingface.co/models/openai/whisper-large-v3
HF_LANGUAGE=en
HF_PROMPT=

# Optional: Custom MCP Server for cleaning & metadata enrichment
MCP_SERVER_URL=
MCP_AUTH_TOKEN=

# Label Studio orchestration (optional)
LABEL_STUDIO_URL=http://localhost:8080
LABEL_STUDIO_API_KEY=
LABEL_STUDIO_PROJECT_ID=
```

Set `MCP_SERVER_URL` to enable the MCP cleaner (metadata enrichment + custom audio cleaning). If unset, the built-in default 16kHz cleaner is used.

## Production-ish layout

1. `npm run build` → static assets in `dist/`.
2. Serve `dist/` with any static host (Nginx, S3, etc.).
3. Run the Express server (`npm start`) behind the same origin or reverse-proxy **`/api`** and **`/audio`** to that service so the UI can POST annotations and play audio.

Each JSON line in `data/annotations.jsonl` includes `submitted_at`, `export_version`, `task_id`, `annotation`, and optional `meta`.

## Customizing labels

Edit the label config in `LabelStudioPanel.tsx` (`buildLabelConfig`). Keep label strings aligned with your downstream pipeline.

## Future upgrades (optional)

| Direction | Typical approach |
|-----------|------------------|
| Auth | Put the static UI behind your gateway (OAuth, VPN, Basic) or switch to full Label Studio server + its auth. |
| Queue / Redis | Add workers that consume your JSONL or use Celery + Redis for batch exports—only needed at scale. |
| ML assist | Label Studio ML backend + prediction API; wire predictions into tasks when you adopt the full server. |

## License

This project is licensed under the Apache License 2.0 — see [LICENSE](LICENSE). Third-party attribution for the embedded frontend library is in [NOTICE](NOTICE).
