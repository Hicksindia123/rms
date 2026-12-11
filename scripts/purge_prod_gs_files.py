"""Delete the uploaded goods-slip files (gs/ prefix) from Supabase Storage.

Companion to RMS_PROD_RESET_TEST_DATA.sql: the SQL clears the goods slips, this clears their
files (gate documents, unboxing photos/videos) through the Storage API, which is the supported
way to delete Storage objects. Only the gs/ folder of rms-documents and rms-videos is touched;
rms-branding (logo) is never touched.

Usage (PowerShell, from the repo root):
    $env:RMS_PURGE_SUPABASE_URL = "https://<project-ref>.supabase.co"
    $env:RMS_PURGE_SERVICE_ROLE_KEY = "<service_role key: Dashboard > Project Settings > API>"
    python scripts/purge_prod_gs_files.py            # dry run: lists what would be deleted
    python scripts/purge_prod_gs_files.py --delete   # deletes
    python scripts/purge_prod_gs_files.py --prefixes gs,ecom --delete
        # DEC-85 full reset: also the e-commerce return media (ecom/ folder)

The key is read from the environment only; it is never written to disk.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

BUCKETS = ("rms-documents", "rms-videos")
PREFIX = "gs"  # default; --prefixes gs,ecom for the DEC-85 full reset
PAGE = 1000


def _request(method: str, url: str, key: str, body: dict[str, object]) -> object:
    req = urllib.request.Request(
        url,
        method=method,
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {key}",
            "apikey": key,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")
        raise SystemExit(f"{method} {url} failed: HTTP {exc.code} {detail}") from exc


def list_files(base: str, key: str, bucket: str, prefix: str) -> list[str]:
    """Every object path under prefix (folders are walked recursively)."""
    found: list[str] = []
    offset = 0
    while True:
        rows = _request(
            "POST",
            f"{base}/storage/v1/object/list/{bucket}",
            key,
            {"prefix": prefix, "limit": PAGE, "offset": offset},
        )
        assert isinstance(rows, list)
        for row in rows:
            path = f"{prefix}/{row['name']}"
            if row.get("id") is None:  # a folder
                found.extend(list_files(base, key, bucket, path))
            else:
                found.append(path)
        if len(rows) < PAGE:
            return found
        offset += PAGE


def main() -> int:
    base = os.environ.get("RMS_PURGE_SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("RMS_PURGE_SERVICE_ROLE_KEY", "")
    if not base or not key:
        print("Set RMS_PURGE_SUPABASE_URL and RMS_PURGE_SERVICE_ROLE_KEY first.", file=sys.stderr)
        return 2
    args = sys.argv[1:]
    delete = "--delete" in args
    prefixes = [PREFIX]
    if "--prefixes" in args:
        i = args.index("--prefixes")
        if i + 1 >= len(args):
            print("--prefixes needs a value, e.g. gs,ecom", file=sys.stderr)
            return 2
        prefixes = [p.strip().strip("/") for p in args[i + 1].split(",") if p.strip().strip("/")]
        if not prefixes or any(p in {"", "."} or "/" in p for p in prefixes):
            print("--prefixes takes top-level folder names, e.g. gs,ecom", file=sys.stderr)
            return 2

    total = 0
    for bucket in BUCKETS:
        for prefix in prefixes:
            files = list_files(base, key, bucket, prefix)
            total += len(files)
            print(f"{bucket}: {len(files)} file(s) under {prefix}/")
            for path in files:
                print(f"  {path}")
            if delete and files:
                for i in range(0, len(files), PAGE):
                    chunk = files[i : i + PAGE]
                    _request(
                        "DELETE", f"{base}/storage/v1/object/{bucket}", key, {"prefixes": chunk}
                    )
                left = list_files(base, key, bucket, prefix)
                print(f"{bucket}: deleted; {len(left)} file(s) left under {prefix}/")

    if not delete:
        print(f"\nDry run: {total} file(s) would be deleted. Re-run with --delete to delete them.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
