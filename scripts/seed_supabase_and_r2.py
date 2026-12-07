#!/usr/bin/env python3
"""
seed_supabase_and_r2.py — Offline zero-cloud-compute ingest for Audio Label (Supabase Storage, 40h cap).

Reads cleaned segments from Dataset (algolia_records.json or training_manifest_unified.csv),
selects up to 40 hours per project batch, deterministically flags 10% for blind double-annotation
(IAA overlap, required_annotations=2), optionally transcodes lightweight 48 kbps mono MP3 playback
copies (~840 MB for 40h, fits inside Supabase's 1 GB free tier!), uploads to Supabase Storage,
seeds Supabase `tasks`, and updates the Algolia index.

Usage:
    # 1. Dry run (check clip count, hours, and estimated MB before uploading):
    python scripts/seed_supabase_and_r2.py \
        --source ../Dataset/algolia_records.json \
        --target-hours 40 \
        --iaa-pct 10 \
        --dry-run

    # 2. Live transcode (48k mono MP3) + upload to Supabase Storage + seed DB + Algolia:
    python scripts/seed_supabase_and_r2.py \
        --source ../Dataset/algolia_records.json \
        --audio-root ../Dataset/raw_archives \
        --project-slug pilot-v1 \
        --target-hours 40 \
        --iaa-pct 10 \
        --transcode-mp3 \
        --upload-supabase \
        --seed-algolia
"""

from __future__ import annotations

import argparse
import csv
import json
import mimetypes
import os
import random
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

MAX_PROJECT_HOURS = 40.0


def load_dotenv_file(env_path: Path) -> None:
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def supabase_admin_headers(service_key: str, extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"apikey": service_key}
    # Legacy JWT service_role keys need Authorization: Bearer; modern sb_secret_* keys work with apikey
    # (Storage API also accepts Authorization: Bearer for both).
    if not service_key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {service_key}"
    if extra:
        headers.update(extra)
    return headers


def http_json(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    payload: Any | None = None,
) -> Any:
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} {url}: {err_body}") from e


def load_source_records(source_path: Path) -> list[dict[str, Any]]:
    if source_path.suffix.lower() == ".json":
        data = json.loads(source_path.read_text(encoding="utf-8"))
        out: list[dict[str, Any]] = []
        for idx, rec in enumerate(data):
            meta = rec.get("metadata") or {}
            audio_rel = str(meta.get("audio_path") or "").lstrip("/")
            duration = float(meta.get("duration") or 10.0)
            snr = meta.get("snr")
            accent = str(meta.get("accent") or meta.get("language") or "unknown").lower()
            out.append(
                {
                    "object_id": str(rec.get("objectID") or f"seg-{idx}"),
                    "filename": Path(audio_rel).name or f"{rec.get('objectID', idx)}.flac",
                    "audio_rel": audio_rel,
                    "duration": round(duration, 2),
                    "raw_asr_text": str(rec.get("transcript") or ""),
                    "language": str(meta.get("language") or "naija"),
                    "accent": accent,
                    "domain": str(meta.get("domain") or ""),
                    "speaker_id": str(meta.get("speaker_id") or ""),
                    "snr": float(snr) if snr is not None else 25.0,
                    "tags": list(rec.get("_tags") or []),
                    "metadata": meta,
                }
            )
        return out

    out = []
    with source_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for idx, row in enumerate(reader):
            audio_rel = str(row.get("audio_path") or row.get("path") or "").strip()
            stem = Path(audio_rel).stem if audio_rel else f"row-{idx}"
            duration = float(row.get("duration_s") or row.get("duration") or 10.0)
            snr_raw = row.get("snr_estimate") or row.get("snr") or "25"
            try:
                snr = float(snr_raw)
            except ValueError:
                snr = 25.0
            accent = str(row.get("accent_background") or row.get("accent") or "unknown").lower()
            out.append(
                {
                    "object_id": str(row.get("segment_id") or row.get("id") or stem),
                    "filename": Path(audio_rel).name or f"{stem}.flac",
                    "audio_rel": audio_rel.lstrip("/"),
                    "duration": round(duration, 2),
                    "raw_asr_text": str(row.get("asr_hypothesis") or row.get("transcript") or row.get("text") or ""),
                    "language": str(row.get("language") or "naija"),
                    "accent": accent,
                    "domain": str(row.get("domain") or row.get("bucket") or ""),
                    "speaker_id": str(row.get("speaker_id") or ""),
                    "snr": snr,
                    "tags": [f"accent:{accent}", f"snr:{snr:.1f}dB"],
                    "metadata": {
                        "speaker_id": row.get("speaker_id") or "",
                        "language": row.get("language") or "naija",
                        "accent": accent,
                        "domain": row.get("domain") or "",
                        "duration": round(duration, 2),
                        "snr": snr,
                        "audio_path": audio_rel,
                    },
                }
            )
    return out


