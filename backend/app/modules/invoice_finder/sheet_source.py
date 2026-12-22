"""DEC-93: read the configured Google Sheet worksheet as CSV (read-only, no credentials).

The sheet is shared "anyone with the link can view", so its CSV export needs no Google
credentials: nothing secret is stored or sent to the browser. The URL is BUILT from the setting's
spreadsheet id + gid (validated), never taken verbatim, and every redirect must stay on Google's
HTTPS hosts, so the setting cannot point the server at an arbitrary address (SSRF).
"""

from __future__ import annotations

import re

import httpx
import structlog

log = structlog.get_logger(__name__)

_SHEET_ID = re.compile(r"^[A-Za-z0-9_-]{20,100}$")
_GID = re.compile(r"^[0-9]{1,15}$")
_ALLOWED_HOSTS = ("docs.google.com",)
_ALLOWED_SUFFIXES = (".googleusercontent.com",)
_MAX_BYTES = 60 * 1024 * 1024
_MAX_REDIRECTS = 5
_TIMEOUT = httpx.Timeout(60.0, connect=15.0)


class SheetSourceError(Exception):
    """The sheet could not be read; `code` is the client-facing error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def valid_sheet_ref(spreadsheet_id: object, gid: object) -> bool:
    return (
        isinstance(spreadsheet_id, str)
        and isinstance(gid, str)
        and bool(_SHEET_ID.match(spreadsheet_id))
        and bool(_GID.match(gid))
    )


def export_url(spreadsheet_id: str, gid: str) -> str:
    if not valid_sheet_ref(spreadsheet_id, gid):
        raise SheetSourceError("SHEET_NOT_CONFIGURED", "The Google Sheet id or gid is not valid")
    return f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?format=csv&gid={gid}"


def _allowed(url: httpx.URL) -> bool:
    host = url.host or ""
    return url.scheme == "https" and (
        host in _ALLOWED_HOSTS or any(host.endswith(s) for s in _ALLOWED_SUFFIXES)
    )


def fetch_csv(spreadsheet_id: str, gid: str, client: httpx.Client | None = None) -> str:
    """The worksheet as CSV text. Raises SheetSourceError with a clear reason."""
    url = httpx.URL(export_url(spreadsheet_id, gid))
    own = client is None
    http = client or httpx.Client(timeout=_TIMEOUT, follow_redirects=False)
    try:
        for _hop in range(_MAX_REDIRECTS + 1):
            if not _allowed(url):
                log.error("invoice_finder_sheet_redirect_refused", host=url.host)
                raise SheetSourceError(
                    "SHEET_UNREACHABLE", "The Google Sheet redirected to an unexpected address"
                )
            with http.stream("GET", url) as res:
                if res.is_redirect:
                    location = res.headers.get("location")
                    if not location:
                        raise SheetSourceError(
                            "SHEET_UNREACHABLE", "The Google Sheet sent an empty redirect"
                        )
                    url = url.join(location)
                    continue
                if res.status_code in (401, 403, 404):
                    log.warning("invoice_finder_sheet_denied", status=res.status_code)
                    raise SheetSourceError(
                        "SHEET_NOT_SHARED",
                        "The Google Sheet could not be opened. Share it as 'Anyone with the link "
                        "can view' and check the spreadsheet id / gid in Settings.",
                    )
                if res.status_code != 200:
                    log.error("invoice_finder_sheet_http_error", status=res.status_code)
                    raise SheetSourceError(
                        "SHEET_UNREACHABLE",
                        f"Google returned HTTP {res.status_code} for the sheet",
                    )
                content_type = res.headers.get("content-type", "")
                if "text/html" in content_type:
                    # A sign-in page instead of CSV: the sheet is not shared by link.
                    raise SheetSourceError(
                        "SHEET_NOT_SHARED",
                        "Google answered with a sign-in page: share the sheet as 'Anyone with "
                        "the link can view'.",
                    )
                chunks: list[bytes] = []
                size = 0
                for chunk in res.iter_bytes():
                    size += len(chunk)
                    if size > _MAX_BYTES:
                        raise SheetSourceError(
                            "SHEET_TOO_LARGE", "The worksheet is larger than 60 MB"
                        )
                    chunks.append(chunk)
                try:
                    return b"".join(chunks).decode("utf-8")
                except UnicodeDecodeError as exc:
                    raise SheetSourceError(
                        "SHEET_UNREACHABLE", "The worksheet export is not UTF-8 text"
                    ) from exc
        raise SheetSourceError("SHEET_UNREACHABLE", "The Google Sheet redirected too many times")
    except httpx.HTTPError as exc:
        log.error("invoice_finder_sheet_network_error", error=str(exc))
        raise SheetSourceError(
            "SHEET_UNREACHABLE", "The Google Sheet could not be reached from the server"
        ) from exc
    finally:
        if own:
            http.close()
