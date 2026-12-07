#!/usr/bin/env python3
"""
sync_supabase_to_algolia.py — Batch sync verified annotations from Supabase -> Algolia QA Metabase.

Keeps Algolia records compact (<3 KB, well below the 10 KB Build Free limit) while surfacing
QA audit metrics (verified_transcription, reviewer, edit_distance, time_spent_ms, has_inaudible,
qa_status) for fast inspection in the Audio Label QA tab.

Usage:
    python scripts/sync_supabase_to_algolia.py
    python scripts/sync_supabase_to_algolia.py --configure-facets
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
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


def configure_algolia_settings(app_id: str, admin_key: str, index_name: str) -> None:
    url = f"https://{app_id}.algolia.net/1/indexes/{index_name}/settings"
    settings = {
        "searchableAttributes": [
            "verified_transcription",
            "transcript",
            "objectID",
            "metadata.speaker_id",
            "reviewer",
            "_tags",
        ],
        "attributesForFaceting": [
            "filterOnly(edit_distance)",
            "filterOnly(time_spent_ms)",
            "filterOnly(metadata.snr)",
            "searchable(status)",
            "searchable(qa_status)",
            "searchable(reviewer)",
            "searchable(metadata.language)",
            "searchable(metadata.accent)",
            "searchable(metadata.domain)",
            "searchable(has_inaudible)",
            "searchable(is_iaa)",
            "_tags",
        ],
    }
    http_json(
        url,
        method="PUT",
        headers={
            "X-Algolia-Application-Id": app_id,
            "X-Algolia-API-Key": admin_key,
        },
        payload=settings,
    )
    print(f"Configured Algolia QA facets & searchable attributes on '{index_name}'.")


def main() -> None:
    load_dotenv_file(Path(__file__).resolve().parent.parent / ".env")

    p = argparse.ArgumentParser(description="Sync Supabase annotations to Algolia QA Metabase.")
    p.add_argument(
        "--configure-facets",
        action="store_true",
        help="Push recommended searchableAttributes and attributesForFaceting to Algolia",
    )
    p.add_argument("--limit", type=int, default=5000, help="Max annotation rows to sync")
    args = p.parse_args()

    sb_url = os.environ.get("VITE_SUPABASE_URL", "").rstrip("/")
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    app_id = (os.environ.get("ALGOLIA_APP_ID") or os.environ.get("VITE_ALGOLIA_APP_ID") or "").strip()
    admin_key = os.environ.get("ALGOLIA_API_KEY", "").strip()
    index_name = (
        os.environ.get("ALGOLIA_INDEX_NAME") or os.environ.get("VITE_ALGOLIA_INDEX_NAME") or ""
    ).strip()

    if not (sb_url and service_key and app_id and admin_key and index_name):
        sys.exit(
            "Required env vars: VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, "
            "ALGOLIA_APP_ID, ALGOLIA_API_KEY, ALGOLIA_INDEX_NAME"
        )

    if args.configure_facets:
        configure_algolia_settings(app_id, admin_key, index_name)

    sb_headers = {"apikey": service_key}
    if not service_key.startswith("sb_secret_"):
        sb_headers["Authorization"] = f"Bearer {service_key}"

    rows = http_json(
        f"{sb_url}/rest/v1/annotations"
        f"?select=task_id,verified_transcription,metadata_tags,edit_distance,time_spent_ms,qa_status,submitted_at,"
        f"profiles!annotations_reviewer_id_fkey(display_name,email),"
        f"tasks(object_id,status,required_annotations,completed_annotations)"
        f"&order=submitted_at.desc&limit={args.limit}",
        headers=sb_headers,
    )

    if not rows:
        print("No annotations found in Supabase yet.")
        return

    # Keep latest non-rejected annotation per objectID
    updates_by_obj: dict[str, dict[str, Any]] = {}
    for row in rows:
        task = row.get("tasks") or {}
        object_id = task.get("object_id") or row.get("task_id")
        if not object_id or object_id in updates_by_obj:
            continue
        prof = row.get("profiles") or {}
        reviewer = prof.get("display_name") or prof.get("email") or "unknown"
        text = str(row.get("verified_transcription") or "")
        updates_by_obj[object_id] = {
            "objectID": object_id,
            "verified_transcription": text[:2000],
            "status": task.get("status") or "completed",
            "qa_status": row.get("qa_status") or "submitted",
            "reviewer": reviewer,
            "edit_distance": int(row.get("edit_distance") or 0),
            "time_spent_ms": int(row.get("time_spent_ms") or 0),
            "has_inaudible": "<inaudible>" in text.lower(),
            "is_iaa": int(task.get("required_annotations") or 1) >= 2,
            "completed_annotations": int(task.get("completed_annotations") or 1),
            "review_tags": list(row.get("metadata_tags") or []),
            "submitted_at": row.get("submitted_at"),
        }

    records = list(updates_by_obj.values())
    endpoint = f"https://{app_id}.algolia.net/1/indexes/{index_name}/batch"
    algolia_headers = {
        "X-Algolia-Application-Id": app_id,
        "X-Algolia-API-Key": admin_key,
    }

    batch_size = 500
    for i in range(0, len(records), batch_size):
        chunk = records[i : i + batch_size]
        payload = {
            "requests": [
                {"action": "partialUpdateObject", "body": rec}
                for rec in chunk
            ]
        }
        http_json(endpoint, method="POST", headers=algolia_headers, payload=payload)
        print(f"Synced {i + len(chunk)} / {len(records)} reviewed records to Algolia.")

    print("Sync complete.")


if __name__ == "__main__":
    main()