def compute_priority(rec: dict[str, Any]) -> float:
    accent_weights = {
        "hausa": 0.9,
        "igbo": 0.85,
        "yoruba": 0.75,
        "edo": 0.65,
        "pidgin": 0.6,
        "naija": 0.6,
        "lagos_mix": 0.55,
    }
    score = accent_weights.get(rec["accent"], 0.5) * 3.0
    snr = float(rec.get("snr") or 25.0)
    score += max(0.0, 1.0 - snr / 40.0) * 1.5
    score += min(1.0, float(rec.get("duration") or 10.0) / 30.0) * 0.5
    return round(score, 4)


def select_batch_with_iaa(
    records: list[dict[str, Any]],
    target_hours: float,
    iaa_pct: float,
    seed: int,
) -> list[dict[str, Any]]:
    for r in records:
        r["priority_score"] = compute_priority(r)

    rng = random.Random(seed)
    ranked = sorted(records, key=lambda r: (r["priority_score"], rng.random()), reverse=True)

    target_seconds = target_hours * 3600.0
    selected: list[dict[str, Any]] = []
    acc_seconds = 0.0
    for r in ranked:
        if acc_seconds >= target_seconds:
            break
        selected.append(r)
        acc_seconds += float(r["duration"])

    iaa_count = max(1, round(len(selected) * (iaa_pct / 100.0))) if iaa_pct > 0 and selected else 0
    iaa_indices = set(rng.sample(range(len(selected)), min(iaa_count, len(selected))))

    for idx, r in enumerate(selected):
        r["sequence_index"] = idx
        r["required_annotations"] = 2 if idx in iaa_indices else 1

    return selected


def transcode_to_mp3(src_path: Path, dst_path: Path, bitrate: str = "48k") -> Path:
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(src_path),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        bitrate,
        str(dst_path),
    ]
    subprocess.run(cmd, check=True)
    return dst_path


def upload_to_supabase_storage(
    selected: list[dict[str, Any]],
    audio_root: Path,
    storage_prefix: str,
    bucket_name: str,
    transcode_mp3: bool,
    bitrate: str,
) -> tuple[int, int]:
    sb_url = os.environ.get("VITE_SUPABASE_URL", "").rstrip("/")
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not (sb_url and service_key):
        sys.exit("Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env")

    if transcode_mp3 and shutil.which("ffmpeg") is None:
        sys.exit("ERROR: ffmpeg not found on PATH (required for --transcode-mp3).")

    uploaded = 0
    total_bytes = 0
    with tempfile.TemporaryDirectory(prefix="audio_label_upload_") as tmp_dir:
        tmp_root = Path(tmp_dir)
        for r in selected:
            local_path = audio_root / r["audio_rel"]
            if not local_path.is_file():
                local_path = audio_root / r["filename"]
            if not local_path.is_file():
                print(f"[WARN] Missing local audio file: {local_path}")
                continue

            if transcode_mp3:
                out_name = Path(r["filename"]).stem + ".mp3"
                upload_path = transcode_to_mp3(local_path, tmp_root / out_name, bitrate=bitrate)
                content_type = "audio/mpeg"
            else:
                out_name = r["filename"]
                upload_path = local_path
                content_type = mimetypes.guess_type(out_name)[0] or "audio/flac"

            storage_key = f"{storage_prefix.strip('/')}/{out_name}"
            r["audio_key"] = storage_key
            r["filename"] = out_name

            data = upload_path.read_bytes()
            encoded_key = "/".join(urllib.parse.quote(seg, safe="") for seg in storage_key.split("/"))
            url = f"{sb_url}/storage/v1/object/{bucket_name}/{encoded_key}"
            req = urllib.request.Request(
                url,
                data=data,
                method="POST",
                headers={
                    "apikey": service_key,
                    "Authorization": f"Bearer {service_key}",
                    "Content-Type": content_type,
                    "x-upsert": "true",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=60) as resp:
                    resp.read()
            except urllib.error.HTTPError as e:
                err = e.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"Storage upload failed for {storage_key} ({e.code}): {err}") from e

            uploaded += 1
            total_bytes += len(data)
            if uploaded % 100 == 0:
                print(
                    f"  Uploaded {uploaded}/{len(selected)} files "
                    f"({total_bytes / (1024 * 1024):.1f} MB)..."
                )

    return uploaded, total_bytes


