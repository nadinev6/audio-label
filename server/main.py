"""API: multi-team audio labeling platform with SQLite (dev) or Postgres (prod)."""

from __future__ import annotations

import base64
import csv
import io
import json
import os
import random
import re
import sqlite3
import uuid
import zipfile
import asyncio
import wave
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from uuid import UUID

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Request, Response, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DATABASE_URL = os.environ.get("DATABASE_URL", "")
SUPABASE_JWT_SECRET = os.environ.get("SUPABASE_JWT_SECRET", "")
FRESH_AUDIO_DIR = os.environ.get("FRESH_AUDIO_DIR", "")
ALGOLIA_APP_ID = os.environ.get("ALGOLIA_APP_ID", "")
ALGOLIA_API_KEY = os.environ.get("ALGOLIA_API_KEY", "")
ALGOLIA_INDEX_NAME = os.environ.get("ALGOLIA_INDEX_NAME", "african_language_podcasts")
LABEL_STUDIO_URL = os.environ.get("LABEL_STUDIO_URL", "").rstrip("/")
LABEL_STUDIO_API_KEY = os.environ.get("LABEL_STUDIO_API_KEY", "")
LABEL_STUDIO_PROJECT_ID = os.environ.get("LABEL_STUDIO_PROJECT_ID", "")

MCP_BASE_URL = os.environ.get("MCP_BASE_URL", "").rstrip("/")
MCP_API_KEY = os.environ.get("MCP_API_KEY", "")

HF_API_TOKEN = os.environ.get("HF_API_TOKEN", "")
HF_ASR_MODEL = os.environ.get("HF_ASR_MODEL", "openai/whisper-large-v3")
HF_ASR_URL = f"https://api-inference.huggingface.co/models/{HF_ASR_MODEL}"

REPO_ROOT = Path(__file__).resolve().parent.parent
USE_SQLITE = not DATABASE_URL
DB_PATH = REPO_ROOT / "data" / "audio-label.db"

app = FastAPI(title="audio-label", version="0.5.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


# ── Audio serving ─────────────────────────────────────────────────────────

def _audio_dir() -> Path:
    if FRESH_AUDIO_DIR:
        return Path(FRESH_AUDIO_DIR).resolve()
    return REPO_ROOT / "fresh_audio"


def _mcp_available() -> bool:
    return bool(MCP_BASE_URL)


def _call_mcp_metadata(
    audio_url: str,
    audio_id: str,
    project_id: Optional[str],
    language: Optional[str],
) -> tuple[dict, Optional[str]]:
    """Call MCP /api/metadata endpoint. Returns (metadata, cleaned_audio_url). Falls back to empty metadata on any error."""
    metadata: dict = {}
    cleaned_audio_url: Optional[str] = None
    if not MCP_BASE_URL:
        return metadata, cleaned_audio_url
    try:
        headers = {"Content-Type": "application/json"}
        if MCP_API_KEY:
            headers["Authorization"] = f"Bearer {MCP_API_KEY}"
        response = httpx.post(
            f"{MCP_BASE_URL}/api/metadata",
            headers=headers,
            json={"audio_url": audio_url, "audio_id": audio_id, "project_id": project_id, "language": language},
            timeout=30,
        )
        response.raise_for_status()
        payload = response.json()
        if isinstance(payload, dict):
            raw_meta = payload.get("metadata")
            if isinstance(raw_meta, dict):
                metadata = raw_meta
            cleaned = payload.get("cleaned_audio_url")
            if cleaned:
                cleaned_audio_url = str(cleaned)
    except Exception:
        return {}, None
    return metadata, cleaned_audio_url


def _stage_cleaned_audio(cleaned_audio_url: Optional[str], audio_id: str) -> Optional[Path]:
    """Download or stage cleaned audio into fresh_audio. Returns local Path or None."""
    if not cleaned_audio_url:
        return None
    cleaned = str(cleaned_audio_url).split("?", 1)[0].split("#", 1)[0]
    if cleaned.startswith("http://") or cleaned.startswith("https://"):
        try:
            resp = httpx.get(cleaned, timeout=60)
            resp.raise_for_status()
            dest = (_audio_dir() / audio_id).resolve()
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(resp.content)
            return dest
        except Exception:
            return None
    clean_name = Path(cleaned).name
    return _resolve_audio_file(f"/audio/{clean_name}")


def _resolve_audio_file(audio_url: Optional[str]) -> Optional[Path]:
    if not audio_url:
        return None
    clean = str(audio_url).split("?", 1)[0].split("#", 1)[0]
    if clean.startswith("http://") or clean.startswith("https://"):
        return None
    if clean.startswith("/"):
        clean = clean.lstrip("/")
    target = (_audio_dir() / Path(clean).name).resolve()
    safe_root = _audio_dir().resolve()
    if str(target).startswith(str(safe_root)) and target.is_file():
        return target
    return None


def _validate_audio_path(filename: str) -> Path:
    safe = Path(filename).name
    resolved = (_audio_dir() / safe).resolve()
    if not str(resolved).startswith(str(_audio_dir().resolve())):
        raise HTTPException(status_code=400, detail="Invalid audio path")
    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")
    return resolved

@app.get("/audio/{filename:path}")
def serve_audio(filename: str):
    filepath = _validate_audio_path(filename)
    return FileResponse(str(filepath), media_type="audio/wav")


# ── DB abstraction ────────────────────────────────────────────────────────

@contextmanager
def _db():
    if USE_SQLITE:
        (REPO_ROOT / "data").mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()
    else:
        if not DATABASE_URL:
            raise HTTPException(status_code=503, detail="DATABASE_URL not configured")
        import psycopg2
        import psycopg2.extras
        conn = psycopg2.connect(DATABASE_URL)
        conn.autocommit = False
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()


def _real_dict_cursor(conn):
    """Return a cursor that maps column names (RealDictCursor for PG, sqlite3.Row for SQLite)."""
    if USE_SQLITE:
        return conn.cursor()
    import psycopg2.extras
    return conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)


def _dict_row(row):
    """Convert a DB row to a plain dict."""
    if row is None:
        return None
    return dict(row)


def _dt_now():
    return datetime.now(timezone.utc).isoformat()


def _build_dataset_package_metadata(project_name: str, dataset_name: str, version: str, description: str, task_count: int, release_notes: str = "", include_audio: bool = False):
    slug = re.sub(r"[^a-z0-9]+", "-", (dataset_name or project_name or "dataset").lower()).strip("-") or "dataset"
    package_name = f"{slug}-{version}.zip"
    return {
        "dataset_name": dataset_name,
        "project_name": project_name,
        "dataset_version": version,
        "description": description,
        "task_count": int(task_count or 0),
        "release_notes": release_notes,
        "include_audio": bool(include_audio),
        "package_name": package_name,
        "package_format": "zip",
        "manifest_version": "1.0",
        "generated_at": _dt_now(),
    }


def _build_transcript_alignment(segment_data: Optional[dict], annotation: Optional[dict]):
    source_transcript = ""
    corrected_transcript = ""
    if isinstance(segment_data, dict):
        source_transcript = str(segment_data.get("transcript") or segment_data.get("source_transcript") or "").strip()
    if not source_transcript and isinstance(annotation, dict):
        source_transcript = str(annotation.get("source_transcript") or annotation.get("original_transcript") or "").strip()
    if isinstance(annotation, dict):
        corrected_transcript = str(annotation.get("transcript_corrected") or annotation.get("transcript") or "").strip()

    if not source_transcript and not corrected_transcript:
        return {}

    if source_transcript and corrected_transcript:
        status = "aligned"
    elif corrected_transcript:
        status = "corrected_only"
    else:
        status = "source_only"

    return {
        "source_transcript": source_transcript,
        "corrected_transcript": corrected_transcript,
        "alignment_status": status,
    }


def build_label_studio_task_payload(
    audio_url: str,
    *,
    task_id: Optional[str] = None,
    dataset_id: Optional[str] = None,
    language: str = "",
    dialect: str = "",
    metadata: Optional[dict] = None,
    assignee: Optional[str] = None,
    project_id: Optional[str] = None,
) -> dict:
    if not audio_url:
        raise ValueError("audio_url is required")

    payload = {
        "id": task_id or str(uuid.uuid4()),
        "data": {
            "audio_url": audio_url,
            "audio": audio_url,
        },
        "meta": {
            "dataset_id": dataset_id or "",
            "language": language,
            "dialect": dialect,
            "source": "audio-label",
            "created_at": _dt_now(),
        },
    }

    if project_id:
        payload["data"]["project_id"] = project_id
    if metadata:
        payload["meta"].update(metadata)
    if assignee:
        payload["assignee"] = assignee
    return payload


def filter_approved_label_studio_tasks(tasks: list[dict]) -> list[dict]:
    approved: list[dict] = []
    for task in tasks or []:
        if not isinstance(task, dict):
            continue
        if bool((task.get("state") or {}).get("skipped")) or bool(task.get("skipped")):
            continue
        annotations = task.get("annotations") or []
        if not annotations:
            continue

        all_results: list[dict] = []
        for annotation in annotations:
            if isinstance(annotation, dict):
                all_results.extend(annotation.get("result") or [])
        if not all_results:
            continue

        data = task.get("data") or {}
        approved.append({
            "task_id": task.get("id"),
            "audio_url": data.get("audio_url") or data.get("audio") or data.get("url"),
            "annotations": annotations,
            "result": all_results,
            "meta": task.get("meta") or {},
        })
    return approved


def _write_dataset_package_zip(project_id: str, dataset_id: str, project_name: str, dataset_name: str, version: str, description: str, approved_rows: list[dict], include_audio: bool, extra_metadata: dict | None = None) -> str:
    package_metadata = _build_dataset_package_metadata(
        project_name=project_name,
        dataset_name=dataset_name,
        version=version,
        description=description,
        task_count=len(approved_rows),
        release_notes=str((extra_metadata or {}).get("release_notes") or ""),
        include_audio=include_audio,
    )
    if extra_metadata:
        package_metadata.update(extra_metadata)
    package_metadata["download_url"] = f"/api/datasets/{dataset_id}/download"
    package_name = package_metadata["package_name"]
    package_dir = REPO_ROOT / "data" / "datasets" / str(project_id)
    package_dir.mkdir(parents=True, exist_ok=True)
    zip_path = package_dir / package_name
    manifest = {
        "dataset_id": dataset_id,
        "project_id": project_id,
        "project_name": project_name,
        "dataset_name": dataset_name,
        "dataset_version": version,
        "generated_at": package_metadata["generated_at"],
        "task_count": len(approved_rows),
        "package_format": "zip",
        "tasks": [],
    }
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest, indent=2))
        archive.writestr("metadata.json", json.dumps(package_metadata, indent=2))
        archive.writestr("README.md", (
            "# Dataset Package\n\n"
            f"Project: {project_name}\n"
            f"Dataset: {dataset_name}\n"
            f"Version: {version}\n"
            f"Generated at: {package_metadata['generated_at']}\n\n"
            f"Approved tasks: {len(approved_rows)}\n"
        ))
        for idx, task in enumerate(approved_rows, start=1):
            task_id = str(task.get("id") or f"task-{idx}")
            segment_data = task.get("segment_data") or {}
            if isinstance(segment_data, str):
                try:
                    segment_data = json.loads(segment_data)
                except Exception:
                    segment_data = {}
            annotation = task.get("annotation") or {}
            if isinstance(annotation, str):
                try:
                    annotation = json.loads(annotation)
                except Exception:
                    annotation = {}
            sample = {
                "task_id": task_id,
                "segment_id": task.get("segment_id"),
                "status": task.get("status"),
                "segment_data": segment_data,
                "annotation": annotation,
                "transcript_alignment": _build_transcript_alignment(segment_data, annotation),
            }
            archive.writestr(f"samples/{task_id}.json", json.dumps(sample, indent=2))
            audio_url = None
            if isinstance(segment_data, dict):
                audio_url = segment_data.get("audio_url") or segment_data.get("media_url")
            if not audio_url and isinstance(annotation, dict):
                audio_url = annotation.get("audio_url")
            if include_audio and audio_url:
                audio_path = _resolve_audio_file(audio_url)
                if audio_path and audio_path.is_file():
                    archive.write(audio_path, arcname=f"audio/{idx}-{audio_path.name}")
    return str(zip_path)


# ── Schema ────────────────────────────────────────────────────────────────

