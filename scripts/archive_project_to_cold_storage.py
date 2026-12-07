#!/usr/bin/env python3
"""
archive_project_to_cold_storage.py — Download completed project data & voice uploads locally,
then optionally purge Supabase Storage playback copies to free space for the next 40h project.

Exports to <out-dir>/<project-slug>_<date>/:
  - verified_dataset.csv   (approved/submitted human transcripts + metadata)
  - annotations.jsonl      (full raw Label Studio JSON annotations)
  - voice_uploads.csv      (voice artist metadata + consent records)
  - voice_uploads/<files>  (actual recorded/uploaded voice artist audio files)

Usage:
    # Step 1: Archive everything locally to cold storage (safe, read-only on cloud):
    python scripts/archive_project_to_cold_storage.py --project-slug pilot-v1 --out-dir D:/ColdStorage/audio-label

    # Step 2: After confirming local archive is intact, free up Supabase Storage for the next 40h project:
    python scripts/archive_project_to_cold_storage.py --project-slug pilot-v1 --out-dir D:/ColdStorage/audio-label --purge-storage
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


def load_dotenv_file(env_path: Path) -> None:
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def supabase_db_headers(service_key: str) -> dict[str, str]:
    hdr = {"apikey": service_key}
    if not service_key.startswith("sb_secret_"):
        hdr["Authorization"] = f"Bearer {service_key}"
    return hdr


def supabase_storage_headers(service_key: str) -> dict[str, str]:
    return {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
    }


def http_json(url: str, headers: dict[str, str], method: str = "GET", payload: Any | None = None) -> Any:
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Content-Type": "application/json", **headers}
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else None


def download_storage_object(sb_url: str, service_key: str, bucket: str, key: str, dest: Path) -> int:
    encoded_key = "/".join(urllib.parse.quote(seg, safe="") for seg in key.lstrip("/").split("/"))
    url = f"{sb_url}/storage/v1/object/{bucket}/{encoded_key}"
    req = urllib.request.Request(url, headers=supabase_storage_headers(service_key))
    dest.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = resp.read()
    dest.write_bytes(data)
    return len(data)


def delete_storage_objects(sb_url: str, service_key: str, bucket: str, keys: list[str]) -> int:
    deleted = 0
    batch_size = 100
    url = f"{sb_url}/storage/v1/object/{bucket}"
    hdr = {**supabase_storage_headers(service_key), "Content-Type": "application/json"}
    for i in range(0, len(keys), batch_size):
        chunk = [k.lstrip("/") for k in keys[i : i + batch_size] if k]
        if not chunk:
            continue
        http_json(url, headers=hdr, method="DELETE", payload={"prefixes": chunk})
        deleted += len(chunk)
    return deleted


def main() -> None:
    load_dotenv_file(Path(__file__).resolve().parent.parent / ".env")

    p = argparse.ArgumentParser(description="Archive a completed Audio Label project locally to cold storage.")
    p.add_argument("--project-slug", default="pilot-v1", help="Project slug to archive")
    p.add_argument("--out-dir", default="./cold_storage", help="Local directory for archived exports & audio")
    p.add_argument("--bucket", default="audio-label-media", help="Supabase Storage bucket name")
    p.add_argument(
        "--purge-storage",
        action="store_true",
        help="Delete archived project playback files & downloaded voice uploads from Supabase Storage after saving locally",
    )
    args = p.parse_args()

    sb_url = os.environ.get("VITE_SUPABASE_URL", "").rstrip("/")
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not (sb_url and service_key):
        sys.exit("Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env")

    db_hdr = supabase_db_headers(service_key)

    projects = http_json(f"{sb_url}/rest/v1/projects?slug=eq.{args.project_slug}&select=id,name", db_hdr)
    if not projects:
        sys.exit(f"Project '{args.project_slug}' not found.")
    project_id = projects[0]["id"]

    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    archive_dir = Path(args.out_dir).resolve() / f"{args.project_slug}_{stamp}"
    archive_dir.mkdir(parents=True, exist_ok=True)
    print(f"Archiving '{projects[0]['name']}' into {archive_dir}")

    # 1. Fetch all tasks & annotations for project
    tasks = http_json(
        f"{sb_url}/rest/v1/tasks?project_id=eq.{project_id}&select=*&limit=20000",
        db_hdr,
    ) or []
    task_by_id = {t["id"]: t for t in tasks}

    annotations = http_json(
        f"{sb_url}/rest/v1/annotations?select=*,tasks!inner(project_id,task_number,object_id,filename,audio_key,duration,raw_asr_text)&tasks.project_id=eq.{project_id}&limit=50000",
        db_hdr,
    ) or []

    # Save annotations.jsonl
    jsonl_path = archive_dir / "annotations.jsonl"
    with jsonl_path.open("w", encoding="utf-8") as f:
        for ann in annotations:
            f.write(json.dumps(ann, ensure_ascii=False) + "\n")

    # Save verified_dataset.csv
    csv_path = archive_dir / "verified_dataset.csv"
    fieldnames = [
        "annotation_id",
        "task_id",
        "task_number",
        "object_id",
        "filename",
        "audio_key",
        "duration",
        "raw_asr_text",
        "verified_transcription",
        "metadata_tags",
        "edit_distance",
        "time_spent_ms",
        "qa_status",
        "reviewer_id",
        "submitted_at",
    ]
    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for ann in annotations:
            t = ann.get("tasks") or task_by_id.get(ann.get("task_id"), {})
            writer.writerow(
                {
                    "annotation_id": ann.get("id"),
                    "task_id": ann.get("task_id"),
                    "task_number": t.get("task_number"),
                    "object_id": t.get("object_id"),
                    "filename": t.get("filename"),
                    "audio_key": t.get("audio_key"),
                    "duration": t.get("duration"),
                    "raw_asr_text": t.get("raw_asr_text"),
                    "verified_transcription": ann.get("verified_transcription"),
                    "metadata_tags": json.dumps(ann.get("metadata_tags") or []),
                    "edit_distance": ann.get("edit_distance"),
                    "time_spent_ms": ann.get("time_spent_ms"),
                    "qa_status": ann.get("qa_status"),
                    "reviewer_id": ann.get("reviewer_id"),
                    "submitted_at": ann.get("submitted_at"),
                }
            )
    print(f"  Saved {len(annotations)} annotations -> {csv_path.name} & {jsonl_path.name}")

    # 2. Download all voice_uploads audio files + metadata CSV
    voice_uploads = http_json(f"{sb_url}/rest/v1/voice_uploads?select=*&limit=10000", db_hdr) or []
    voice_csv = archive_dir / "voice_uploads.csv"
    downloaded_voice_keys: list[str] = []
    if voice_uploads:
        with voice_csv.open("w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(voice_uploads[0].keys()))
            writer.writeheader()
            writer.writerows(voice_uploads)

        voice_dir = archive_dir / "voice_uploads"
        total_bytes = 0
        for u in voice_uploads:
            key = u.get("r2_key") or ""
            if not key:
                continue
            dest = voice_dir / key.lstrip("/")
            try:
                size = download_storage_object(sb_url, service_key, args.bucket, key, dest)
                if size > 0:
                    downloaded_voice_keys.append(key)
                    total_bytes += size
            except Exception as e:
                print(f"  [WARN] Could not download voice upload {key}: {e}")
        print(
            f"  Downloaded {len(downloaded_voice_keys)}/{len(voice_uploads)} voice uploads "
            f"({total_bytes / (1024 * 1024):.1f} MB) -> {voice_dir}"
        )

    # 3. Optional purge of Storage playback copies + safely downloaded voice uploads
    if args.purge_storage:
        playback_keys = [t.get("audio_key", "") for t in tasks if t.get("audio_key")]
        all_to_purge = list(dict.fromkeys(playback_keys + downloaded_voice_keys))
        deleted = delete_storage_objects(sb_url, service_key, args.bucket, all_to_purge)
        print(f"  Purged {deleted} objects from Supabase Storage bucket '{args.bucket}'.")
    else:
        print("  Storage left intact (re-run with --purge-storage once you verify the local archive).")

    print("Cold-storage archive complete.")


if __name__ == "__main__":
    main()