def seed_supabase(
    selected: list[dict[str, Any]],
    project_slug: str,
    storage_prefix: str,
    transcode_mp3: bool,
) -> None:
    sb_url = os.environ.get("VITE_SUPABASE_URL", "").rstrip("/")
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not (sb_url and service_key):
        sys.exit("Set VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env")

    headers = supabase_admin_headers(
        service_key, {"Prefer": "resolution=merge-duplicates,return=minimal"}
    )

    projects = http_json(
        f"{sb_url}/rest/v1/projects?slug=eq.{project_slug}&select=id,name",
        headers=supabase_admin_headers(service_key),
    )
    if not projects:
        sys.exit(f"Project slug '{project_slug}' not found. Run supabase/migrations/001_init.sql first.")
    project_id = projects[0]["id"]
    print(f"Seeding into Supabase project: {projects[0]['name']} ({project_id})")

    batch_size = 200
    for i in range(0, len(selected), batch_size):
        chunk = selected[i : i + batch_size]
        rows = []
        for r in chunk:
            default_name = (
                Path(r["filename"]).stem + ".mp3" if transcode_mp3 else r["filename"]
            )
            audio_key = r.get("audio_key") or f"{storage_prefix.strip('/')}/{default_name}"
            rows.append(
                {
                    "project_id": project_id,
                    "object_id": r["object_id"],
                    "sequence_index": r["sequence_index"],
                    "filename": Path(audio_key).name,
                    "source_file": r["filename"],
                    "audio_key": audio_key,
                    "audio_url": "",
                    "start_time": 0,
                    "end_time": r["duration"],
                    "duration": r["duration"],
                    "status": "pending",
                    "cleaner_method": "builtin",
                    "enrichment_metadata": r["metadata"],
                    "metadata_tags": r["tags"],
                    "raw_asr_text": r["raw_asr_text"],
                    "asr_source": "offline_dataset",
                    "priority_score": r["priority_score"],
                    "required_annotations": r["required_annotations"],
                }
            )
        http_json(
            f"{sb_url}/rest/v1/tasks?on_conflict=object_id",
            method="POST",
            headers=headers,
            payload=rows,
        )
        print(f"  Upserted tasks {i + 1}..{i + len(chunk)} / {len(selected)}")


def seed_algolia(selected: list[dict[str, Any]], storage_prefix: str) -> None:
    app_id = (os.environ.get("ALGOLIA_APP_ID") or os.environ.get("VITE_ALGOLIA_APP_ID") or "").strip()
    admin_key = os.environ.get("ALGOLIA_API_KEY", "").strip()
    index_name = (
        os.environ.get("ALGOLIA_INDEX_NAME") or os.environ.get("VITE_ALGOLIA_INDEX_NAME") or ""
    ).strip()
    if not (app_id and admin_key and index_name):
        print("[INFO] Skipping Algolia seed (set ALGOLIA_APP_ID, ALGOLIA_API_KEY, ALGOLIA_INDEX_NAME).")
        return

    endpoint = f"https://{app_id}.algolia.net/1/indexes/{index_name}/batch"
    headers = {
        "X-Algolia-Application-Id": app_id,
        "X-Algolia-API-Key": admin_key,
    }

    batch_size = 500
    for i in range(0, len(selected), batch_size):
        chunk = selected[i : i + batch_size]
        requests = []
        for r in chunk:
            requests.append(
                {
                    "action": "partialUpdateObject",
                    "body": {
                        "objectID": r["object_id"],
                        "transcript": r["raw_asr_text"][:2000],
                        "status": "pending",
                        "qa_status": "unreviewed",
                        "priority_score": r["priority_score"],
                        "is_iaa": r["required_annotations"] >= 2,
                        "storage_key": r.get("audio_key") or f"{storage_prefix.strip('/')}/{r['filename']}",
                        "metadata": r["metadata"],
                        "_tags": r["tags"],
                    },
                }
            )
        http_json(endpoint, method="POST", headers=headers, payload={"requests": requests})
        print(f"  Indexed Algolia records {i + 1}..{i + len(chunk)} / {len(selected)}")