def _create_schema() -> None:
    with _db() as conn:
        if USE_SQLITE:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS annotations (
                    id            INTEGER PRIMARY KEY AUTOINCREMENT,
                    submitted_at  TEXT NOT NULL DEFAULT (datetime('now')),
                    export_version INTEGER NOT NULL,
                    task_id       TEXT NOT NULL,
                    annotation    TEXT,
                    meta          TEXT NOT NULL DEFAULT '{}',
                    user_id       TEXT,
                    task_uuid     TEXT,
                    project_id    TEXT,
                    time_spent_ms INTEGER
                );
                CREATE TABLE IF NOT EXISTS teams (
                    id          TEXT PRIMARY KEY,
                    name        TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    created_by  TEXT NOT NULL,
                    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS team_members (
                    team_id   TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    user_id   TEXT NOT NULL,
                    role      TEXT NOT NULL DEFAULT 'reviewer',
                    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
                    PRIMARY KEY (team_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS projects (
                    id              TEXT PRIMARY KEY,
                    team_id         TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    name            TEXT NOT NULL,
                    description     TEXT NOT NULL DEFAULT '',
                    label_config    TEXT NOT NULL DEFAULT '{}',
                    algolia_index   TEXT NOT NULL DEFAULT 'african_language_podcasts',
                    algolia_filters TEXT,
                    iaa_sample_rate REAL NOT NULL DEFAULT 0.1,
                    gold_set_size   INTEGER NOT NULL DEFAULT 0,
                    created_by      TEXT NOT NULL,
                    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS tasks (
                    id              TEXT PRIMARY KEY,
                    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    segment_id      TEXT NOT NULL,
                    segment_data    TEXT NOT NULL DEFAULT '{}',
                    task_type       TEXT NOT NULL DEFAULT 'review',
                    gold_annotation TEXT,
                    iaa_parent_id  TEXT REFERENCES tasks(id),
                    assigned_to     TEXT,
                    status          TEXT NOT NULL DEFAULT 'pending',
                    priority        INTEGER NOT NULL DEFAULT 0,
                    locked_at       TEXT,
                    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_unique ON tasks(project_id, segment_id, task_type);
                CREATE TABLE IF NOT EXISTS iaa_scores (
                    id              TEXT PRIMARY KEY,
                    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    task_original   TEXT NOT NULL REFERENCES tasks(id),
                    task_duplicate  TEXT NOT NULL REFERENCES tasks(id),
                    agreement_score REAL NOT NULL,
                    metric          TEXT NOT NULL DEFAULT 'wer',
                    computed_at     TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS exports (
                    id            TEXT PRIMARY KEY,
                    project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    arweave_tx_id TEXT,
                    batch_size    INTEGER NOT NULL DEFAULT 0,
                    filters       TEXT NOT NULL DEFAULT '{}',
                    status        TEXT NOT NULL DEFAULT 'pending',
                    created_by    TEXT NOT NULL,
                    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
                    manifest_type TEXT NOT NULL DEFAULT 'annotations'
                );
                CREATE TABLE IF NOT EXISTS contributors (
                    id                      TEXT PRIMARY KEY,
                    email                   TEXT NOT NULL UNIQUE,
                    full_name               TEXT NOT NULL,
                    languages               TEXT NOT NULL DEFAULT '[]',
                    native_language         TEXT,
                    dialect                 TEXT,
                    age_band                TEXT,
                    accent_exposure_months   INTEGER,
                    payout_method           TEXT NOT NULL DEFAULT '{}',
                    vendor_id               TEXT,
                    status                  TEXT NOT NULL DEFAULT 'pending_verification',
                    created_at              TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS vendors (
                    id                 TEXT PRIMARY KEY,
                    name               TEXT NOT NULL,
                    contact_email      TEXT,
                    region             TEXT,
                    vendor_type        TEXT NOT NULL DEFAULT 'community',
                    focus_languages    TEXT NOT NULL DEFAULT '[]',
                    compliance_status  TEXT NOT NULL DEFAULT 'pending',
                    notes              TEXT NOT NULL DEFAULT '',
                    status             TEXT NOT NULL DEFAULT 'active',
                    created_by         TEXT NOT NULL,
                    created_at         TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS project_contributors (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    contributor_id      TEXT REFERENCES contributors(id) ON DELETE CASCADE,
                    invite_token        TEXT UNIQUE,
                    language_verified   INTEGER NOT NULL DEFAULT 0,
                    nda_signed_at       TEXT,
                    status              TEXT NOT NULL DEFAULT 'invited',
                    payout_rate_override REAL,
                    created_at          TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS briefs (
                    id              TEXT PRIMARY KEY,
                    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title           TEXT NOT NULL,
                    description     TEXT NOT NULL DEFAULT '',
                    external_url    TEXT,
                    external_id     TEXT,
                    status          TEXT NOT NULL DEFAULT 'draft',
                    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE IF NOT EXISTS datasets (
                    id                TEXT PRIMARY KEY,
                    project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name              TEXT NOT NULL,
                    description       TEXT NOT NULL DEFAULT '',
                    language          TEXT NOT NULL DEFAULT '',
                    region            TEXT NOT NULL DEFAULT '',
                    schema_version    TEXT NOT NULL DEFAULT 'v1',
                    version           TEXT NOT NULL DEFAULT 'v1',
                    status            TEXT NOT NULL DEFAULT 'draft',
                    sample_count      INTEGER NOT NULL DEFAULT 0,
                    quality_score     REAL NOT NULL DEFAULT 0,
                    license           TEXT NOT NULL DEFAULT 'restricted',
                    consent_required  INTEGER NOT NULL DEFAULT 1,
                    metadata          TEXT NOT NULL DEFAULT '{}',
                    created_by        TEXT NOT NULL,
                    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
                );
            """)
            cur = conn.cursor()
            for table, cols in [
                ("projects", [
                    ("payout_model", "TEXT NOT NULL DEFAULT 'per_task'"),
                    ("payout_rate", "REAL NOT NULL DEFAULT 0"),
                    ("payout_currency", "TEXT NOT NULL DEFAULT 'USD'"),
                    ("nda_text", "TEXT NOT NULL DEFAULT ''"),
                    ("nda_document_url", "TEXT NOT NULL DEFAULT ''"),
                    ("client_name", "TEXT NOT NULL DEFAULT ''"),
                ]),
                ("tasks", [
                    ("brief_id", "TEXT REFERENCES briefs(id)"),
                    ("audio_duration_sec", "REAL"),
                    ("word_count", "INTEGER"),
                    ("assigned_contributor_id", "TEXT REFERENCES contributors(id)"),
                ]),
                ("datasets", [
                    ("version", "TEXT NOT NULL DEFAULT 'v1'"),
                ]),
                ("contributors", [
                    ("native_language", "TEXT"),
                    ("dialect", "TEXT"),
                    ("age_band", "TEXT"),
                    ("accent_exposure_months", "INTEGER"),
                    ("vendor_id", "TEXT"),
                ]),
                ("vendors", []),
            ]:
                cur.execute(f"PRAGMA table_info('{table}')")
                existing = {r[1] for r in cur.fetchall()}
                for col_name, col_def in cols:
                    if col_name not in existing:
                        cur.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}")
            # Migration: recreate project_contributors if it has NOT NULL on contributor_id
            cur.execute("PRAGMA table_info('project_contributors')")
            cols = {r[1]: r for r in cur.fetchall()}
            if 'contributor_id' in cols and cols['contributor_id'][3] == 1 and cols['contributor_id'][5] == 0:
                cur.execute("""
                    UPDATE project_contributors SET contributor_id = NULL WHERE contributor_id = '-'
                """)
            # Add status and completed_at columns to projects if missing
            cur.execute("PRAGMA table_info('projects')")
            existing = {r[1] for r in cur.fetchall()}
            if 'status' not in existing:
                cur.execute("ALTER TABLE projects ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
            if 'completed_at' not in existing:
                cur.execute("ALTER TABLE projects ADD COLUMN completed_at TEXT")
        else:
            cur = conn.cursor()
            cur.execute("""
                CREATE TABLE IF NOT EXISTS annotations (
                    id            SERIAL PRIMARY KEY,
                    submitted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    export_version INTEGER NOT NULL,
                    task_id       TEXT NOT NULL,
                    annotation    JSONB,
                    meta          JSONB NOT NULL DEFAULT '{}',
                    user_id       TEXT
                );
            """)
            cur.execute("ALTER TABLE annotations ADD COLUMN IF NOT EXISTS task_uuid UUID REFERENCES tasks(id);")
            cur.execute("ALTER TABLE annotations ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id);")
            cur.execute("ALTER TABLE annotations ADD COLUMN IF NOT EXISTS time_spent_ms INT;")
            cur.execute("""
                CREATE EXTENSION IF NOT EXISTS "pgcrypto";
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS teams (
                    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    name        TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    created_by  TEXT NOT NULL,
                    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS team_members (
                    team_id   UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    user_id   TEXT NOT NULL,
                    role      TEXT NOT NULL DEFAULT 'reviewer',
                    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (team_id, user_id)
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS projects (
                    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    team_id         UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
                    name            TEXT NOT NULL,
                    description     TEXT NOT NULL DEFAULT '',
                    label_config    JSONB NOT NULL DEFAULT '{}',
                    algolia_index   TEXT NOT NULL DEFAULT 'african_language_podcasts',
                    algolia_filters TEXT,
                    iaa_sample_rate REAL NOT NULL DEFAULT 0.1,
                    gold_set_size   INT NOT NULL DEFAULT 0,
                    created_by      TEXT NOT NULL,
                    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS tasks (
                    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    segment_id      TEXT NOT NULL,
                    segment_data    JSONB NOT NULL DEFAULT '{}',
                    task_type       TEXT NOT NULL DEFAULT 'review',
                    gold_annotation JSONB,
                    iaa_parent_id  UUID REFERENCES tasks(id),
                    assigned_to     TEXT,
                    status          TEXT NOT NULL DEFAULT 'pending',
                    priority        INT NOT NULL DEFAULT 0,
                    locked_at       TIMESTAMPTZ,
                    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    UNIQUE(project_id, segment_id, task_type)
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS iaa_scores (
                    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    task_original   UUID NOT NULL REFERENCES tasks(id),
                    task_duplicate  UUID NOT NULL REFERENCES tasks(id),
                    agreement_score REAL NOT NULL,
                    metric          TEXT NOT NULL DEFAULT 'wer',
                    computed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS exports (
                    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    arweave_tx_id TEXT,
                    batch_size    INT NOT NULL DEFAULT 0,
                    filters       JSONB NOT NULL DEFAULT '{}',
                    status        TEXT NOT NULL DEFAULT 'pending',
                    created_by    TEXT NOT NULL,
                    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("ALTER TABLE exports ADD COLUMN IF NOT EXISTS manifest_type TEXT NOT NULL DEFAULT 'annotations'")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS contributors (
                    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    email                 TEXT NOT NULL UNIQUE,
                    full_name             TEXT NOT NULL,
                    languages             JSONB NOT NULL DEFAULT '[]',
                    native_language       TEXT,
                    dialect               TEXT,
                    age_band              TEXT,
                    accent_exposure_months INTEGER,
                    payout_method         JSONB NOT NULL DEFAULT '{}',
                    vendor_id             UUID,
                    status                TEXT NOT NULL DEFAULT 'pending_verification',
                    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS vendors (
                    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    name              TEXT NOT NULL,
                    contact_email     TEXT,
                    region            TEXT,
                    vendor_type       TEXT NOT NULL DEFAULT 'community',
                    focus_languages   JSONB NOT NULL DEFAULT '[]',
                    compliance_status TEXT NOT NULL DEFAULT 'pending',
                    notes             TEXT NOT NULL DEFAULT '',
                    status            TEXT NOT NULL DEFAULT 'active',
                    created_by        TEXT NOT NULL,
                    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS project_contributors (
                    id                  SERIAL PRIMARY KEY,
                    project_id          UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    contributor_id      UUID REFERENCES contributors(id) ON DELETE CASCADE,
                    invite_token        TEXT UNIQUE,
                    language_verified   BOOLEAN NOT NULL DEFAULT FALSE,
                    nda_signed_at       TIMESTAMPTZ,
                    status              TEXT NOT NULL DEFAULT 'invited',
                    payout_rate_override REAL,
                    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    UNIQUE(project_id, contributor_id)
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS briefs (
                    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title       TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    external_url TEXT,
                    external_id TEXT,
                    status      TEXT NOT NULL DEFAULT 'draft',
                    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS datasets (
                    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                    project_id       UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name             TEXT NOT NULL,
                    description      TEXT NOT NULL DEFAULT '',
                    language         TEXT NOT NULL DEFAULT '',
                    region           TEXT NOT NULL DEFAULT '',
                    schema_version   TEXT NOT NULL DEFAULT 'v1',
                    version          TEXT NOT NULL DEFAULT 'v1',
                    status           TEXT NOT NULL DEFAULT 'draft',
                    sample_count     INT NOT NULL DEFAULT 0,
                    quality_score    REAL NOT NULL DEFAULT 0,
                    license          TEXT NOT NULL DEFAULT 'restricted',
                    consent_required BOOLEAN NOT NULL DEFAULT TRUE,
                    metadata         JSONB NOT NULL DEFAULT '{}',
                    created_by       TEXT NOT NULL,
                    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );
            """)
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS payout_model TEXT NOT NULL DEFAULT 'per_task'")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS payout_rate REAL NOT NULL DEFAULT 0")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS payout_currency TEXT NOT NULL DEFAULT 'USD'")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS nda_text TEXT NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS nda_document_url TEXT NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS brief_id UUID REFERENCES briefs(id)")
            cur.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS audio_duration_sec REAL")
            cur.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS word_count INTEGER")
            cur.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assigned_contributor_id UUID REFERENCES contributors(id)")
            cur.execute("ALTER TABLE datasets ADD COLUMN IF NOT EXISTS version TEXT NOT NULL DEFAULT 'v1'")
            # Add status and completed_at columns to projects if missing
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'")
            cur.execute("ALTER TABLE projects ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP")
            conn.commit()


@app.on_event("startup")
def startup() -> None:
    _create_schema()


# ── Auth ───────────────────────────────────────────────────────────────────

def _require_user(request: Request) -> str:
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Authorization header")
    token = auth[len("Bearer "):]
    if not SUPABASE_JWT_SECRET:
        if token == "dev-token":
            return "dev-user"
        raise HTTPException(status_code=500, detail="SUPABASE_JWT_SECRET not configured and invalid dev token")
    import jwt
    try:
        payload = jwt.decode(token, SUPABASE_JWT_SECRET, algorithms=["HS256"], options={"verify_aud": False})
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired")
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {e}")
    user_id: Optional[str] = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=401, detail="Token missing sub claim")
    return user_id


def _require_team_member(conn, user_id: str, team_id: str, roles: list[str] | None = None) -> dict:
    cur = _real_dict_cursor(conn)
    cur.execute("SELECT * FROM team_members WHERE team_id = ?" if USE_SQLITE else "SELECT * FROM team_members WHERE team_id = %s", (team_id,))
    rows = cur.fetchall()
    # Filter by user_id in application code (handles both DBs the same way)
    row = None
    for r in rows:
        if dict(r)["user_id"] == user_id:
            row = dict(r)
            break
    if not row:
        raise HTTPException(status_code=403, detail="Not a member of this team")
    if roles and row["role"] not in roles:
        raise HTTPException(status_code=403, detail=f"Requires role in {roles}")
    return row


def _require_project_access(conn, user_id: str, project_id: str) -> dict:
    cur = _real_dict_cursor(conn)
    cur.execute(
        "SELECT p.* FROM projects p JOIN team_members tm ON tm.team_id = p.team_id WHERE p.id = ? AND tm.user_id = ?" if USE_SQLITE
        else "SELECT p.* FROM projects p JOIN team_members tm ON tm.team_id = p.team_id WHERE p.id = %s AND tm.user_id = %s",
        (project_id, user_id),
    )
    row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="Project not found or no access")
    return dict(row)


def _new_id():
    return str(uuid.uuid4())


def _wer(reference: str, hypothesis: str) -> float:
    ref_words = reference.strip().split()
    hyp_words = hypothesis.strip().split()
    if not ref_words:
        return 0.0 if not hyp_words else 1.0
    n = len(ref_words)
    m = len(hyp_words)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref_words[i - 1] == hyp_words[j - 1] else 1
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
    return d[n][m] / n


def _is_project_complete(conn, project_id: str) -> bool:
    if USE_SQLITE:
        cur = conn.cursor()
        cur.execute(
            "SELECT COUNT(*) as cnt FROM tasks WHERE project_id = ? AND status NOT IN ('approved', 'rejected')",
            (project_id,),
        )
    else:
        cur = conn.cursor()
        cur.execute(
            "SELECT COUNT(*) as cnt FROM tasks WHERE project_id = %s AND status NOT IN ('approved', 'rejected')",
            (project_id,),
        )
    return dict(cur.fetchone())["cnt"] == 0


def _set_project_complete(conn, project_id: str) -> None:
    now = _dt_now()
    if USE_SQLITE:
        conn.cursor().execute(
            "UPDATE projects SET status = 'completed', completed_at = ? WHERE id = ?",
            (now, project_id),
        )
    else:
        conn.cursor().execute(
            "UPDATE projects SET status = 'completed', completed_at = NOW() WHERE id = %s",
            (project_id,),
        )


# ── Pydantic models ──────────────────────────────────────────────────────

class TeamCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: str = ""

class TeamUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None

class MemberInvite(BaseModel):
    user_id: str
    role: str = "reviewer"

class ProjectCreate(BaseModel):
    team_id: str
    name: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    label_config: dict = {}
    algolia_index: str = "african_language_podcasts"
    algolia_filters: Optional[str] = None
    iaa_sample_rate: float = 0.1
    gold_set_size: int = 0

class ProjectUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    label_config: Optional[dict] = None
    algolia_filters: Optional[str] = None
    iaa_sample_rate: Optional[float] = None
    gold_set_size: Optional[int] = None
    payout_model: Optional[str] = None
    payout_rate: Optional[float] = None
    payout_currency: Optional[str] = None
    nda_text: Optional[str] = None
    nda_document_url: Optional[str] = None
    client_name: Optional[str] = None

class ImportRequest(BaseModel):
    limit: int = Field(default=100, ge=1, le=10000)
    filters: Optional[str] = None

class AnnotationSubmit(BaseModel):
    transcript_corrected: str
    labels: list[str] = []
    preferred_model: Optional[str] = None
    notes: str = ""
    time_spent_ms: int = 0
    accepted_by_reviewer: Optional[bool] = None

class CollectionSubmit(BaseModel):
    transcript: str = ""
    notes: str = ""
    audio_data: Optional[str] = None
    audio_url: Optional[str] = None
    audio_format: str = "webm"
    time_spent_ms: int = 0

class ExportCreate(BaseModel):
    filters: dict = {}

class DatasetCreate(BaseModel):
    project_id: str
    name: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    language: str = ""
    region: str = ""
    schema_version: str = "v1"
    version: str = "v1"
    status: str = "draft"
    sample_count: int = 0
    quality_score: float = 0
    license: str = "restricted"
    consent_required: bool = True
    metadata: dict = {}

class DatasetUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    language: Optional[str] = None
    region: Optional[str] = None
    schema_version: Optional[str] = None
    version: Optional[str] = None
    status: Optional[str] = None
    sample_count: Optional[int] = None
    quality_score: Optional[float] = None
    license: Optional[str] = None
    consent_required: Optional[bool] = None
    metadata: Optional[dict] = None

class DatasetPackageRequest(BaseModel):
    name: Optional[str] = None
    version: str = "v1"
    description: str = ""
    language: str = ""
    region: str = ""
    status: str = "ready"
    sample_count: Optional[int] = None
    quality_score: float = 0.95
    license: str = "restricted"
    consent_required: bool = True
    release_notes: str = ""
    include_audio: bool = False
    metadata: dict = {}

# ── Agency control center models ────────────────────────────────────────

class ContributorCreate(BaseModel):
    email: str = Field(..., min_length=1, max_length=320)
    full_name: str = Field(..., min_length=1, max_length=200)
    languages: list[dict] = []
    native_language: Optional[str] = None
    dialect: Optional[str] = None
    age_band: Optional[str] = None
    accent_exposure_months: Optional[int] = None
    payout_method: dict = {}
    vendor_id: Optional[str] = None

class ContributorUpdate(BaseModel):
    full_name: Optional[str] = None
    languages: Optional[list[dict]] = None
    native_language: Optional[str] = None
    dialect: Optional[str] = None
    age_band: Optional[str] = None
    accent_exposure_months: Optional[int] = None
    payout_method: Optional[dict] = None
    vendor_id: Optional[str] = None
    status: Optional[str] = None

class LanguageVerify(BaseModel):
    language: str
    verified: bool = True

class InviteCreate(BaseModel):
    note: str = ""

class AcceptInvite(BaseModel):
    email: str
    full_name: str
    password: str
    languages: list[dict] = []

class NdaSign(BaseModel):
    accepted: bool = True

class NdaUpdate(BaseModel):
    nda_text: str = ""
    nda_document_url: Optional[str] = None

class BriefCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""
    external_url: Optional[str] = None
    external_id: Optional[str] = None

class BriefUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    external_url: Optional[str] = None
    external_id: Optional[str] = None
    status: Optional[str] = None

class TaskCreate(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=200)
    task_type: str = "collection"
    status: str = "pending"
    prompt: Optional[str] = None
    segment_data: dict = {}
    priority: int = 0

class AssignTask(BaseModel):
    contributor_id: str

class BulkAssignTasks(BaseModel):
    brief_id: str
    contributor_id: str
    task_ids: list[str] = []

class TaskReview(BaseModel):
    status: str = Field(..., min_length=1, max_length=20)
    notes: str = ""
    accepted_by_reviewer: Optional[bool] = None

class LabelStudioImportRequest(BaseModel):
    project_id: Optional[str] = None
    assignee: Optional[str] = None
    tasks: list[dict] = []

class LabelStudioExportRequest(BaseModel):
    project_id: Optional[str] = None
    status: str = "approved"

class ManifestCreate(BaseModel):
    project_id: str
    include_contributors: bool = True
    include_annotations: bool = True
    package_format: str = "json"
    include_audio: bool = False

class ExportCsvRequest(BaseModel):
    filters: Optional[dict] = None
    include_audio: bool = False

class ExportJsonRequest(BaseModel):
    filters: Optional[dict] = None
    include_audio: bool = False

class VendorCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    contact_email: Optional[str] = None
    region: Optional[str] = None
    vendor_type: str = "community"
    focus_languages: list[str] = []
    compliance_status: str = "pending"
    notes: str = ""
    status: str = "active"

class VendorUpdate(BaseModel):
    name: Optional[str] = None
    contact_email: Optional[str] = None
    region: Optional[str] = None
    vendor_type: Optional[str] = None
    focus_languages: Optional[list[str]] = None
    compliance_status: Optional[str] = None
    notes: Optional[str] = None
    status: Optional[str] = None


# ── Teams ─────────────────────────────────────────────────────────────────

@app.post("/api/teams")
def create_team(body: TeamCreate, request: Request):
    user_id = _require_user(request)
    tid = _new_id()
    now = _dt_now()
    with _db() as conn:
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute("INSERT INTO teams (id, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
                        (tid, body.name, body.description, user_id, now))
            cur.execute("INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
                        (tid, user_id, now))
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO teams (name, description, created_by) VALUES (%s, %s, %s) RETURNING id, name, description, created_by, created_at",
                (body.name, body.description, user_id),
            )
            tid = dict(cur.fetchone())["id"]
            cur.execute("INSERT INTO team_members (team_id, user_id, role) VALUES (%s, %s, 'owner')", (tid, user_id))
    return {"id": tid, "name": body.name, "description": body.description, "created_by": user_id, "role": "owner"}


@app.get("/api/teams")
def list_teams(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("SELECT t.*, tm.role FROM teams t JOIN team_members tm ON tm.team_id = t.id WHERE tm.user_id = ? ORDER BY t.created_at DESC", (user_id,))
        else:
            cur.execute("SELECT t.*, tm.role FROM teams t JOIN team_members tm ON tm.team_id = t.id WHERE tm.user_id = %s ORDER BY t.created_at DESC", (user_id,))
        rows = [dict(r) for r in cur.fetchall()]
    return {"teams": rows}


@app.get("/api/teams/{team_id}")
def get_team(team_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_team_member(conn, user_id, team_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("SELECT * FROM teams WHERE id = ?", (team_id,))
        else:
            cur.execute("SELECT * FROM teams WHERE id = %s", (team_id,))
        team = cur.fetchone()
        if not team:
            raise HTTPException(status_code=404, detail="Team not found")
        cur.execute("SELECT * FROM team_members WHERE team_id = ? ORDER BY joined_at" if USE_SQLITE else "SELECT * FROM team_members WHERE team_id = %s ORDER BY joined_at", (team_id,))
        members = [dict(r) for r in cur.fetchall()]
    return {"team": dict(team), "members": members}


@app.put("/api/teams/{team_id}")
def update_team(team_id: str, body: TeamUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_team_member(conn, user_id, team_id, roles=["owner", "admin"])
        updates = {}
        if body.name is not None:
            updates["name"] = body.name
        if body.description is not None:
            updates["description"] = body.description
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [team_id]
        cur = _real_dict_cursor(conn)
        cur.execute(f"UPDATE teams SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE teams SET {set_clause} WHERE id = %s", vals)
        cur.execute("SELECT * FROM teams WHERE id = ?" if USE_SQLITE else "SELECT * FROM teams WHERE id = %s", (team_id,))
        team = cur.fetchone()
    return {"team": dict(team)}


@app.delete("/api/teams/{team_id}")
def delete_team(team_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_team_member(conn, user_id, team_id, roles=["owner"])
        cur = conn.cursor()
        cur.execute("DELETE FROM teams WHERE id = ?" if USE_SQLITE else "DELETE FROM teams WHERE id = %s", (team_id,))
    return {"ok": True}


# ── Team Members ──────────────────────────────────────────────────────────

@app.post("/api/teams/{team_id}/members")
def invite_member(team_id: str, body: MemberInvite, request: Request):
    user_id = _require_user(request)
    now = _dt_now()
    with _db() as conn:
        _require_team_member(conn, user_id, team_id, roles=["owner", "admin"])
        cur = conn.cursor()
        try:
            if USE_SQLITE:
                cur.execute("INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
                            (team_id, body.user_id, body.role, now))
            else:
                cur.execute("INSERT INTO team_members (team_id, user_id, role) VALUES (%s, %s, %s)",
                            (team_id, body.user_id, body.role))
        except Exception:
            raise HTTPException(status_code=409, detail="User is already a member")
    return {"ok": True}


@app.delete("/api/teams/{team_id}/members/{member_id}")
def remove_member(team_id: str, member_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_team_member(conn, user_id, team_id, roles=["owner", "admin"])
        cur = conn.cursor()
        cur.execute("DELETE FROM team_members WHERE team_id = ? AND user_id = ?" if USE_SQLITE else "DELETE FROM team_members WHERE team_id = %s AND user_id = %s",
                    (team_id, member_id))
    return {"ok": True}


# ── Projects ──────────────────────────────────────────────────────────────

@app.post("/api/projects")
def create_project(body: ProjectCreate, request: Request):
    user_id = _require_user(request)
    pid = _new_id()
    now = _dt_now()
    with _db() as conn:
        _require_team_member(conn, user_id, body.team_id, roles=["owner", "admin"])
        label_json = json.dumps(body.label_config)
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO projects (id, team_id, name, description, label_config, algolia_index, algolia_filters, iaa_sample_rate, gold_set_size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (pid, body.team_id, body.name, body.description, label_json, body.algolia_index, body.algolia_filters, body.iaa_sample_rate, body.gold_set_size, user_id, now),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                """INSERT INTO projects (team_id, name, description, label_config, algolia_index, algolia_filters, iaa_sample_rate, gold_set_size, created_by)
                   VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s) RETURNING *""",
                (body.team_id, body.name, body.description, label_json, body.algolia_index, body.algolia_filters, body.iaa_sample_rate, body.gold_set_size, user_id),
            )
            pid = dict(cur.fetchone())["id"]
    return {"project": {"id": pid, "name": body.name, "description": body.description, "team_id": body.team_id}}


@app.get("/api/teams/{team_id}/projects")
def list_projects(team_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_team_member(conn, user_id, team_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT p.*,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) as total_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'approved') as approved_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'submitted') as submitted_tasks
                FROM projects p WHERE p.team_id = ? ORDER BY p.created_at DESC
            """, (team_id,))
        else:
            cur.execute("""
                SELECT p.*,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) as total_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'approved') as approved_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'submitted') as submitted_tasks
                FROM projects p WHERE p.team_id = %s ORDER BY p.created_at DESC
            """, (team_id,))
        rows = [dict(r) for r in cur.fetchall()]
    return {"projects": rows}


@app.get("/api/projects/{project_id}")
def get_project(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        role = None
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT tm.role FROM team_members tm WHERE tm.team_id = ? AND tm.user_id = ?" if USE_SQLITE else "SELECT tm.role FROM team_members tm WHERE tm.team_id = %s AND tm.user_id = %s",
                    (project["team_id"], user_id))
        row = cur.fetchone()
        if row:
            role = dict(row)["role"]
        if USE_SQLITE:
            cur.execute("""
                SELECT
                    COUNT(*) AS total_tasks,
                    COUNT(*) FILTER (WHERE status = 'pending') AS pending,
                    COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress,
                    COUNT(*) FILTER (WHERE status = 'submitted') AS submitted,
                    COUNT(*) FILTER (WHERE status = 'approved') AS approved,
                    COUNT(*) FILTER (WHERE status = 'rejected') AS rejected
                FROM tasks WHERE project_id = ?
            """, (project_id,))
        else:
            cur.execute("""
                SELECT
                    COUNT(*) AS total_tasks,
                    COUNT(*) FILTER (WHERE status = 'pending') AS pending,
                    COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress,
                    COUNT(*) FILTER (WHERE status = 'submitted') AS submitted,
                    COUNT(*) FILTER (WHERE status = 'approved') AS approved,
                    COUNT(*) FILTER (WHERE status = 'rejected') AS rejected
                FROM tasks WHERE project_id = %s
            """, (project_id,))
        stats = dict(cur.fetchone())
    return {"project": project, "role": role, "stats": stats}


@app.put("/api/projects/{project_id}")
def update_project(project_id: str, body: ProjectUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])
        updates = {}
        if body.name is not None:
            updates["name"] = body.name
        if body.description is not None:
            updates["description"] = body.description
        if body.label_config is not None:
            updates["label_config"] = json.dumps(body.label_config)
        if body.algolia_filters is not None:
            updates["algolia_filters"] = body.algolia_filters
        if body.iaa_sample_rate is not None:
            updates["iaa_sample_rate"] = body.iaa_sample_rate
        if body.gold_set_size is not None:
            updates["gold_set_size"] = body.gold_set_size
        if body.payout_model is not None:
            updates["payout_model"] = body.payout_model
        if body.payout_rate is not None:
            updates["payout_rate"] = body.payout_rate
        if body.payout_currency is not None:
            updates["payout_currency"] = body.payout_currency
        if body.nda_text is not None:
            updates["nda_text"] = body.nda_text
        if body.nda_document_url is not None:
            updates["nda_document_url"] = body.nda_document_url
        if body.client_name is not None:
            updates["client_name"] = body.client_name
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [project_id]
        cur = _real_dict_cursor(conn)
        cur.execute(f"UPDATE projects SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE projects SET {set_clause} WHERE id = %s", vals)
        cur.execute("SELECT * FROM projects WHERE id = ?" if USE_SQLITE else "SELECT * FROM projects WHERE id = %s", (project_id,))
        updated = cur.fetchone()
    return {"project": dict(updated) if updated else {}}


@app.post("/api/projects/{project_id}/mark-complete")
def mark_project_complete(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])
        _set_project_complete(conn, project_id)
    return {"ok": True, "project_id": project_id, "status": "completed"}


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner"])
        cur = conn.cursor()
        cur.execute("DELETE FROM projects WHERE id = ?" if USE_SQLITE else "DELETE FROM projects WHERE id = %s", (project_id,))
    return {"ok": True}


# ── Task Import from Algolia ──────────────────────────────────────────────

@app.post("/api/projects/{project_id}/import")
async def import_segments(project_id: str, body: ImportRequest, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])

    if not ALGOLIA_APP_ID or not ALGOLIA_API_KEY:
        raise HTTPException(status_code=503, detail="Algolia not configured")

    filters = body.filters or project.get("algolia_filters") or ""
    index_name = project.get("algolia_index") or "african_language_podcasts"

    try:
        url = f"https://{ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/{index_name}/query"
        payload = {
            "params": f"hitsPerPage={body.limit}{'&filters=' + filters if filters else ''}&attributesToRetrieve=objectID,transcript,title,audio_path,metadata,categories,_tags"
        }
        headers = {
            "X-Algolia-Application-Id": ALGOLIA_APP_ID,
            "X-Algolia-API-Key": ALGOLIA_API_KEY,
            "Content-Type": "application/json",
        }
        async with httpx.AsyncClient() as client:
            resp = await client.post(url, headers=headers, json=payload, timeout=15)
            resp.raise_for_status()
            data = resp.json()
            hits = data.get("hits", [])
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Algolia search failed: {e}")

    if not hits:
        return {"imported": 0, "total": 0, "message": "No segments match the given filters"}

    iaa_rate = project["iaa_sample_rate"]
    gold_size = project["gold_set_size"]
    imported = 0

    with _db() as conn:
        for hit in hits:
            segment_id = hit.get("objectID")
            if not segment_id:
                continue
            segment_data = {
                "objectID": segment_id,
                "transcript": hit.get("transcript", ""),
                "title": hit.get("title", ""),
                "audio_url": f"/audio/{Path(hit.get('metadata', {}).get('audio_path', segment_id)).name}",
                "metadata": hit.get("metadata", {}),
                "categories": hit.get("categories", {}),
                "_tags": hit.get("_tags", []),
            }
            tid = _new_id()
            now = _dt_now()
            cur = conn.cursor()
            try:
                if USE_SQLITE:
                    cur.execute(
                        "INSERT OR IGNORE INTO tasks (id, project_id, segment_id, segment_data, task_type, status, created_at) VALUES (?, ?, ?, ?, 'review', 'pending', ?)",
                        (tid, project_id, segment_id, json.dumps(segment_data), now),
                    )
                else:
                    cur.execute(
                        """INSERT INTO tasks (project_id, segment_id, segment_data, task_type, status)
                           VALUES (%s, %s, %s::jsonb, 'review', 'pending')
                           ON CONFLICT (project_id, segment_id, task_type) DO NOTHING""",
                        (project_id, segment_id, json.dumps(segment_data)),
                    )
                # Check rowcount for SQLite — rowcount is 0 for INSERT OR IGNORE conflict
                if USE_SQLITE:
                    imported += 1
                elif cur.rowcount > 0:
                    imported += 1
            except Exception:
                conn.rollback()
                raise

        if USE_SQLITE and imported > 0:
            imported = list(hits)  # Recompute below
            # Simple: count how many review tasks now exist
            cur = _real_dict_cursor(conn)
            cur.execute("SELECT COUNT(*) as cnt FROM tasks WHERE project_id = ? AND task_type = 'review'", (project_id,))
            imported = dict(cur.fetchone())["cnt"]

        # Seed gold set tasks
        if gold_size > 0:
            cur = _real_dict_cursor(conn)
            cur.execute(
                "SELECT id FROM tasks WHERE project_id = ? AND task_type = 'review' AND status = 'pending' LIMIT ?" if USE_SQLITE
                else "SELECT id FROM tasks WHERE project_id = %s AND task_type = 'review' AND status = 'pending' LIMIT %s",
                (project_id, gold_size),
            )
            gold_candidates = cur.fetchall()
            for gc in gold_candidates:
                gc = dict(gc)
                cur = conn.cursor()
                cur.execute("UPDATE tasks SET task_type = 'gold' WHERE id = ?" if USE_SQLITE else "UPDATE tasks SET task_type = 'gold' WHERE id = %s", (gc["id"],))

        # Create IAA duplicates
        if iaa_rate > 0:
            cur = _real_dict_cursor(conn)
            cur.execute(
                "SELECT id, segment_data FROM tasks WHERE project_id = ? AND task_type = 'review' AND status = 'pending'" if USE_SQLITE
                else "SELECT id, segment_data FROM tasks WHERE project_id = %s AND task_type = 'review' AND status = 'pending'",
                (project_id,),
            )
            review_tasks = [dict(r) for r in cur.fetchall()]
            sample_count = max(1, min(int(len(review_tasks) * iaa_rate), len(review_tasks)))
            sampled = random.sample(review_tasks, sample_count) if sample_count <= len(review_tasks) else review_tasks
            for original in sampled:
                dup_id = _new_id()
                now = _dt_now()
                seg_data = original.get("segment_data", {})
                if isinstance(seg_data, str):
                    seg_data = json.loads(seg_data)
                cur = conn.cursor()
                try:
                    if USE_SQLITE:
                        cur.execute(
                            "INSERT OR IGNORE INTO tasks (id, project_id, segment_id, segment_data, task_type, iaa_parent_id, status, created_at) VALUES (?, ?, ?, ?, 'iaa_duplicate', ?, 'pending', ?)",
                            (dup_id, project_id, seg_data.get("objectID", ""), json.dumps(seg_data), original["id"], now),
                        )
                    else:
                        cur.execute(
                            """INSERT INTO tasks (project_id, segment_id, segment_data, task_type, iaa_parent_id, status)
                               VALUES (%s, %s, %s::jsonb, 'iaa_duplicate', %s, 'pending')
                               ON CONFLICT (project_id, segment_id, task_type) DO NOTHING""",
                            (project_id, seg_data.get("objectID", ""), json.dumps(seg_data), original["id"]),
                        )
                except Exception:
                    conn.rollback()

    return {"imported": imported, "total": len(hits)}


# ── Tasks ─────────────────────────────────────────────────────────────────

@app.post("/api/projects/{project_id}/tasks")
def create_task(project_id: str, body: TaskCreate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])

        task_id = _new_id()
        payload = body.segment_data.copy() if isinstance(body.segment_data, dict) else {}
        if body.task_type == "collection":
            payload.setdefault("prompt", body.prompt or "")
            payload.setdefault("metadata", {})
            payload["metadata"].setdefault("task_type", "collection")
            if not payload.get("transcript") and body.prompt:
                payload["transcript"] = body.prompt

        if body.status not in {"pending", "in_progress", "submitted", "approved", "rejected"}:
            raise HTTPException(status_code=400, detail="Invalid status")

        now = _dt_now()
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO tasks (id, project_id, segment_id, segment_data, task_type, status, priority, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (task_id, project_id, body.segment_id, json.dumps(payload), body.task_type, body.status, body.priority, now),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO tasks (project_id, segment_id, segment_data, task_type, status, priority) VALUES (%s, %s, %s::jsonb, %s, %s, %s) RETURNING id",
                (project_id, body.segment_id, json.dumps(payload), body.task_type, body.status, body.priority),
            )
            task_id = dict(cur.fetchone())["id"]

    return {"task": {"id": task_id, "project_id": project_id, "segment_id": body.segment_id, "task_type": body.task_type, "status": body.status, "segment_data": payload}}


@app.get("/api/projects/{project_id}/tasks")
def list_tasks(project_id: str, request: Request,
               status: Optional[str] = Query(None),
               task_type: Optional[str] = Query(None),
               assigned_to: Optional[str] = Query(None),
               limit: int = Query(100, ge=1, le=1000),
               offset_val: int = Query(0, ge=0, alias="offset")):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        clauses = ["t.project_id = ?" if USE_SQLITE else "t.project_id = %s"]
        params: list[Any] = [project_id]
        if status:
            clauses.append("t.status = ?" if USE_SQLITE else "t.status = %s")
            params.append(status)
        if task_type:
            clauses.append("t.task_type = ?" if USE_SQLITE else "t.task_type = %s")
            params.append(task_type)
        if assigned_to:
            clauses.append("t.assigned_to = ?" if USE_SQLITE else "t.assigned_to = %s")
            params.append(assigned_to)
        where = " AND ".join(clauses)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute(f"SELECT t.* FROM tasks t WHERE {where} ORDER BY t.priority DESC, t.created_at ASC LIMIT ? OFFSET ?",
                        params + [limit, offset_val])
            rows = cur.fetchall()
            cur.execute(f"SELECT COUNT(*) as cnt FROM tasks t WHERE {where}", params)
            total = dict(cur.fetchone())["cnt"]
        else:
            cur.execute(f"SELECT t.* FROM tasks t WHERE {where} ORDER BY t.priority DESC, t.created_at ASC LIMIT %s OFFSET %s",
                        params + [limit, offset_val])
            rows = cur.fetchall()
            cur.execute(f"SELECT COUNT(*) as cnt FROM tasks t WHERE {where}", params)
            total = dict(cur.fetchone())["cnt"]
        tasks_out = []
        for r in rows:
            d = dict(r)
            if "segment_data" in d and isinstance(d["segment_data"], str):
                try:
                    d["segment_data"] = json.loads(d["segment_data"])
                except Exception:
                    pass
            tasks_out.append(d)
    return {"tasks": tasks_out, "total": total}


@app.get("/api/projects/{project_id}/tasks/next")
def next_task(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute(
                "SELECT t.* FROM tasks t WHERE t.project_id = ? AND t.status = 'pending' ORDER BY t.priority DESC, t.created_at ASC LIMIT 1",
                (project_id,),
            )
        else:
            cur.execute(
                "SELECT t.* FROM tasks t WHERE t.project_id = %s AND t.status = 'pending' ORDER BY t.priority DESC, t.created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED",
                (project_id,),
            )
        task = cur.fetchone()
        if not task:
            return {"task": None, "message": "No pending tasks"}
        now = _dt_now()
        cur.execute(
            "UPDATE tasks SET status = 'in_progress', assigned_to = ?, locked_at = ? WHERE id = ?" if USE_SQLITE
            else "UPDATE tasks SET status = 'in_progress', assigned_to = %s, locked_at = NOW() WHERE id = %s",
            (user_id, now, task["id"]) if USE_SQLITE else (user_id, task["id"]),
        )
        d = dict(task)
        if "segment_data" in d and isinstance(d["segment_data"], str):
            try:
                d["segment_data"] = json.loads(d["segment_data"])
            except Exception:
                pass
    return {"task": d}


@app.get("/api/tasks/{task_id}")
def get_task(task_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT t.* FROM tasks t WHERE t.id = ?" if USE_SQLITE else "SELECT t.* FROM tasks t WHERE t.id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        d = dict(task)
        if "segment_data" in d and isinstance(d["segment_data"], str):
            try:
                d["segment_data"] = json.loads(d["segment_data"])
            except Exception:
                pass
    return {"task": d}


@app.post("/api/tasks/{task_id}/claim")
def claim_task(task_id: str, request: Request):
    user_id = _require_user(request)
    now = _dt_now()
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s FOR UPDATE", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        if task["status"] != "pending":
            raise HTTPException(status_code=409, detail=f"Task already {task['status']}")
        cur.execute(
            "UPDATE tasks SET status = 'in_progress', assigned_to = ?, locked_at = ? WHERE id = ?" if USE_SQLITE
            else "UPDATE tasks SET status = 'in_progress', assigned_to = %s, locked_at = NOW() WHERE id = %s",
            (user_id, now, task_id) if USE_SQLITE else (user_id, task_id),
        )
    return {"ok": True}


@app.post("/api/tasks/{task_id}/skip")
def skip_task(task_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        cur.execute(
            "UPDATE tasks SET status = 'pending', assigned_to = NULL, locked_at = NULL WHERE id = ?" if USE_SQLITE
            else "UPDATE tasks SET status = 'pending', assigned_to = NULL, locked_at = NULL WHERE id = %s",
            (task_id,),
        )
    return {"ok": True}


@app.post("/api/tasks/{task_id}/review")
def review_task(task_id: str, body: TaskReview, request: Request):
    user_id = _require_user(request)
    if body.status not in {"approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Status must be approved or rejected")

    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        if task["status"] not in {"submitted", "in_progress"}:
            raise HTTPException(status_code=409, detail=f"Task already {task['status']}")
        cur.execute(
            "UPDATE tasks SET status = ?, assigned_to = NULL, locked_at = NULL WHERE id = ?" if USE_SQLITE
            else "UPDATE tasks SET status = %s, assigned_to = NULL, locked_at = NULL WHERE id = %s",
            (body.status, task_id),
        )
        if body.notes:
            cur.execute(
                "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ? )" if USE_SQLITE
                else "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s, %s)",
                (
                    _dt_now(),
                    2,
                    str(task["id"]),
                    json.dumps({"review_note": body.notes, "status": body.status}),
                    json.dumps({"task_type": task["task_type"], "segment_id": task["segment_id"], "review": True}),
                    user_id,
                    task["id"],
                    task["project_id"],
                    0,
                ) if USE_SQLITE else (
                    _dt_now(),
                    2,
                    str(task["id"]),
                    json.dumps({"review_note": body.notes, "status": body.status}),
                    json.dumps({"task_type": task["task_type"], "segment_id": task["segment_id"], "review": True}),
                    user_id,
                    task["id"],
                    task["project_id"],
                    0,
                )
            )
    return {"ok": True, "task_id": task_id, "status": body.status}


@app.post("/api/tasks/{task_id}/record")
def submit_collection(task_id: str, body: CollectionSubmit, request: Request):
    user_id = _require_user(request)
    now = _dt_now()
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        if task["status"] not in ("in_progress", "pending"):
            raise HTTPException(status_code=409, detail=f"Task already {task['status']}")

        seg_data = task["segment_data"]
        if isinstance(seg_data, str):
            seg_data = json.loads(seg_data)
        seg_data = seg_data if isinstance(seg_data, dict) else {}

        audio_filename = None
        if body.audio_data:
            audio_dir = _audio_dir()
            audio_dir.mkdir(parents=True, exist_ok=True)
            audio_format = (body.audio_format or "webm").replace("audio/", "")
            extension = "wav" if audio_format.startswith("wav") else "webm" if audio_format.startswith("webm") else "mp3" if audio_format.startswith("mpeg") else "bin"
            audio_filename = f"{task_id}-{uuid.uuid4().hex}.{extension}"
            audio_bytes = body.audio_data
            if ";base64," in audio_bytes:
                audio_bytes = audio_bytes.split(";base64,", 1)[1]
            try:
                decoded = base64.b64decode(audio_bytes, validate=True)
            except Exception:
                decoded = base64.b64decode(audio_bytes)
            (audio_dir / audio_filename).write_bytes(decoded)
            seg_data["audio_url"] = f"/audio/{audio_filename}"

        if body.audio_url:
            seg_data["audio_url"] = body.audio_url
        if body.transcript:
            seg_data["transcript"] = body.transcript
        seg_data["metadata"] = {**(seg_data.get("metadata") or {}), "task_type": "collection", "submitted_by": user_id, "submitted_at": now}
        seg_data["notes"] = body.notes

        annotation = {
            "transcript_corrected": body.transcript,
            "audio_url": seg_data.get("audio_url"),
            "notes": body.notes,
            "time_spent_ms": body.time_spent_ms,
            "collection_task": True,
        }
        annotation_json = json.dumps(annotation)
        meta_json = json.dumps({"task_type": task["task_type"], "segment_id": task["segment_id"]})

        if USE_SQLITE:
            cur.execute(
                "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (now, 2, str(task["id"]), annotation_json, meta_json, user_id, task["id"], task["project_id"], body.time_spent_ms),
            )
            ann_id = cur.lastrowid
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s, %s) RETURNING id",
                (now, 2, str(task["id"]), annotation_json, meta_json, user_id, task["id"], task["project_id"], body.time_spent_ms),
            )
            ann_id = dict(cur.fetchone())["id"]

        cur = conn.cursor()
        cur.execute(
            "UPDATE tasks SET status = ?, segment_data = ? WHERE id = ?" if USE_SQLITE else "UPDATE tasks SET status = %s, segment_data = %s::jsonb WHERE id = %s",
            ("submitted", json.dumps(seg_data), task_id) if USE_SQLITE else ("submitted", json.dumps(seg_data), task_id),
        )
    return {"ok": True, "annotation_id": ann_id, "audio_url": f"/audio/{audio_filename}" if audio_filename else (body.audio_url or None)}


@app.post("/api/tasks/{task_id}/submit")
def submit_annotation(task_id: str, body: AnnotationSubmit, request: Request):
    user_id = _require_user(request)
    now = _dt_now()
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_access(conn, user_id, str(task["project_id"]))
        if task["status"] not in ("in_progress", "pending"):
            raise HTTPException(status_code=409, detail=f"Task already {task['status']}")

        annotation = {
            "transcript_corrected": body.transcript_corrected,
            "labels": body.labels,
            "preferred_model": body.preferred_model,
            "notes": body.notes,
            "accepted_by_reviewer": body.accepted_by_reviewer,
        }
        annotation_json = json.dumps(annotation)
        meta_json = json.dumps({"task_type": task["task_type"], "segment_id": task["segment_id"]})

        if USE_SQLITE:
            cur.execute(
                "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (now, 2, str(task["id"]), annotation_json, meta_json, user_id, task["id"], task["project_id"], body.time_spent_ms),
            )
            ann_id = cur.lastrowid
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO annotations (submitted_at, export_version, task_id, annotation, meta, user_id, task_uuid, project_id, time_spent_ms) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s, %s) RETURNING id",
                (now, 2, str(task["id"]), annotation_json, meta_json, user_id, task["id"], task["project_id"], body.time_spent_ms),
            )
            ann_id = dict(cur.fetchone())["id"]

        new_status = "submitted"
        cur.execute("UPDATE tasks SET status = ? WHERE id = ?" if USE_SQLITE else "UPDATE tasks SET status = %s WHERE id = %s", (new_status, task_id))

        # Compute IAA if this is a duplicate
        if task["task_type"] == "iaa_duplicate" and task["iaa_parent_id"]:
            parent_id = task["iaa_parent_id"]
            cur = _real_dict_cursor(conn)
            cur.execute(
                "SELECT annotation FROM annotations WHERE task_uuid = ? ORDER BY submitted_at DESC LIMIT 1" if USE_SQLITE
                else "SELECT annotation FROM annotations WHERE task_uuid = %s ORDER BY submitted_at DESC LIMIT 1",
                (parent_id,),
            )
            parent_ann = cur.fetchone()
            if parent_ann:
                parent_data = parent_ann["annotation"]
                if isinstance(parent_data, str):
                    parent_data = json.loads(parent_data)
                parent_text = parent_data.get("transcript_corrected", "")
                child_text = body.transcript_corrected
                wer_score = _wer(parent_text, child_text)
                iaa_id = _new_id()
                cur = conn.cursor()
                if USE_SQLITE:
                    cur.execute(
                        "INSERT INTO iaa_scores (id, project_id, task_original, task_duplicate, agreement_score, metric, computed_at) VALUES (?, ?, ?, ?, ?, 'wer', ?)",
                        (iaa_id, task["project_id"], parent_id, task["id"], 1.0 - wer_score, now),
                    )
                else:
                    cur.execute(
                        "INSERT INTO iaa_scores (project_id, task_original, task_duplicate, agreement_score, metric) VALUES (%s, %s, %s, %s, 'wer')",
                        (task["project_id"], parent_id, task["id"], 1.0 - wer_score),
                    )
    return {"ok": True, "annotation_id": ann_id}


# ── Progress ──────────────────────────────────────────────────────────────

@app.get("/api/projects/{project_id}/progress")
def get_progress(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        cur.execute(
            "SELECT task_id FROM annotations WHERE project_id = ? AND user_id = ?" if USE_SQLITE
            else "SELECT task_id FROM annotations WHERE project_id = %s AND user_id = %s",
            (project_id, user_id),
        )
        completed = [dict(r)["task_id"] for r in cur.fetchall()]
        cur.execute("SELECT COUNT(*) as total FROM tasks WHERE project_id = ?" if USE_SQLITE else "SELECT COUNT(*) as total FROM tasks WHERE project_id = %s", (project_id,))
        total = dict(cur.fetchone())["total"]
    return {"completed_task_ids": completed, "total": total}


# ── QA / IAA ──────────────────────────────────────────────────────────────

@app.get("/api/projects/{project_id}/qa/stats")
def qa_stats(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT
                    COUNT(*) AS total_iaa,
                    AVG(agreement_score) AS avg_agreement,
                    COUNT(*) AS high_agreement
                FROM iaa_scores WHERE project_id = ?
            """, (project_id,))
        else:
            cur.execute("""
                SELECT
                    COUNT(*) AS total_iaa,
                    AVG(agreement_score) AS avg_agreement,
                    COUNT(*) FILTER (WHERE agreement_score >= 0.8) AS high_agreement
                FROM iaa_scores WHERE project_id = %s
            """, (project_id,))
        iaa_stats = dict(cur.fetchone())

        cur.execute(
            "SELECT a.user_id, COUNT(*) as tasks_done, AVG(a.time_spent_ms) as avg_time_ms FROM annotations a JOIN tasks t ON t.id = a.task_uuid WHERE t.project_id = ? AND a.user_id IS NOT NULL GROUP BY a.user_id ORDER BY tasks_done DESC" if USE_SQLITE
            else "SELECT a.user_id, COUNT(*) as tasks_done, AVG(a.time_spent_ms)::INT as avg_time_ms FROM annotations a JOIN tasks t ON t.id = a.task_uuid WHERE t.project_id = %s AND a.user_id IS NOT NULL GROUP BY a.user_id ORDER BY tasks_done DESC",
            (project_id,),
        )
        reviewer_stats = [dict(r) for r in cur.fetchall()]

        cur.execute(
            "SELECT a.user_id, COUNT(*) as gold_tasks FROM annotations a JOIN tasks t ON t.id = a.task_uuid WHERE t.project_id = ? AND t.task_type = 'gold' AND a.user_id IS NOT NULL GROUP BY a.user_id" if USE_SQLITE
            else "SELECT a.user_id, COUNT(*) as gold_tasks FROM annotations a JOIN tasks t ON t.id = a.task_uuid WHERE t.project_id = %s AND t.task_type = 'gold' AND a.user_id IS NOT NULL GROUP BY a.user_id",
            (project_id,),
        )
        gold_stats = [dict(r) for r in cur.fetchall()]

    return {"iaa": iaa_stats, "reviewers": reviewer_stats, "gold": gold_stats}


# ── Exports ───────────────────────────────────────────────────────────────

@app.post("/api/projects/{project_id}/exports")
def create_export(project_id: str, body: ExportCreate, request: Request):
    user_id = _require_user(request)
    eid = _new_id()
    now = _dt_now()
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO exports (id, project_id, batch_size, filters, status, created_by, created_at) VALUES (?, ?, 0, ?, 'pending', ?, ?)",
                (eid, project_id, json.dumps(body.filters), user_id, now),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO exports (project_id, batch_size, filters, status, created_by) VALUES (%s, %s, %s::jsonb, 'pending', %s) RETURNING *",
                (project_id, 0, json.dumps(body.filters), user_id),
            )
            eid = dict(cur.fetchone())["id"]
    return {"export": {"id": eid, "project_id": project_id, "status": "pending"}}


@app.get("/api/projects/{project_id}/exports")
def list_exports(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM exports WHERE project_id = ? ORDER BY created_at DESC" if USE_SQLITE else "SELECT * FROM exports WHERE project_id = %s ORDER BY created_at DESC", (project_id,))
        rows = [dict(r) for r in cur.fetchall()]
    return {"exports": rows}


@app.post("/api/projects/{project_id}/exports/csv")
def export_csv(project_id: str, body: ExportCsvRequest, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])

        if not _is_project_complete(conn, project_id):
            raise HTTPException(
                status_code=403,
                detail="Project is not marked as complete; export is only allowed when all tasks have been audited.",
            )

        filters = body.filters or {}
        language = filters.get("language")
        dialect = filters.get("dialect")

        cur = _real_dict_cursor(conn)
        base_params = [project_id]
        where_clauses = ["t.status = 'approved'"]
        if language:
            where_clauses.append("LOWER(t.segment_data ->> 'metadata' ->> 'language') = ?" if USE_SQLITE else "LOWER((t.segment_data->'metadata'->>'language')) = %s")
            base_params.append(language.lower())
        if dialect:
            where_clauses.append("LOWER(t.segment_data ->> 'metadata' ->> 'dialect') = ?" if USE_SQLITE else "LOWER((t.segment_data->'metadata'->>'dialect')) = %s")
            base_params.append(dialect.lower())

        where = " AND ".join(where_clauses)
        if USE_SQLITE:
            cur.execute(
                f"SELECT t.*, a.annotation, a.submitted_at, a.user_id as annotator_id "
                f"FROM tasks t JOIN annotations a ON a.task_uuid = t.id "
                f"WHERE t.project_id = ? AND {' AND '.join(where_clauses)} ORDER BY t.created_at",
                base_params,
            )
        else:
            cur.execute(
                f"SELECT t.*, a.annotation::text as annotation, a.submitted_at, a.user_id as annotator_id "
                f"FROM tasks t JOIN annotations a ON a.task_uuid = t.id "
                f"WHERE t.project_id = %s AND {' AND '.join(where_clauses)} ORDER BY t.created_at",
                base_params,
            )

        task_rows = [dict(r) for r in cur.fetchall()]

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Task ID", "Segment ID", "Task Type", "Language", "Dialect", "Speaker",
        "Duration", "Word Count", "Status", "Transcript Corrected", "Labels",
        "Contributor Name", "Contributor Email", "Submitted At",
    ])

    for r in task_rows:
        seg_data = r.get("segment_data", {})
        if isinstance(seg_data, str):
            try:
                seg_data = json.loads(seg_data)
            except Exception:
                seg_data = {}
        if not isinstance(seg_data, dict):
            seg_data = {}
        meta = seg_data.get("metadata", {}) if isinstance(seg_data.get("metadata"), dict) else {}
        ann_data = r.get("annotation")
        if isinstance(ann_data, str):
            try:
                ann_data = json.loads(ann_data)
            except Exception:
                ann_data = {}
        if not isinstance(ann_data, dict):
            ann_data = {}
        labels = ann_data.get("labels", [])
        labels_str = ", ".join(labels) if isinstance(labels, list) else str(labels)
        transcript = ann_data.get("transcript_corrected", "")
        writer.writerow([
            r.get("id", ""),
            r.get("segment_id", ""),
            r.get("task_type", ""),
            meta.get("language", ""),
            meta.get("dialect", ""),
            meta.get("speaker_id", ""),
            meta.get("duration_sec", ""),
            r.get("word_count", ""),
            r.get("status", ""),
            transcript,
            labels_str,
            "",
            "",
            r.get("submitted_at", ""),
        ])

    content = buf.getvalue()
    headers = {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": f'attachment; filename="export-{project_id}.csv"',
    }
    return Response(content=content, media_type="text/csv; charset=utf-8", headers=headers)


@app.post("/api/projects/{project_id}/exports/json")
def export_json(project_id: str, body: ExportJsonRequest, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])

        if not _is_project_complete(conn, project_id):
            raise HTTPException(
                status_code=403,
                detail="Project is not marked as complete; export is only allowed when all tasks have been audited.",
            )

        filters = body.filters or {}
        language = filters.get("language")
        dialect = filters.get("dialect")

        cur = _real_dict_cursor(conn)
        base_params = [project_id]
        where_clauses = ["t.status = 'approved'"]
        if language:
            where_clauses.append("LOWER(t.segment_data ->> 'metadata' ->> 'language') = ?" if USE_SQLITE else "LOWER((t.segment_data->'metadata'->>'language')) = %s")
            base_params.append(language.lower())
        if dialect:
            where_clauses.append("LOWER(t.segment_data ->> 'metadata' ->> 'dialect') = ?" if USE_SQLITE else "LOWER((t.segment_data->'metadata'->>'dialect')) = %s")
            base_params.append(dialect.lower())

        where = " AND ".join(where_clauses)
        if USE_SQLITE:
            cur.execute(
                f"SELECT t.*, a.annotation, a.submitted_at, a.user_id as annotator_id "
                f"FROM tasks t JOIN annotations a ON a.task_uuid = t.id "
                f"WHERE t.project_id = ? AND {' AND '.join(where_clauses)} ORDER BY t.created_at",
                base_params,
            )
        else:
            cur.execute(
                f"SELECT t.*, a.annotation::text as annotation, a.submitted_at, a.user_id as annotator_id "
                f"FROM tasks t JOIN annotations a ON a.task_uuid = t.id "
                f"WHERE t.project_id = %s AND {' AND '.join(where_clauses)} ORDER BY t.created_at",
                base_params,
            )

        task_rows = [dict(r) for r in cur.fetchall()]

    export_version = 3
    tasks_out = []
    for r in task_rows:
        seg_data = r.get("segment_data", {})
        if isinstance(seg_data, str):
            try:
                seg_data = json.loads(seg_data)
            except Exception:
                seg_data = {}
        if not isinstance(seg_data, dict):
            seg_data = {}
        meta = seg_data.get("metadata", {}) if isinstance(seg_data.get("metadata"), dict) else {}
        ann_data = r.get("annotation")
        if isinstance(ann_data, str):
            try:
                ann_data = json.loads(ann_data)
            except Exception:
                ann_data = {}
        if not isinstance(ann_data, dict):
            ann_data = {}
        tasks_out.append({
            "task_id": r.get("id"),
            "segment_id": r.get("segment_id"),
            "task_type": r.get("task_type"),
            "language": meta.get("language", ""),
            "dialect": meta.get("dialect", ""),
            "speaker": meta.get("speaker_id", ""),
            "duration_sec": meta.get("duration_sec"),
            "word_count": r.get("word_count"),
            "status": r.get("status"),
            "transcript_corrected": ann_data.get("transcript_corrected", ""),
            "labels": ann_data.get("labels", []),
            "notes": ann_data.get("notes", ""),
            "submitted_at": r.get("submitted_at"),
            "export_version": export_version,
        })

    return {"count": len(tasks_out), "export_version": export_version, "tasks": tasks_out}


# ── Auth helpers (agency) ──────────────────────────────────────────────────

def _require_project_admin(conn, user_id: str, project_id: str) -> dict:
    project = _require_project_access(conn, user_id, project_id)
    _require_team_member(conn, user_id, str(project["team_id"]), roles=["owner", "admin"])
    return project


# ── Contributors ───────────────────────────────────────────────────────────

@app.post("/api/contributors")
def create_contributor(body: ContributorCreate, request: Request):
    user_id = _require_user(request)
    cid = _new_id()
    now = _dt_now()
    with _db() as conn:
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO contributors (id, email, full_name, languages, native_language, dialect, age_band, accent_exposure_months, payout_method, vendor_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)",
                (
                    cid,
                    body.email,
                    body.full_name,
                    json.dumps(body.languages),
                    body.native_language,
                    body.dialect,
                    body.age_band,
                    body.accent_exposure_months,
                    json.dumps(body.payout_method),
                    body.vendor_id,
                    now,
                ),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO contributors (email, full_name, languages, native_language, dialect, age_band, accent_exposure_months, payout_method, vendor_id, status) VALUES (%s, %s, %s::jsonb, %s, %s, %s, %s, %s::jsonb, %s, 'active') RETURNING *",
                (
                    body.email,
                    body.full_name,
                    json.dumps(body.languages),
                    body.native_language,
                    body.dialect,
                    body.age_band,
                    body.accent_exposure_months,
                    json.dumps(body.payout_method),
                    body.vendor_id,
                ),
            )
            cid = dict(cur.fetchone())["id"]
    return {"contributor": {"id": cid, "email": body.email, "full_name": body.full_name, "status": "active"}}

@app.get("/api/contributors")
def list_contributors(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM contributors ORDER BY created_at DESC" if USE_SQLITE else "SELECT * FROM contributors ORDER BY created_at DESC")
        rows = []
        for r in cur.fetchall():
            d = dict(r)
            for field in ("languages", "payout_method"):
                if field in d and isinstance(d[field], str):
                    try:
                        d[field] = json.loads(d[field])
                    except Exception:
                        pass
            rows.append(d)
    return {"contributors": rows}

@app.get("/api/contributors/{contributor_id}")
def get_contributor(contributor_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM contributors WHERE id = ?" if USE_SQLITE else "SELECT * FROM contributors WHERE id = %s", (contributor_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Contributor not found")
        d = dict(row)
        for field in ("languages", "payout_method"):
            if field in d and isinstance(d[field], str):
                try:
                    d[field] = json.loads(d[field])
                except Exception:
                    pass
    return {"contributor": d}

@app.put("/api/contributors/{contributor_id}")
def update_contributor(contributor_id: str, body: ContributorUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        updates = {}
        if body.full_name is not None:
            updates["full_name"] = body.full_name
        if body.languages is not None:
            updates["languages"] = json.dumps(body.languages)
        if body.native_language is not None:
            updates["native_language"] = body.native_language
        if body.dialect is not None:
            updates["dialect"] = body.dialect
        if body.age_band is not None:
            updates["age_band"] = body.age_band
        if body.accent_exposure_months is not None:
            updates["accent_exposure_months"] = body.accent_exposure_months
        if body.payout_method is not None:
            updates["payout_method"] = json.dumps(body.payout_method)
        if body.vendor_id is not None:
            updates["vendor_id"] = body.vendor_id
        if body.status is not None:
            updates["status"] = body.status
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [contributor_id]
        cur = _real_dict_cursor(conn)
        cur.execute(f"UPDATE contributors SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE contributors SET {set_clause} WHERE id = %s", vals)
        cur.execute("SELECT * FROM contributors WHERE id = ?" if USE_SQLITE else "SELECT * FROM contributors WHERE id = %s", (contributor_id,))
        updated = cur.fetchone()
    return {"contributor": dict(updated) if updated else {}}

@app.post("/api/contributors/{contributor_id}/verify-language")
def verify_language(contributor_id: str, body: LanguageVerify, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM contributors WHERE id = ?" if USE_SQLITE else "SELECT * FROM contributors WHERE id = %s", (contributor_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Contributor not found")
        d = dict(row)
        languages = d.get("languages", "[]")
        if isinstance(languages, str):
            languages = json.loads(languages)
        found = False
        for lang in languages:
            if isinstance(lang, dict) and lang.get("language") == body.language:
                lang["verified"] = body.verified
                found = True
                break
        if not found:
            languages.append({"language": body.language, "verified": body.verified})
        cur.execute(
            "UPDATE contributors SET languages = ? WHERE id = ?" if USE_SQLITE else "UPDATE contributors SET languages = %s::jsonb WHERE id = %s",
            (json.dumps(languages), contributor_id),
        )
    return {"ok": True}

@app.post("/api/contributors/{contributor_id}/payout-method")
def set_payout_method(contributor_id: str, body: ContributorUpdate, request: Request):
    user_id = _require_user(request)
    if body.payout_method is None:
        raise HTTPException(status_code=400, detail="payout_method required")
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute(
            "UPDATE contributors SET payout_method = ? WHERE id = ?" if USE_SQLITE else "UPDATE contributors SET payout_method = %s::jsonb WHERE id = %s",
            (json.dumps(body.payout_method), contributor_id),
        )
    return {"ok": True}


@app.get("/api/datasets")
def list_datasets(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute(
                "SELECT d.* FROM datasets d JOIN projects p ON p.id = d.project_id JOIN team_members tm ON tm.team_id = p.team_id WHERE tm.user_id = ? ORDER BY d.created_at DESC",
                (user_id,),
            )
        else:
            cur.execute(
                "SELECT d.* FROM datasets d JOIN projects p ON p.id = d.project_id JOIN team_members tm ON tm.team_id = p.team_id WHERE tm.user_id = %s ORDER BY d.created_at DESC",
                (user_id,),
            )
        rows = []
        for r in cur.fetchall():
            d = dict(r)
            if "metadata" in d and isinstance(d["metadata"], str):
                try:
                    d["metadata"] = json.loads(d["metadata"])
                except Exception:
                    pass
            rows.append(d)
    return {"datasets": rows}


@app.post("/api/datasets")
def create_dataset(body: DatasetCreate, request: Request):
    user_id = _require_user(request)
    data_id = _new_id()
    now = _dt_now()
    with _db() as conn:
        _require_project_access(conn, user_id, body.project_id)
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO datasets (id, project_id, name, description, language, region, schema_version, version, status, sample_count, quality_score, license, consent_required, metadata, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    data_id,
                    body.project_id,
                    body.name,
                    body.description,
                    body.language,
                    body.region,
                    body.schema_version,
                    body.version,
                    body.status,
                    body.sample_count,
                    body.quality_score,
                    body.license,
                    int(bool(body.consent_required)),
                    json.dumps(body.metadata),
                    user_id,
                    now,
                ),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO datasets (project_id, name, description, language, region, schema_version, version, status, sample_count, quality_score, license, consent_required, metadata, created_by) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s) RETURNING *",
                (
                    body.project_id,
                    body.name,
                    body.description,
                    body.language,
                    body.region,
                    body.schema_version,
                    body.version,
                    body.status,
                    body.sample_count,
                    body.quality_score,
                    body.license,
                    bool(body.consent_required),
                    json.dumps(body.metadata),
                    user_id,
                ),
            )
            data_id = dict(cur.fetchone())["id"]
    return {"dataset": {"id": data_id, "name": body.name, "status": body.status, "version": body.version}}


@app.post("/api/projects/{project_id}/datasets/package")
def package_dataset(project_id: str, body: DatasetPackageRequest, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        project = _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        cur.execute(
            "SELECT * FROM tasks WHERE project_id = ? AND status = 'approved' ORDER BY created_at DESC" if USE_SQLITE
            else "SELECT * FROM tasks WHERE project_id = %s AND status = 'approved' ORDER BY created_at DESC",
            (project_id,),
        )
        approved_rows = [dict(r) for r in cur.fetchall()]

        name = body.name or f"{project['name']} v{body.version}"
        release_metadata = {
            "source": "approved_project_manifest",
            "dataset_version": body.version,
            "generated_at": _dt_now(),
            "task_count": len(approved_rows),
            "release_notes": body.release_notes,
            "include_audio": bool(body.include_audio),
            "project_id": project_id,
        }
        payload = DatasetCreate(
            project_id=project_id,
            name=name,
            description=body.description or f"Auto-packaged dataset for {project['name']}.",
            language=body.language or "",
            region=body.region or "",
            schema_version="v1",
            version=body.version,
            status=body.status,
            sample_count=body.sample_count if body.sample_count is not None else len(approved_rows),
            quality_score=body.quality_score,
            license=body.license,
            consent_required=body.consent_required,
            metadata={**release_metadata, **body.metadata},
        )
        result = create_dataset(payload, request)
        dataset_id = result["dataset"]["id"]
        package_path = _write_dataset_package_zip(
            project_id=project_id,
            dataset_id=dataset_id,
            project_name=project["name"],
            dataset_name=name,
            version=body.version,
            description=payload.description,
            approved_rows=approved_rows,
            include_audio=bool(body.include_audio),
            extra_metadata={
                "release_notes": body.release_notes,
                "source": "approved_project_manifest",
            },
        )
        package_name = Path(package_path).name
        with _db() as conn:
            cur = conn.cursor()
            final_meta = {**payload.metadata, **_build_dataset_package_metadata(
                project_name=project["name"],
                dataset_name=name,
                version=body.version,
                description=payload.description,
                task_count=len(approved_rows),
                release_notes=body.release_notes,
                include_audio=bool(body.include_audio),
            )}
            final_meta["download_url"] = f"/api/datasets/{dataset_id}/download"
            final_meta["package_name"] = package_name
            if USE_SQLITE:
                cur.execute("UPDATE datasets SET metadata = ? WHERE id = ?", (json.dumps(final_meta), dataset_id))
            else:
                cur.execute("UPDATE datasets SET metadata = %s::jsonb WHERE id = %s", (json.dumps(final_meta), dataset_id))
        result["dataset"]["download_url"] = final_meta["download_url"]
        result["dataset"]["package_name"] = package_name
        return result


@app.get("/api/projects/{project_id}/datasets")
def list_project_datasets(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("SELECT * FROM datasets WHERE project_id = ? ORDER BY created_at DESC", (project_id,))
        else:
            cur.execute("SELECT * FROM datasets WHERE project_id = %s ORDER BY created_at DESC", (project_id,))
        rows = []
        for r in cur.fetchall():
            d = dict(r)
            if "metadata" in d and isinstance(d["metadata"], str):
                try:
                    d["metadata"] = json.loads(d["metadata"])
                except Exception:
                    pass
            rows.append(d)
    return {"datasets": rows}


@app.get("/api/datasets/{dataset_id}/download")
def download_dataset(dataset_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("SELECT d.*, p.name as project_name FROM datasets d JOIN projects p ON p.id = d.project_id WHERE d.id = ?", (dataset_id,))
        else:
            cur.execute("SELECT d.*, p.name as project_name FROM datasets d JOIN projects p ON p.id = d.project_id WHERE d.id = %s", (dataset_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Dataset not found")
        _require_project_access(conn, user_id, str(row["project_id"]))
        metadata = row.get("metadata") or {}
        if isinstance(metadata, str):
            try:
                metadata = json.loads(metadata)
            except Exception:
                metadata = {}
        package_name = metadata.get("package_name")
        if not package_name:
            raise HTTPException(status_code=404, detail="Dataset package not found")
        package_path = REPO_ROOT / "data" / "datasets" / str(row["project_id"]) / package_name
        if not package_path.is_file():
            raise HTTPException(status_code=404, detail="Dataset package not found")
        return FileResponse(str(package_path), media_type="application/zip", filename=package_name)


@app.get("/api/vendors")
def list_vendors(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM vendors ORDER BY created_at DESC" if USE_SQLITE else "SELECT * FROM vendors ORDER BY created_at DESC")
        rows = []
        for r in cur.fetchall():
            d = dict(r)
            for field in ("focus_languages",):
                if field in d and isinstance(d[field], str):
                    try:
                        d[field] = json.loads(d[field])
                    except Exception:
                        pass
            rows.append(d)
    return {"vendors": rows}


@app.post("/api/vendors")
def create_vendor(body: VendorCreate, request: Request):
    user_id = _require_user(request)
    vendor_id = _new_id()
    now = _dt_now()
    with _db() as conn:
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO vendors (id, name, contact_email, region, vendor_type, focus_languages, compliance_status, notes, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    vendor_id,
                    body.name,
                    body.contact_email,
                    body.region,
                    body.vendor_type,
                    json.dumps(body.focus_languages),
                    body.compliance_status,
                    body.notes,
                    body.status,
                    user_id,
                    now,
                ),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO vendors (name, contact_email, region, vendor_type, focus_languages, compliance_status, notes, status, created_by) VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s) RETURNING *",
                (
                    body.name,
                    body.contact_email,
                    body.region,
                    body.vendor_type,
                    json.dumps(body.focus_languages),
                    body.compliance_status,
                    body.notes,
                    body.status,
                    user_id,
                ),
            )
            vendor_id = dict(cur.fetchone())["id"]
    return {"vendor": {"id": vendor_id, "name": body.name, "status": body.status}}


@app.get("/api/vendors/{vendor_id}")
def get_vendor(vendor_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM vendors WHERE id = ?" if USE_SQLITE else "SELECT * FROM vendors WHERE id = %s", (vendor_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Vendor not found")
        d = dict(row)
        if isinstance(d.get("focus_languages"), str):
            try:
                d["focus_languages"] = json.loads(d["focus_languages"])
            except Exception:
                pass
    return {"vendor": d}


@app.put("/api/vendors/{vendor_id}")
def update_vendor(vendor_id: str, body: VendorUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        updates = {}
        for field, value in {
            "name": body.name,
            "contact_email": body.contact_email,
            "region": body.region,
            "vendor_type": body.vendor_type,
            "focus_languages": json.dumps(body.focus_languages) if body.focus_languages is not None else None,
            "compliance_status": body.compliance_status,
            "notes": body.notes,
            "status": body.status,
        }.items():
            if value is not None:
                updates[field] = value
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [vendor_id]
        cur = _real_dict_cursor(conn)
        cur.execute(f"UPDATE vendors SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE vendors SET {set_clause} WHERE id = %s", vals)
        cur.execute("SELECT * FROM vendors WHERE id = ?" if USE_SQLITE else "SELECT * FROM vendors WHERE id = %s", (vendor_id,))
        updated = cur.fetchone()
    return {"vendor": dict(updated) if updated else {}}


# ── Project Contributors / Invite Flow ─────────────────────────────────────

@app.post("/api/projects/{project_id}/invite")
def invite_contributor(project_id: str, body: InviteCreate, request: Request):
    user_id = _require_user(request)
    from secrets import token_urlsafe
    token = token_urlsafe(32)
    now = _dt_now()
    with _db() as conn:
        _require_project_admin(conn, user_id, project_id)
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO project_contributors (project_id, invite_token, status, created_at) VALUES (?, ?, 'invited', ?)",
                (project_id, token, now),
            )
            pid = cur.lastrowid
        else:
            cur = _real_dict_cursor(conn)
            cur.execute(
                "INSERT INTO project_contributors (project_id, invite_token, status) VALUES (%s, %s, 'invited') RETURNING id",
                (project_id, token),
            )
            pid = dict(cur.fetchone())["id"]
    invite_url = f"/#/register?token={token}&project_id={project_id}"
    return {"invite_url": invite_url, "token": token, "project_contributor_id": pid}

@app.post("/api/projects/{project_id}/accept-invite/{token}")
def accept_invite(project_id: str, token: str, body: AcceptInvite, request: Request):
    user_id = _require_user(request)
    cid = _new_id()
    now = _dt_now()
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute(
            "SELECT * FROM project_contributors WHERE project_id = ? AND invite_token = ? AND status = 'invited'" if USE_SQLITE
            else "SELECT * FROM project_contributors WHERE project_id = %s AND invite_token = %s AND status = 'invited'",
            (project_id, token),
        )
        pc = cur.fetchone()
        if not pc:
            raise HTTPException(status_code=404, detail="Invalid or expired invite")
        pc = dict(pc)

        if USE_SQLITE:
            cur.execute(
                "INSERT INTO contributors (id, email, full_name, languages, status, created_at) VALUES (?, ?, ?, ?, 'pending_verification', ?)",
                (cid, body.email, body.full_name, json.dumps(body.languages), now),
            )
            cur.execute(
                "UPDATE project_contributors SET contributor_id = ?, status = 'registered', invite_token = NULL WHERE id = ?",
                (cid, pc["id"]),
            )
        else:
            cur = _real_dict_cursor(conn)
            cur.execute(
                "INSERT INTO contributors (email, full_name, languages, status) VALUES (%s, %s, %s::jsonb, 'pending_verification') RETURNING id",
                (body.email, body.full_name, json.dumps(body.languages)),
            )
            cid = dict(cur.fetchone())["id"]
            cur.execute(
                "UPDATE project_contributors SET contributor_id = %s, status = 'registered', invite_token = NULL WHERE id = %s",
                (cid, pc["id"]),
            )
    return {"contributor_id": cid, "status": "registered"}

@app.get("/api/projects/{project_id}/contributors")
def list_project_contributors(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT pc.*, c.email, c.full_name, c.languages, c.status as contributor_status
                FROM project_contributors pc
                LEFT JOIN contributors c ON c.id = pc.contributor_id
                WHERE pc.project_id = ? ORDER BY pc.created_at DESC
            """, (project_id,))
        else:
            cur.execute("""
                SELECT pc.*, c.email, c.full_name, c.languages::text as languages, c.status as contributor_status
                FROM project_contributors pc
                LEFT JOIN contributors c ON c.id = pc.contributor_id
                WHERE pc.project_id = %s ORDER BY pc.created_at DESC
            """, (project_id,))
        rows = [dict(r) for r in cur.fetchall()]
        for r in rows:
            for field in ("languages",):
                if field in r and isinstance(r[field], str):
                    try:
                        r[field] = json.loads(r[field])
                    except Exception:
                        pass
    return {"contributors": rows}

@app.put("/api/projects/{project_id}/contributors/{contributor_id}")
def update_project_contributor(project_id: str, contributor_id: str, body: ContributorUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_admin(conn, user_id, project_id)
        updates = {}
        if body.status is not None:
            updates["status"] = body.status
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [project_id, contributor_id]
        cur = _real_dict_cursor(conn)
        cur.execute(
            f"UPDATE project_contributors SET {set_clause} WHERE project_id = ? AND contributor_id = ?" if USE_SQLITE
            else f"UPDATE project_contributors SET {set_clause} WHERE project_id = %s AND contributor_id = %s",
            vals,
        )
    return {"ok": True}


# ── NDA ────────────────────────────────────────────────────────────────────

@app.get("/api/projects/{project_id}/nda")
def get_nda(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT nda_text, nda_document_url FROM projects WHERE id = ?" if USE_SQLITE else "SELECT nda_text, nda_document_url FROM projects WHERE id = %s", (project_id,))
        row = cur.fetchone()
    return {"nda": dict(row) if row else {}}

@app.post("/api/projects/{project_id}/nda/sign")
def sign_nda(project_id: str, body: NdaSign, request: Request):
    user_id = _require_user(request)
    if not body.accepted:
        raise HTTPException(status_code=400, detail="NDA must be accepted")
    now = _dt_now()
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        if USE_SQLITE:
            cur = conn.cursor()
            cur.execute("SELECT id FROM contributors WHERE email = ? OR id = ?", (user_id, user_id))
            row = cur.fetchone()
            if row:
                cid = row[0]
                cur.execute("UPDATE project_contributors SET nda_signed_at = ?, status = 'nda_signed' WHERE project_id = ? AND contributor_id = ?",
                            (now, project_id, cid))
        else:
            cur = _real_dict_cursor(conn)
            cur.execute("UPDATE project_contributors SET nda_signed_at = NOW(), status = 'nda_signed' FROM contributors WHERE project_contributors.project_id = %s AND contributors.id = project_contributors.contributor_id AND (contributors.email = %s OR contributors.id = %s)",
                        (project_id, user_id, user_id))
    return {"ok": True, "signed_at": now}

@app.put("/api/projects/{project_id}/nda")
def update_nda(project_id: str, body: NdaUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_admin(conn, user_id, project_id)
        updates = {}
        if body.nda_text:
            updates["nda_text"] = body.nda_text
        if body.nda_document_url:
            updates["nda_document_url"] = body.nda_document_url
        if not updates:
            raise HTTPException(status_code=400, detail="nda_text or nda_document_url required")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [project_id]
        cur = _real_dict_cursor(conn)
        cur.execute(f"UPDATE projects SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE projects SET {set_clause} WHERE id = %s", vals)
    return {"ok": True}


# ── Briefs ─────────────────────────────────────────────────────────────────

@app.post("/api/projects/{project_id}/briefs")
def create_brief(project_id: str, body: BriefCreate, request: Request):
    user_id = _require_user(request)
    bid = _new_id()
    now = _dt_now()
    with _db() as conn:
        _require_project_admin(conn, user_id, project_id)
        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO briefs (id, project_id, title, description, external_url, external_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)",
                (bid, project_id, body.title, body.description, body.external_url, body.external_id, now),
            )
        else:
            import psycopg2.extras
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(
                "INSERT INTO briefs (project_id, title, description, external_url, external_id, status) VALUES (%s, %s, %s, %s, %s, 'draft') RETURNING *",
                (project_id, body.title, body.description, body.external_url, body.external_id),
            )
            bid = dict(cur.fetchone())["id"]
    return {"brief": {"id": bid, "title": body.title, "project_id": project_id, "status": "draft"}}

@app.get("/api/projects/{project_id}/briefs")
def list_briefs(project_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_access(conn, user_id, project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT b.*,
                    (SELECT COUNT(*) FROM tasks t WHERE t.brief_id = b.id) as total_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.brief_id = b.id AND t.status IN ('submitted', 'approved')) as completed_tasks
                FROM briefs b WHERE b.project_id = ? ORDER BY b.created_at DESC
            """, (project_id,))
        else:
            cur.execute("""
                SELECT b.*,
                    (SELECT COUNT(*) FROM tasks t WHERE t.brief_id = b.id) as total_tasks,
                    (SELECT COUNT(*) FROM tasks t WHERE t.brief_id = b.id AND t.status IN ('submitted', 'approved')) as completed_tasks
                FROM briefs b WHERE b.project_id = %s ORDER BY b.created_at DESC
            """, (project_id,))
        rows = [dict(r) for r in cur.fetchall()]
    return {"briefs": rows}

@app.get("/api/briefs/{brief_id}")
def get_brief(brief_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM briefs WHERE id = ?" if USE_SQLITE else "SELECT * FROM briefs WHERE id = %s", (brief_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Brief not found")
        _require_project_access(conn, user_id, str(dict(row)["project_id"]))
    return {"brief": dict(row)}

@app.put("/api/briefs/{brief_id}")
def update_brief(brief_id: str, body: BriefUpdate, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM briefs WHERE id = ?" if USE_SQLITE else "SELECT * FROM briefs WHERE id = %s", (brief_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Brief not found")
        _require_project_admin(conn, user_id, str(dict(row)["project_id"]))
        updates = {}
        if body.title is not None:
            updates["title"] = body.title
        if body.description is not None:
            updates["description"] = body.description
        if body.external_url is not None:
            updates["external_url"] = body.external_url
        if body.external_id is not None:
            updates["external_id"] = body.external_id
        if body.status is not None:
            updates["status"] = body.status
        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update")
        set_clause = ", ".join(f"{k} = ?" if USE_SQLITE else f"{k} = %s" for k in updates)
        vals = list(updates.values()) + [brief_id]
        cur.execute(f"UPDATE briefs SET {set_clause} WHERE id = ?" if USE_SQLITE else f"UPDATE briefs SET {set_clause} WHERE id = %s", vals)
    return {"ok": True}

@app.delete("/api/briefs/{brief_id}")
def delete_brief(brief_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM briefs WHERE id = ?" if USE_SQLITE else "SELECT * FROM briefs WHERE id = %s", (brief_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Brief not found")
        _require_project_admin(conn, user_id, str(dict(row)["project_id"]))
        cur = conn.cursor()
        cur.execute("UPDATE tasks SET brief_id = NULL WHERE brief_id = ?" if USE_SQLITE else "UPDATE tasks SET brief_id = NULL WHERE brief_id = %s", (brief_id,))
        cur.execute("DELETE FROM briefs WHERE id = ?" if USE_SQLITE else "DELETE FROM briefs WHERE id = %s", (brief_id,))
    return {"ok": True}


# ── Task Assignment ────────────────────────────────────────────────────────

@app.post("/api/tasks/{task_id}/assign")
def assign_task(task_id: str, body: AssignTask, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM tasks WHERE id = ?" if USE_SQLITE else "SELECT * FROM tasks WHERE id = %s", (task_id,))
        task = cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")
        _require_project_admin(conn, user_id, str(task["project_id"]))
        cur = conn.cursor()
        cur.execute(
            "UPDATE tasks SET assigned_contributor_id = ? WHERE id = ?" if USE_SQLITE
            else "UPDATE tasks SET assigned_contributor_id = %s WHERE id = %s",
            (body.contributor_id, task_id),
        )
    return {"ok": True}

@app.post("/api/briefs/{brief_id}/assign")
def assign_brief_tasks(brief_id: str, body: BulkAssignTasks, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM briefs WHERE id = ?" if USE_SQLITE else "SELECT * FROM briefs WHERE id = %s", (brief_id,))
        brief = cur.fetchone()
        if not brief:
            raise HTTPException(status_code=404, detail="Brief not found")
        _require_project_admin(conn, user_id, str(dict(brief)["project_id"]))
        cur = conn.cursor()
        task_ids = body.task_ids
        if not task_ids:
            if USE_SQLITE:
                cur.execute("UPDATE tasks SET assigned_contributor_id = ?, brief_id = ? WHERE brief_id = ?",
                            (body.contributor_id, brief_id, brief_id))
            else:
                cur.execute("UPDATE tasks SET assigned_contributor_id = %s WHERE brief_id = %s",
                            (body.contributor_id, brief_id))
        else:
            placeholders = ",".join("?" if USE_SQLITE else "%s" for _ in task_ids)
            cur.execute(
                f"UPDATE tasks SET assigned_contributor_id = ? WHERE id IN ({placeholders})" if USE_SQLITE
                else f"UPDATE tasks SET assigned_contributor_id = %s WHERE id IN ({placeholders})",
                [body.contributor_id] + task_ids,
            )
    return {"ok": True}

@app.post("/api/projects/{project_id}/tasks/bulk-assign")
def bulk_assign_tasks(project_id: str, body: BulkAssignTasks, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        _require_project_admin(conn, user_id, project_id)
        cur = conn.cursor()
        task_ids = body.task_ids
        if not task_ids:
            raise HTTPException(status_code=400, detail="task_ids list required")
        placeholders = ",".join("?" if USE_SQLITE else "%s" for _ in task_ids)
        vals = [body.contributor_id] + task_ids
        if body.brief_id:
            vals.append(body.brief_id)
            cur.execute(
                f"UPDATE tasks SET assigned_contributor_id = ?, brief_id = ? WHERE id IN ({placeholders}) AND project_id = ?" if USE_SQLITE
                else f"UPDATE tasks SET assigned_contributor_id = %s, brief_id = %s WHERE id IN ({placeholders}) AND project_id = %s",
                vals + [project_id],
            )
        else:
            cur.execute(
                f"UPDATE tasks SET assigned_contributor_id = ? WHERE id IN ({placeholders}) AND project_id = ?" if USE_SQLITE
                else f"UPDATE tasks SET assigned_contributor_id = %s WHERE id IN ({placeholders}) AND project_id = %s",
                vals + [project_id],
            )
    return {"ok": True}


# ── Admin Dashboard ────────────────────────────────────────────────────────

@app.get("/api/admin/stats")
def admin_stats(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("SELECT COUNT(*) as total FROM contributors")
            total_contributors = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM projects")
            total_projects = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM tasks")
            total_tasks = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM tasks WHERE status IN ('submitted', 'approved')")
            completed_tasks = dict(cur.fetchone())["total"]
        else:
            cur.execute("SELECT COUNT(*) as total FROM contributors")
            total_contributors = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM projects")
            total_projects = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM tasks")
            total_tasks = dict(cur.fetchone())["total"]
            cur.execute("SELECT COUNT(*) as total FROM tasks WHERE status IN ('submitted', 'approved')")
            completed_tasks = dict(cur.fetchone())["total"]
    return {
        "total_contributors": total_contributors,
        "total_projects": total_projects,
        "total_tasks": total_tasks,
        "completed_tasks": completed_tasks,
        "completion_pct": round((completed_tasks / total_tasks * 100) if total_tasks > 0 else 0, 1),
    }

@app.get("/api/admin/completion")
def admin_completion(request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT p.id, p.name, p.client_name,
                    COUNT(t.id) as total_tasks,
                    COUNT(t.id) FILTER (WHERE t.status = 'pending') as pending,
                    COUNT(t.id) FILTER (WHERE t.status = 'in_progress') as in_progress,
                    COUNT(t.id) FILTER (WHERE t.status = 'submitted') as submitted,
                    COUNT(t.id) FILTER (WHERE t.status = 'approved') as approved
                FROM projects p
                LEFT JOIN tasks t ON t.project_id = p.id
                GROUP BY p.id ORDER BY p.created_at DESC
            """)
        else:
            cur.execute("""
                SELECT p.id, p.name, p.client_name,
                    COUNT(t.id) as total_tasks,
                    COUNT(t.id) FILTER (WHERE t.status = 'pending') as pending,
                    COUNT(t.id) FILTER (WHERE t.status = 'in_progress') as in_progress,
                    COUNT(t.id) FILTER (WHERE t.status = 'submitted') as submitted,
                    COUNT(t.id) FILTER (WHERE t.status = 'approved') as approved
                FROM projects p
                LEFT JOIN tasks t ON t.project_id = p.id
                GROUP BY p.id ORDER BY p.created_at DESC
            """)
        rows = [dict(r) for r in cur.fetchall()]
    return {"projects": rows}

@app.get("/api/admin/payouts")
def admin_payouts(request: Request,
                  project_id: Optional[str] = Query(None),
                  contributor_id: Optional[str] = Query(None)):
    user_id = _require_user(request)
    with _db() as conn:
        where_clauses = []
        params: list[Any] = []
        if project_id:
            where_clauses.append("t.project_id = ?" if USE_SQLITE else "t.project_id = %s")
            params.append(project_id)
        if contributor_id:
            where_clauses.append("t.assigned_contributor_id = ?" if USE_SQLITE else "t.assigned_contributor_id = %s")
            params.append(contributor_id)

        where = ""
        if where_clauses:
            where = "WHERE " + " AND ".join(where_clauses)

        cur = _real_dict_cursor(conn)
        query = f"""
            SELECT
                t.project_id, p.name as project_name, p.payout_model, p.payout_rate, p.payout_currency,
                t.assigned_contributor_id, c.full_name as contributor_name, c.email as contributor_email,
                COUNT(t.id) FILTER (WHERE t.status IN ('submitted', 'approved')) as completed_count,
                SUM(COALESCE(t.audio_duration_sec, 0)) as total_audio_sec,
                SUM(COALESCE(t.word_count, 0)) as total_words,
                c.payout_method
            FROM tasks t
            JOIN projects p ON p.id = t.project_id
            LEFT JOIN contributors c ON c.id = t.assigned_contributor_id
            {where}
            GROUP BY t.project_id, t.assigned_contributor_id
        """
        if USE_SQLITE:
            cur.execute(query, params)
        else:
            cur.execute(query, params)

        rows = [dict(r) for r in cur.fetchall()]
        payouts = []
        for r in rows:
            rate = float(r.get("payout_rate") or 0)
            model = r.get("payout_model") or "per_task"
            completed = r.get("completed_count") or 0

            if model == "per_task":
                amount = completed * rate
            elif model == "per_audio_minute":
                minutes = (r.get("total_audio_sec") or 0) / 60.0
                amount = minutes * rate
            elif model == "per_word":
                words = r.get("total_words") or 0
                amount = words * rate
            else:
                amount = 0.0

            payout_method = r.get("payout_method")
            if isinstance(payout_method, str):
                try:
                    payout_method = json.loads(payout_method)
                except Exception:
                    payout_method = {}

            payouts.append({
                "project_id": r["project_id"],
                "project_name": r["project_name"],
                "contributor_id": r["assigned_contributor_id"],
                "contributor_name": r["contributor_name"],
                "contributor_email": r["contributor_email"],
                "payout_model": model,
                "payout_rate": rate,
                "payout_currency": r["payout_currency"] or "USD",
                "completed_tasks": completed,
                "total_audio_sec": r["total_audio_sec"] or 0,
                "total_words": r["total_words"] or 0,
                "calculated_amount": round(amount, 2),
                "payout_method": payout_method,
            })
    return {"payouts": payouts}

@app.get("/api/admin/payouts/{contributor_id}")
def admin_contributor_payouts(contributor_id: str, request: Request):
    user_id = _require_user(request)
    return admin_payouts(request, contributor_id=contributor_id)


# ── Manifest ───────────────────────────────────────────────────────────────

@app.post("/api/admin/manifest")
def generate_manifest(body: ManifestCreate, request: Request):
    user_id = _require_user(request)
    eid = _new_id()
    now = _dt_now()
    package_format = str(body.package_format or "json").lower()
    include_audio_requested = bool(body.include_audio or package_format == "zip")
    with _db() as conn:
        project = _require_project_access(conn, user_id, body.project_id)
        cur = _real_dict_cursor(conn)
        if USE_SQLITE:
            cur.execute("""
                SELECT t.*, a.annotation, a.submitted_at, a.user_id as annotator_id
                FROM tasks t
                JOIN annotations a ON a.task_uuid = t.id
                WHERE t.project_id = ? AND t.status = 'approved'
                ORDER BY t.created_at
            """, (body.project_id,))
        else:
            cur.execute("""
                SELECT t.*, a.annotation::text as annotation, a.submitted_at, a.user_id as annotator_id
                FROM tasks t
                JOIN annotations a ON a.task_uuid = t.id
                WHERE t.project_id = %s AND t.status = 'approved'
                ORDER BY t.created_at
            """, (body.project_id,))

        task_rows = [dict(r) for r in cur.fetchall()]

        tasks_out = []
        for r in task_rows:
            seg_data = r.get("segment_data", "{}")
            if isinstance(seg_data, str):
                try:
                    seg_data = json.loads(seg_data)
                except Exception:
                    seg_data = {}
            ann_data = r.get("annotation")
            if isinstance(ann_data, str):
                try:
                    ann_data = json.loads(ann_data)
                except Exception:
                    ann_data = {}

            entry = {
                "task_id": r.get("id"),
                "segment_id": r.get("segment_id"),
                "segment_data": seg_data,
                "annotation": ann_data,
                "submitted_at": r.get("submitted_at"),
                "status": r.get("status"),
                "task_type": r.get("task_type"),
                "assigned_contributor_id": r.get("assigned_contributor_id"),
                "transcript_alignment": _build_transcript_alignment(seg_data, ann_data),
            }
            if body.include_contributors and r.get("assigned_contributor_id"):
                cur.execute(
                    "SELECT full_name, email FROM contributors WHERE id = ?" if USE_SQLITE
                    else "SELECT full_name, email FROM contributors WHERE id = %s",
                    (r["assigned_contributor_id"],),
                )
                c_row = cur.fetchone()
                if c_row:
                    entry["contributor"] = dict(c_row)
            if include_audio_requested:
                media_ref = None
                if isinstance(seg_data, dict):
                    media_ref = seg_data.get("audio_url") or seg_data.get("media_url")
                if not media_ref and isinstance(ann_data, dict):
                    media_ref = ann_data.get("audio_url")
                if media_ref:
                    entry["audio_url"] = media_ref
            tasks_out.append(entry)

        manifest = {
            "project_id": body.project_id,
            "project_name": project.get("name"),
            "client_name": project.get("client_name") or "",
            "generated_at": now,
            "total_tasks": len(tasks_out),
            "schema_version": "v1",
            "package_format": package_format,
            "tasks": tasks_out,
        }

        package_meta = None
        if package_format == "zip":
            package_dir = REPO_ROOT / "data" / "exports" / str(body.project_id)
            package_dir.mkdir(parents=True, exist_ok=True)
            zip_path = package_dir / f"{eid}.zip"
            metadata = {
                "project_id": body.project_id,
                "project_name": project.get("name"),
                "client_name": project.get("client_name") or "",
                "generated_at": now,
                "schema_version": "v1",
                "consent_required": bool(project.get("consent_required", True)),
                "total_tasks": len(tasks_out),
                "package_format": "zip",
                "manifest_version": "1.0",
            }
            with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("manifest.json", json.dumps(manifest, indent=2))
                archive.writestr("metadata.json", json.dumps(metadata, indent=2))
                archive.writestr("README.md", (
                    "# Audio Label Export\n\n"
                    f"Project: {project.get('name')}\n"
                    f"Generated at: {now}\n"
                    f"Total approved tasks: {len(tasks_out)}\n\n"
                    "This package contains approved task metadata, task transcripts, and any packaged audio files available for the project."
                ))
                for idx, task in enumerate(tasks_out, start=1):
                    task_id = task.get("task_id") or f"task-{idx}"
                    transcript = {
                        "task_id": task_id,
                        "segment_id": task.get("segment_id"),
                        "annotation": task.get("annotation"),
                        "audio_url": task.get("audio_url"),
                        "transcript_alignment": task.get("transcript_alignment"),
                    }
                    archive.writestr(f"transcripts/{task_id}.json", json.dumps(transcript, indent=2))
                    audio_url = task.get("audio_url")
                    if audio_url:
                        audio_path = _resolve_audio_file(audio_url)
                        if audio_path and audio_path.is_file():
                            archive.write(audio_path, arcname=f"audio/{idx}-{audio_path.name}")
            package_meta = {"package_name": zip_path.name, "download_url": f"/api/admin/manifest/{eid}/download"}

        cur = conn.cursor()
        if USE_SQLITE:
            cur.execute(
                "INSERT INTO exports (id, project_id, batch_size, filters, status, created_by, created_at, manifest_type) VALUES (?, ?, ?, ?, 'completed', ?, ?, 'client_manifest')",
                (eid, body.project_id, len(tasks_out), json.dumps({"manifest": True}), user_id, now),
            )
        else:
            cur.execute(
                "INSERT INTO exports (project_id, batch_size, filters, status, created_by, manifest_type) VALUES (%s, %s, %s::jsonb, 'completed', %s, 'client_manifest') RETURNING id",
                (body.project_id, len(tasks_out), json.dumps({"manifest": True}), user_id),
            )
            eid = dict(cur.fetchone())["id"]

    response = {"manifest": manifest, "export_id": eid}
    if package_meta:
        response["package_name"] = package_meta["package_name"]
        response["download_url"] = package_meta["download_url"]
    return response

@app.get("/api/admin/manifest/{export_id}")
def get_manifest(export_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM exports WHERE id = ?" if USE_SQLITE else "SELECT * FROM exports WHERE id = %s", (export_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Export not found")
        _require_project_access(conn, user_id, str(row["project_id"]))
    return {"export": dict(row)}


@app.get("/api/admin/manifest/{export_id}/download")
def download_manifest(export_id: str, request: Request):
    user_id = _require_user(request)
    with _db() as conn:
        cur = _real_dict_cursor(conn)
        cur.execute("SELECT * FROM exports WHERE id = ?" if USE_SQLITE else "SELECT * FROM exports WHERE id = %s", (export_id,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Export not found")
        _require_project_access(conn, user_id, str(row["project_id"]))

    package_dir = REPO_ROOT / "data" / "exports" / str(row["project_id"])
    zip_path = package_dir / f"{export_id}.zip"
    if not zip_path.is_file():
        raise HTTPException(status_code=404, detail="Manifest package not found")
    return FileResponse(str(zip_path), media_type="application/zip", filename=zip_path.name)


# ── Label Studio orchestration ─────────────────────────────────────────────

@app.get("/api/label-studio/health")
def label_studio_health():
    configured = bool(LABEL_STUDIO_URL and LABEL_STUDIO_API_KEY)
    return {
        "ok": configured,
        "configured": configured,
        "base_url": LABEL_STUDIO_URL,
        "project_id": LABEL_STUDIO_PROJECT_ID,
        "api_key_present": bool(LABEL_STUDIO_API_KEY),
    }


@app.post("/api/label-studio/import")
def import_label_studio_tasks(body: LabelStudioImportRequest):
    project_id = body.project_id or LABEL_STUDIO_PROJECT_ID
    if not LABEL_STUDIO_URL or not LABEL_STUDIO_API_KEY:
        return {
            "ok": False,
            "configured": False,
            "dry_run": True,
            "project_id": project_id,
            "tasks": [
                build_label_studio_task_payload(
                    audio_url=item.get("audio_url") or (item.get("data") or {}).get("audio_url") or (item.get("data") or {}).get("audio"),
                    task_id=item.get("id"),
                    dataset_id=item.get("dataset_id"),
                    language=item.get("language") or (item.get("meta") or {}).get("language", ""),
                    dialect=item.get("dialect") or (item.get("meta") or {}).get("dialect", ""),
                    metadata=item.get("meta") or {},
                    assignee=body.assignee or item.get("assignee"),
                    project_id=project_id,
                )
                for item in body.tasks
                if (item.get("audio_url") or (item.get("data") or {}).get("audio_url") or (item.get("data") or {}).get("audio"))
            ],
        }

    created = []
    headers = {"Authorization": f"Token {LABEL_STUDIO_API_KEY}", "Content-Type": "application/json"}
    for item in body.tasks:
        task_data = item.get("data") if isinstance(item.get("data"), dict) else {}
        audio_url = item.get("audio_url") or task_data.get("audio_url") or task_data.get("audio")
        if not audio_url:
            continue

        payload = build_label_studio_task_payload(
            audio_url=audio_url,
            task_id=item.get("id"),
            dataset_id=item.get("dataset_id") or (task_data.get("dataset_id") or (item.get("meta") or {}).get("dataset_id")),
            language=item.get("language") or task_data.get("language") or (item.get("meta") or {}).get("language", ""),
            dialect=item.get("dialect") or task_data.get("dialect") or (item.get("meta") or {}).get("dialect", ""),
            metadata=(item.get("meta") or {}) if isinstance(item.get("meta"), dict) else {},
            assignee=body.assignee or item.get("assignee"),
            project_id=project_id,
        )
        response = httpx.post(
            f"{LABEL_STUDIO_URL}/api/projects/{project_id}/tasks/",
            headers=headers,
            json=payload,
            timeout=30,
        )
        response.raise_for_status()
        created.append(response.json())

    return {"ok": True, "configured": True, "project_id": project_id, "tasks": created}


@app.post("/api/label-studio/export")
def export_label_studio_tasks(body: LabelStudioExportRequest):
    project_id = body.project_id or LABEL_STUDIO_PROJECT_ID
    if not LABEL_STUDIO_URL or not LABEL_STUDIO_API_KEY:
        return {"ok": False, "configured": False, "project_id": project_id, "rows": []}

    headers = {"Authorization": f"Token {LABEL_STUDIO_API_KEY}", "Content-Type": "application/json"}
    response = httpx.get(
        f"{LABEL_STUDIO_URL}/api/projects/{project_id}/tasks/",
        headers=headers,
        timeout=30,
    )
    response.raise_for_status()
    payload = response.json()
    tasks = payload.get("tasks") if isinstance(payload, dict) and isinstance(payload.get("tasks"), list) else payload if isinstance(payload, list) else []
    approved_rows = filter_approved_label_studio_tasks(tasks)
    return {
        "ok": True,
        "configured": True,
        "project_id": project_id,
        "status": body.status,
        "rows": approved_rows,
        "count": len(approved_rows),
    }


async def _hf_asr_inference(audio_url: str, language: Optional[str] = None) -> dict:
    """Call Hugging Face ASR inference API, handling pending 503 responses."""
    headers = {}
    if HF_API_TOKEN:
        headers["Authorization"] = f"Bearer {HF_API_TOKEN}"
    # HF inference supports various audio URLs; try direct URL, fallback to file serving
    payload = {"inputs": audio_url}
    if language:
        payload["options"] = {"language": language}
    max_retries = 10
    for attempt in range(max_retries):
        r = httpx.post(HF_ASR_URL, json=payload, headers=headers, timeout=30)
        if r.status_code == 200:
            return r.json()
        if r.status_code == 503:
            # HF pending queue; wait and retry
            wait_time = min(2 ** attempt, 30)
            await asyncio.sleep(wait_time)
            continue
        r.raise_for_status()
    raise RuntimeError(f"HF ASR failed after {max_retries} retries")


@app.post("/api/asr/transcribe")
async def asr_transcribe(request: Request):
    """Transcribe audio via Hugging Face Whisper models.
    
    Accepts {audio_url, language?, task?}
    Returns segments with transcript, confidence, start/end timestamps.
    """
    body = await request.json()
    audio_url = body.get("audio_url") or ""
    language = body.get("language")
    task = body.get("task", "transcribe")
    
    if not audio_url:
        raise HTTPException(status_code=400, detail="audio_url is required")
    
    # If it's a local path, serve via /audio endpoint first
    if not audio_url.startswith("http"):
        audio_url = f"/audio/{audio_url}"
    
    result = await _hf_asr_inference(audio_url, language)
    # Normalize HF response into our segment format
    # HF typically returns {text, ...} for Whisper models
    text = result.get("text", "") if isinstance(result, dict) else ""
    
    # If HF returned word-level timestamps, build segments
    segments = []
    if isinstance(result, dict) and "chunks" in result:
        for chunk in result["chunks"]:
            segments.append({
                "transcript": chunk.get("text", ""),
                "start": chunk.get("start", 0),
                "end": chunk.get("end", 0),
                "confidence": chunk.get("confidence"),
            })
    elif text:
        # Single-segment fallback
        segments.append({
            "transcript": text,
            "start": 0,
            "end": 0,
            "confidence": 1.0,
        })
    
return {"segments": segments, "full_transcript": text}


# ── Audio segmentation utilities ────────────────────────────────────────────

def _split_audio_file(path: Path, target_duration: float, max_duration: float) -> list[dict]:
    """Split a WAV audio file into segments. Falls back to single-segment on error."""
    try:
        with wave.open(str(path), "rb") as wf:
            framerate = wf.getframerate()
            nframes = wf.getnframes()
            target_frames = int(target_duration * framerate)
            max_frames = int(max_duration * framerate)
            segments = []
            for i, start_frame in enumerate(range(0, nframes, target_frames)):
                end_frame = min(start_frame + max_frames, nframes)
                if end_frame <= start_frame:
                    break
                chunk_path = path.parent / f"{path.stem}_seg{i:03d}{path.suffix}"
                with wave.open(str(chunk_path), "wb") as out:
                    out.setnchannels(wf.getnchannels())
                    out.setsampwidth(wf.getsampwidth())
                    out.setframerate(framerate)
                    out.writeframes(wf.readframes(end_frame - start_frame))
                segments.append(
                    {
                        "segment_id": f"{path.stem}_seg{i:03d}",
                        "audio_url": f"/audio/{chunk_path.name}",
                        "start": start_frame / framerate,
                        "end": end_frame / framerate,
                        "duration": (end_frame - start_frame) / framerate,
                    }
                )
            return segments
    except Exception:
        # Non-WAV format or any error: return single segment
        return [
            {
                "segment_id": path.stem,
                "audio_url": f"/audio/{path.name}",
                "start": 0,
                "end": 0,
                "duration": 0,
            }
        ]


# ── ASR Import + Segmentation ─────────────────────────────────────────────


@app.post("/api/asr/import-audio")
async def asr_import_audio(
    request: Request,
    files: list[UploadFile] = File(...),
    project_id: Optional[str] = Form(None),
    language: Optional[str] = Form(None),
    target_duration: float = Form(20.0),
    max_duration: float = Form(30.0),
):
    """Upload audio files, optionally run through MCP (clean + enrich metadata), save, segment, and create tasks."""
    saved = []
    created_tasks = []
    for f in files:
        data = await f.read()
        safe = Path(f.filename).name
        dest = (_audio_dir() / safe).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        saved.append(f"/audio/{safe}")

        segment_source: Path = dest
        segment_metadata: dict = {}
        cleaned_audio_url: Optional[str] = None

        if _mcp_available():
            audio_public_url = str(request.base_url).rstrip("/") + f"/audio/{safe}"
            segment_metadata, cleaned_audio_url = _call_mcp_metadata(audio_public_url, safe, project_id, language)
            if cleaned_audio_url:
                segment_source = _stage_cleaned_audio(cleaned_audio_url, safe)

        if project_id:
            segs = _split_audio_file(segment_source, target_duration, max_duration)
            for seg in segs:
                task_segment_data: dict = {
                    "audio_url": seg["audio_url"],
                    "start": seg["start"],
                    "end": seg["end"],
                    "duration": seg["duration"],
                    "language": language,
                    "transcript": "",
                    "metadata": segment_metadata,
                }
                if segment_metadata and segment_metadata.get("language"):
                    task_segment_data["language"] = segment_metadata.get("language")
                created_tasks.append(
                    {
                        "project_id": project_id,
                        "segment_id": seg["segment_id"],
                        "task_type": "transcription",
                        "segment_data": task_segment_data,
                    }
                )
    if project_id and created_tasks:
        with _db() as conn:
            cur = conn.cursor()
            for t in created_tasks:
                seg_data_json = json.dumps(t["segment_data"])
                task_id = _new_id()
                if USE_SQLITE:
                    cur.execute(
                        "INSERT OR IGNORE INTO tasks (id, project_id, segment_id, task_type, status, segment_data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (task_id, t["project_id"], t["segment_id"], t["task_type"], "pending", seg_data_json, _dt_now(), _dt_now()),
                    )
                else:
                    cur.execute(
                        "INSERT INTO tasks (id, project_id, segment_id, task_type, status, segment_data, created_at, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (project_id, segment_id, task_type) DO NOTHING",
                        (task_id, t["project_id"], t["segment_id"], t["task_type"], "pending", seg_data_json, _dt_now(), _dt_now()),
                    )
    return {"files": saved, "task_count": len(created_tasks)}


# ── Health ──────────────────────────────────────────────────────────────────

@app.get("/api/health")
def health():
    return {"ok": True, "version": "0.5.0", "db": "sqlite" if USE_SQLITE else "postgres"}


@app.get("/api/asr/health")
def asr_health():
    return {
        "ok": bool(HF_API_TOKEN),
        "configured": bool(HF_API_TOKEN),
        "model": HF_ASR_MODEL,
        "token_present": bool(HF_API_TOKEN),
    }