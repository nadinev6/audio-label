from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv

from server.main import build_label_studio_task_payload, filter_approved_label_studio_tasks

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

LABEL_STUDIO_URL = (os.environ.get("LABEL_STUDIO_URL") or "").rstrip("/")
LABEL_STUDIO_API_KEY = os.environ.get("LABEL_STUDIO_API_KEY") or ""
DEFAULT_PROJECT_ID = os.environ.get("LABEL_STUDIO_PROJECT_ID") or ""


def _headers() -> dict[str, str]:
    return {
        "Authorization": f"Token {LABEL_STUDIO_API_KEY}",
        "Content-Type": "application/json",
    }


def import_tasks_from_urls(audio_urls: list[str], *, project_id: str | None = None, dataset_id: str | None = None, assignee: str | None = None, language: str = "", dialect: str = "") -> dict[str, Any]:
    if not LABEL_STUDIO_URL or not LABEL_STUDIO_API_KEY:
        raise RuntimeError("LABEL_STUDIO_URL and LABEL_STUDIO_API_KEY must be configured")

    project_id = project_id or DEFAULT_PROJECT_ID
    if not project_id:
        raise ValueError("project_id is required")

    created = []
    for idx, audio_url in enumerate(audio_urls, start=1):
        task_id = f"audio-label-{idx}"
        payload = build_label_studio_task_payload(
            audio_url=audio_url,
            task_id=task_id,
            dataset_id=dataset_id,
            language=language,
            dialect=dialect,
            metadata={"source": "audio-label-import"},
            assignee=assignee,
            project_id=project_id,
        )
        response = httpx.post(
            f"{LABEL_STUDIO_URL}/api/projects/{project_id}/tasks/",
            headers=_headers(),
            json=payload,
            timeout=30,
        )
        response.raise_for_status()
        created.append(response.json())

    return {"ok": True, "project_id": project_id, "tasks": created}


def export_approved_rows(*, project_id: str | None = None) -> dict[str, Any]:
    if not LABEL_STUDIO_URL or not LABEL_STUDIO_API_KEY:
        raise RuntimeError("LABEL_STUDIO_URL and LABEL_STUDIO_API_KEY must be configured")

    project_id = project_id or DEFAULT_PROJECT_ID
    if not project_id:
        raise ValueError("project_id is required")

    response = httpx.get(
        f"{LABEL_STUDIO_URL}/api/projects/{project_id}/tasks/",
        headers=_headers(),
        timeout=30,
    )
    response.raise_for_status()
    payload = response.json()
    tasks = payload.get("tasks") if isinstance(payload, dict) and isinstance(payload.get("tasks"), list) else payload if isinstance(payload, list) else []
    approved = filter_approved_label_studio_tasks(tasks)

    return {"ok": True, "project_id": project_id, "count": len(approved), "rows": approved}


def smoke_test(*, project_id: str | None = None, sample_urls: list[str] | None = None) -> dict[str, Any]:
    if not LABEL_STUDIO_URL or not LABEL_STUDIO_API_KEY:
        raise RuntimeError("LABEL_STUDIO_URL and LABEL_STUDIO_API_KEY must be configured")

    project_id = project_id or DEFAULT_PROJECT_ID
    if not project_id:
        raise ValueError("project_id is required for smoke test")

    health = httpx.get(f"{LABEL_STUDIO_URL}/api/health", headers={"Authorization": f"Token {LABEL_STUDIO_API_KEY}"}, timeout=30)
    health.raise_for_status()

    urls = sample_urls or [
        "https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3",
        "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
    ]
    import_result = import_tasks_from_urls(urls, project_id=project_id, assignee="annotators", language="eng", dialect="general")
    export_result = export_approved_rows(project_id=project_id)

    return {
        "ok": True,
        "health": health.json(),
        "project_id": project_id,
        "imported": import_result,
        "approved_rows": export_result,
    }


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Import audio URLs into Label Studio and export approved tasks.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    import_parser = subparsers.add_parser("import", help="Import one or more audio URLs into Label Studio")
    import_parser.add_argument("audio_urls", nargs="+", help="Audio URLs to import")
    import_parser.add_argument("--project-id", default=DEFAULT_PROJECT_ID)
    import_parser.add_argument("--dataset-id")
    import_parser.add_argument("--assignee")
    import_parser.add_argument("--language", default="")
    import_parser.add_argument("--dialect", default="")

    export_parser = subparsers.add_parser("export", help="Export approved Label Studio tasks")
    export_parser.add_argument("--project-id", default=DEFAULT_PROJECT_ID)

    smoke_parser = subparsers.add_parser("smoke", help="Health-check a live Label Studio instance and run a basic import/export cycle")
    smoke_parser.add_argument("--project-id", default=DEFAULT_PROJECT_ID)
    smoke_parser.add_argument("--sample-url", dest="sample_urls", action="append", default=[])

    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    if args.command == "import":
        result = import_tasks_from_urls(
            args.audio_urls,
            project_id=args.project_id,
            dataset_id=args.dataset_id,
            assignee=args.assignee,
            language=args.language,
            dialect=args.dialect,
        )
        print(json.dumps(result, indent=2))
        return

    if args.command == "export":
        result = export_approved_rows(project_id=args.project_id)
        print(json.dumps(result, indent=2))
        return

    if args.command == "smoke":
        result = smoke_test(project_id=args.project_id, sample_urls=args.sample_urls)
        print(json.dumps(result, indent=2))
        return

    raise ValueError(f"Unsupported command: {args.command}")


if __name__ == "__main__":
    main()