def main() -> None:
    load_dotenv_file(Path(__file__).resolve().parent.parent / ".env")

    p = argparse.ArgumentParser(
        description="Seed Supabase tasks, Supabase Storage audio (40h cap), and Algolia metadata."
    )
    p.add_argument("--source", required=True, help="Path to algolia_records.json or training manifest CSV")
    p.add_argument("--audio-root", default="../Dataset/raw_archives", help="Root dir containing cleaned audio")
    p.add_argument("--project-slug", default="pilot-v1", help="Target Supabase project slug")
    p.add_argument("--target-hours", type=float, default=20.0, help="Hours of audio to select (max 40h per project)")
    p.add_argument("--iaa-pct", type=float, default=10.0, help="Percent of clips assigned 2 reviewers for IAA")
    p.add_argument("--prefix", default="pilot-v1", help="Storage object key prefix (folder inside bucket)")
    p.add_argument("--bucket", default="audio-label-media", help="Supabase Storage bucket name")
    p.add_argument("--upload-supabase", action="store_true", help="Upload audio clips to Supabase Storage")
    p.add_argument(
        "--transcode-mp3",
        action="store_true",
        help="Transcode lightweight 16kHz mono MP3 playback copies via ffmpeg (fits 40h inside 1 GB free tier)",
    )
    p.add_argument("--bitrate", default="48k", help="MP3 bitrate when --transcode-mp3 is set (default: 48k)")
    p.add_argument("--seed-algolia", action="store_true", help="Also upsert initial task metadata into Algolia")
    p.add_argument("--seed", type=int, default=42, help="Random seed for deterministic IAA selection")
    p.add_argument("--dry-run", action="store_true", help="Preview batch stats without writing to cloud")
    args = p.parse_args()

    if args.target_hours > MAX_PROJECT_HOURS:
        print(
            f"[CAP] Clamping --target-hours from {args.target_hours}h to {MAX_PROJECT_HOURS}h "
            f"to stay safely inside Supabase Storage's 1 GB free tier."
        )
        args.target_hours = MAX_PROJECT_HOURS

    records = load_source_records(Path(args.source))
    selected = select_batch_with_iaa(records, args.target_hours, args.iaa_pct, args.seed)
    total_hours = sum(r["duration"] for r in selected) / 3600.0
    iaa_clips = sum(1 for r in selected if r["required_annotations"] >= 2)
    est_mp3_mb = total_hours * 3600 * (48_000 / 8) / (1024 * 1024)

    print(
        f"Selected {len(selected)} clips ({total_hours:.2f} hours) from {len(records)} total records.\n"
        f"  IAA 2-reviewer overlap clips: {iaa_clips} ({(iaa_clips / max(1, len(selected)) * 100):.1f}%)\n"
        f"  Total annotation slots:       {len(selected) + iaa_clips}\n"
        f"  Estimated 48kbps MP3 size:    ~{est_mp3_mb:.0f} MB (Supabase Free limit: 1,024 MB)"
    )

    if args.dry_run:
        print("[DRY RUN] No cloud writes performed.")
        return

    if args.upload_supabase:
        count, total_bytes = upload_to_supabase_storage(
            selected,
            Path(args.audio_root),
            args.prefix,
            args.bucket,
            transcode_mp3=args.transcode_mp3,
            bitrate=args.bitrate,
        )
        print(
            f"Uploaded {count} audio files ({total_bytes / (1024 * 1024):.1f} MB) "
            f"to Supabase Storage bucket '{args.bucket}'."
        )

    seed_supabase(selected, args.project_slug, args.prefix, transcode_mp3=args.transcode_mp3)

    if args.seed_algolia:
        seed_algolia(selected, args.prefix)

    print("Done.")


if __name__ == "__main__":
    main()
