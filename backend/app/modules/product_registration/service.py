"""Product Registration — internal side (DEC-83, user request 2026-12-09).

* Pack sizes: units per carton per product (screen edit or Excel/CSV template, all-or-nothing).
* QR batches: product + number of cartons → carton codes + unit codes in series, in ONE
  transaction (rms_private.qr_generate_batch). Labels (PDF) and the vendor CSV are built from
  the stored codes, so a re-download always prints the same codes.
* Carton dispatch: cartons → distributor (party) against an invoice / challan / warehouse-out
  document; a carton is in at most one active dispatch (DB unique index + trigger).
* Registrations: list / customers / summaries / CSV. Mobile numbers are masked unless the user
  holds product_registrations:export (every export is written to the audit log).

Rules are enforced in the DB (migration 20261209000100) AND here, with coded errors.
"""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID

import structlog

from app.core.config import Settings
from app.core.db import UnitOfWork
from app.core.errors import Conflict, NotFound, ValidationFailed
from app.core.idempotency import IdempotencyKey, IdempotentResult, run_idempotent
from app.core.security import CurrentUser
from app.modules.product_registration import labels
from app.modules.product_registration import repository as repo
from app.modules.product_registration.schemas import (
    BatchCreate,
    BatchOut,
    CartonCheckRow,
    CartonOut,
    CustomerOut,
    DispatchCancel,
    DispatchCartonOut,
    DispatchCreate,
    DispatchOut,
    DocTypeOut,
    LookupDispatch,
    LookupOut,
    LookupRegistration,
    OverviewOut,
    PackSizeImportIn,
    PackSizeImportIssue,
    PackSizeImportOut,
    PackSizeOut,
    PartyOut,
    RegistrationOut,
    SummaryRow,
)
from app.shared.change_log import log_change
from app.shared.pagination import Page

log = structlog.get_logger(__name__)

DOC_TYPE_SET = "QR_DISPATCH_DOC_TYPE"
UNIT_TOKEN = re.compile(r"^[0-9A-HJKMNP-TV-Z]{12}$")
CARTON_TOKEN = re.compile(r"^[0-9A-HJKMNP-TV-Z]{10}$")
# A scanned link: `<base>/?r=<code>` (printed since DEC-84) or `<base>/r/<code>` (earlier labels).
_URL_CODE = re.compile(r"(?:/r/|[?&#]r=)([0-9A-Za-z]{10,12})(?:[/?&#].*)?$")
EXPORT_MAX_ROWS = 200_000
SUMMARY_GROUPS = ("state", "district", "product", "distributor")


def mask_mobile(mobile: str) -> str:
    return f"{mobile[:2]}{'*' * 5}{mobile[-3:]}" if len(mobile) == 10 else "*" * len(mobile)


def parse_code(raw: str) -> tuple[str | None, str | None, str]:
    """(token, serial, cleaned input) from a scanned link, a code or a serial number."""
    cleaned = raw.strip()
    match = _URL_CODE.search(cleaned)
    candidate = (match.group(1) if match else cleaned).upper()
    if UNIT_TOKEN.fullmatch(candidate) or CARTON_TOKEN.fullmatch(candidate):
        return candidate, None, cleaned
    return None, candidate, cleaned


def clean_base_url(raw: str) -> str:
    """Scheme + host (+ path) only: a '#…' (hash route), '?…' or trailing slash in the configured
    address would make printed links open the portal (login) instead of the public page."""
    parts = urlsplit(raw.strip())
    if not parts.scheme or not parts.netloc:
        return raw.strip().split("#", 1)[0].split("?", 1)[0].rstrip("/")
    return urlunsplit((parts.scheme, parts.netloc, parts.path.rstrip("/"), "", ""))


def qr_base_url(session: Any, settings: Settings) -> str:
    configured = repo.get_setting(session, "qr_public_base_url")
    base = str(configured).strip() if isinstance(configured, str) else ""
    return clean_base_url(base or settings.app_public_url)


def qr_url(base: str, token: str) -> str:
    """DEC-84: the code rides in the query of the site root (`<base>/?r=<code>`). The root is a real
    file on every static host, so the link opens the public registration page whatever the host's
    SPA fallback does (Render answered `/r/<code>` with a 301 to /index.html, which dropped the
    code and showed the staff sign-in). `/r/<code>` links printed earlier still work."""
    return f"{base}/?r={token}"


@dataclass(frozen=True, slots=True)
class FileOut:
    content: bytes
    filename: str
    media_type: str


class ProductRegistrationService:
    def __init__(self, uow: UnitOfWork, settings: Settings) -> None:
        self._uow = uow
        self._settings = settings

    # --- pack sizes ------------------------------------------------------------------------------
    def list_pack_sizes(
        self,
        user: CurrentUser,
        *,
        q: str | None,
        category_id: UUID | None,
        missing_only: bool,
        page: int,
        page_size: int,
    ) -> Page[PackSizeOut]:
        with self._uow.transaction(user.id) as session:
            rows, total = repo.list_pack_sizes(
                session,
                q=q,
                category_id=category_id,
                missing_only=missing_only,
                active_only=True,
                limit=page_size,
                offset=(page - 1) * page_size,
            )
        return Page(
            items=[PackSizeOut.model_validate(r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    def set_pack_size(self, user: CurrentUser, product_id: UUID, units: int) -> PackSizeOut:
        with self._uow.transaction(user.id) as session:
            before = repo.get_pack_size(session, product_id)
            if before is None:
                raise NotFound("Product not found", code="PRODUCT_NOT_FOUND")
            repo.upsert_pack_size(session, product_id, units)
            after = repo.get_pack_size(session, product_id)
            assert after is not None  # noqa: S101
            log.info("pack_size_set", product=after["product_code"], units=units)
            return PackSizeOut.model_validate(after)

    def pack_size_template(self, user: CurrentUser) -> FileOut:
        with self._uow.transaction(user.id) as session:
            rows = repo.all_pack_sizes(session)
        return FileOut(
            content=labels.pack_size_template(rows),
            filename="pack_sizes_template.xlsx",
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

    def import_pack_sizes(self, user: CurrentUser, payload: PackSizeImportIn) -> PackSizeImportOut:
        try:
            content = base64.b64decode(payload.content_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValidationFailed(
                "The file could not be read", code="TEMPLATE_UNREADABLE"
            ) from exc
        try:
            parsed = labels.parse_pack_sizes(payload.file_name, content)
        except labels.TemplateFormatError as exc:
            raise ValidationFailed(str(exc), code="TEMPLATE_FORMAT") from exc
        if len(parsed) > 20_000:
            raise ValidationFailed("At most 20,000 rows per upload", code="TEMPLATE_TOO_LARGE")

        errors: list[PackSizeImportIssue] = []
        changes: dict[UUID, int] = {}
        unchanged = skipped = 0
        seen: dict[str, int] = {}
        with self._uow.transaction(user.id) as session:
            known = repo.products_by_code(session, [c for _, c, _ in parsed if c])
            for row_no, code, raw in parsed:
                if raw is None or str(raw).strip() == "":
                    skipped += 1
                    continue
                if not code:
                    errors.append(
                        PackSizeImportIssue(
                            row=row_no, product_code=None, message="Product Code is empty"
                        )
                    )
                    continue
                key = code.upper()
                if key in seen:
                    errors.append(
                        PackSizeImportIssue(
                            row=row_no, product_code=code, message=f"Duplicate of row {seen[key]}"
                        )
                    )
                    continue
                seen[key] = row_no
                product = known.get(key)
                if product is None:
                    errors.append(
                        PackSizeImportIssue(
                            row=row_no, product_code=code, message="Unknown product code"
                        )
                    )
                    continue
                units = _whole_number(raw)
                if units is None or not 1 <= units <= 9999:
                    errors.append(
                        PackSizeImportIssue(
                            row=row_no,
                            product_code=code,
                            message="Units per Carton must be a whole number from 1 to 9999",
                        )
                    )
                    continue
                if product["units_per_carton"] == units:
                    unchanged += 1
                    continue
                changes[UUID(str(product["id"]))] = units

            apply = not payload.dry_run and not errors
            if apply:
                for product_id, units in changes.items():
                    repo.upsert_pack_size(session, product_id, units)
                log_change(
                    session,
                    entity_type="product_pack_sizes",
                    entity_id=user.id,
                    action="PACK_SIZE_IMPORT",
                    before=None,
                    after={"file": payload.file_name, "changed": len(changes)},
                    reason="Pack-size template upload (DEC-83)",
                )
                log.info("pack_sizes_imported", changed=len(changes), file=payload.file_name)
        return PackSizeImportOut(
            dry_run=payload.dry_run,
            rows_read=len(parsed),
            to_change=len(changes),
            unchanged=unchanged,
            skipped_blank=skipped,
            errors=errors[:500],
            applied=apply,
        )

    # --- batches ---------------------------------------------------------------------------------
    def create_batch(
        self, user: CurrentUser, payload: BatchCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, BatchOut]:
                pack = repo.get_pack_size(session, payload.product_id)
                if pack is None:
                    raise NotFound("Product not found", code="PRODUCT_NOT_FOUND")
                if not pack["is_active"]:
                    raise ValidationFailed("This product is inactive", code="QR_PRODUCT_INACTIVE")
                if pack["units_per_carton"] is None:
                    raise ValidationFailed(
                        "Set units per carton for this product first", code="QR_PACK_SIZE_MISSING"
                    )
                if pack["units_per_carton"] != payload.units_per_carton:
                    raise Conflict(
                        f"Units per carton for this product is now {pack['units_per_carton']}",
                        code="QR_PACK_SIZE_CHANGED",
                        details={"units_per_carton": pack["units_per_carton"]},
                    )
                max_cartons = int(repo.get_setting(session, "qr_max_cartons_per_batch") or 500)
                max_units = int(repo.get_setting(session, "qr_max_units_per_batch") or 100_000)
                if (
                    payload.cartons > max_cartons
                    or payload.cartons * payload.units_per_carton > max_units
                ):
                    raise ValidationFailed(
                        f"One batch may hold at most {max_cartons} cartons and {max_units} units",
                        code="QR_BATCH_TOO_LARGE",
                        details={"max_cartons": max_cartons, "max_units": max_units},
                    )
                batch_id = repo.generate_batch(
                    session,
                    payload.product_id,
                    payload.cartons,
                    payload.units_per_carton,
                    payload.remarks,
                )
                row = repo.get_batch(session, batch_id)
                assert row is not None  # noqa: S101
                log.info(
                    "qr_batch_generated",
                    batch_no=row["batch_no"],
                    product=row["product_code"],
                    cartons=row["carton_count"],
                    units=row["unit_count"],
                )
                return 201, BatchOut.model_validate(row)

            return run_idempotent(session, idem, user.id, command)

    def list_batches(
        self,
        user: CurrentUser,
        *,
        q: str | None,
        product_id: UUID | None,
        status: str | None,
        page: int,
        page_size: int,
    ) -> Page[BatchOut]:
        with self._uow.transaction(user.id) as session:
            rows, total = repo.list_batches(
                session,
                q=q,
                product_id=product_id,
                status=status,
                limit=page_size,
                offset=(page - 1) * page_size,
            )
        return Page(
            items=[BatchOut.model_validate(r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    def get_batch(self, user: CurrentUser, batch_id: UUID) -> BatchOut:
        with self._uow.transaction(user.id) as session:
            row = repo.get_batch(session, batch_id)
        if row is None:
            raise NotFound("QR batch not found", code="QR_BATCH_NOT_FOUND")
        return BatchOut.model_validate(row)

    def batch_cartons(self, user: CurrentUser, batch_id: UUID) -> list[CartonOut]:
        with self._uow.transaction(user.id) as session:
            if repo.get_batch(session, batch_id) is None:
                raise NotFound("QR batch not found", code="QR_BATCH_NOT_FOUND")
            base = qr_base_url(session, self._settings)
            rows = repo.batch_cartons(session, batch_id)
        return [CartonOut.model_validate({**r, "url": qr_url(base, r["token"])}) for r in rows]

    def void_batch(self, user: CurrentUser, batch_id: UUID, reason: str) -> BatchOut:
        with self._uow.transaction(user.id) as session:
            row = repo.get_batch(session, batch_id)
            if row is None:
                raise NotFound("QR batch not found", code="QR_BATCH_NOT_FOUND")
            if row["status"] != "ACTIVE":
                raise Conflict("This batch is already void", code="QR_STATUS_FINAL")
            if row["dispatched_cartons"]:
                raise Conflict(
                    "Cartons of this batch are dispatched; cancel those dispatches first",
                    code="QR_VOID_BLOCKED",
                )
            if row["registered_units"]:
                raise Conflict("Units of this batch are already registered", code="QR_VOID_BLOCKED")
            repo.void_batch(session, batch_id, reason.strip())
            after = repo.get_batch(session, batch_id)
            assert after is not None  # noqa: S101
            log.info("qr_batch_voided", batch_no=after["batch_no"])
            return BatchOut.model_validate(after)

    def _label_data(
        self, user: CurrentUser, batch_id: UUID
    ) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
        with self._uow.transaction(user.id) as session:
            batch = repo.get_batch(session, batch_id)
            if batch is None:
                raise NotFound("QR batch not found", code="QR_BATCH_NOT_FOUND")
            if batch["status"] != "ACTIVE":
                raise Conflict("A void batch cannot be printed", code="QR_STATUS_FINAL")
            rows = repo.batch_label_rows(session, batch_id)
            base = qr_base_url(session, self._settings)
            repo.insert_audit(
                session,
                table="public.qr_batches",
                row_id=str(batch_id),
                action="PRINT",
                details={"what": "QR labels or codes downloaded"},
            )
        return batch, rows, base

    def unit_labels(
        self, user: CurrentUser, batch_id: UUID, carton_from: int | None, carton_to: int | None
    ) -> FileOut:
        batch, rows, base = self._label_data(user, batch_id)
        lo, hi = carton_from or 1, carton_to or batch["carton_count"]
        items = [
            labels.UnitLabel(
                url=qr_url(base, r["unit_token"]),
                serial=r["unit_serial"],
                product=batch["product_name"],
            )
            for r in rows
            if lo <= r["carton_no"] <= hi
        ]
        if not items:
            raise ValidationFailed("No cartons in that range", code="QR_RANGE_EMPTY")
        name = batch["batch_no"].replace("/", "-")
        suffix = "" if (lo, hi) == (1, batch["carton_count"]) else f"_cartons-{lo}-{hi}"
        return FileOut(
            labels.unit_labels_pdf(items, f"{batch['batch_no']} unit labels"),
            f"{name}_unit_labels{suffix}.pdf",
            "application/pdf",
        )

    def carton_labels(self, user: CurrentUser, batch_id: UUID) -> FileOut:
        batch, rows, base = self._label_data(user, batch_id)
        cartons: dict[int, list[dict[str, Any]]] = {}
        for r in rows:
            cartons.setdefault(r["carton_no"], []).append(r)
        items = [
            labels.CartonLabel(
                url=qr_url(base, units[0]["carton_token"]),
                serial=units[0]["carton_serial"],
                product=batch["product_name"],
                product_code=batch["product_code"],
                units=len(units),
                first_unit=units[0]["unit_serial"],
                last_unit=units[-1]["unit_serial"],
                batch_no=batch["batch_no"],
                carton_no=no,
                carton_count=batch["carton_count"],
            )
            for no, units in sorted(cartons.items())
        ]
        return FileOut(
            labels.carton_labels_pdf(items, f"{batch['batch_no']} carton labels"),
            f"{batch['batch_no'].replace('/', '-')}_carton_labels.pdf",
            "application/pdf",
        )

    def codes_csv(self, user: CurrentUser, batch_id: UUID) -> FileOut:
        batch, rows, base = self._label_data(user, batch_id)

        def lines() -> Iterator[list[Any]]:
            last_carton = None
            for r in rows:
                if r["carton_no"] != last_carton:
                    last_carton = r["carton_no"]
                    yield [
                        "CARTON",
                        batch["batch_no"],
                        batch["product_code"],
                        batch["product_name"],
                        r["carton_no"],
                        r["carton_serial"],
                        "",
                        r["carton_serial"],
                        r["carton_token"],
                        qr_url(base, r["carton_token"]),
                    ]
                yield [
                    "UNIT",
                    batch["batch_no"],
                    batch["product_code"],
                    batch["product_name"],
                    r["carton_no"],
                    r["carton_serial"],
                    r["unit_no"],
                    r["unit_serial"],
                    r["unit_token"],
                    qr_url(base, r["unit_token"]),
                ]

        return FileOut(
            labels.codes_csv(lines()),
            f"{batch['batch_no'].replace('/', '-')}_codes.csv",
            "text/csv; charset=utf-8",
        )

    # --- lookup ----------------------------------------------------------------------------------
    def lookup(self, user: CurrentUser, code: str, *, full_mobile: bool) -> LookupOut:
        token, serial, _ = parse_code(code)
        with self._uow.transaction(user.id) as session:
            base = qr_base_url(session, self._settings)
            carton = None
            unit = None
            if token and CARTON_TOKEN.fullmatch(token):
                carton = repo.carton_by(session, token=token)
            elif token:
                unit = repo.unit_by(session, token=token)
            else:
                unit = repo.unit_by(session, serial=serial)
                if unit is None:
                    carton = repo.carton_by(session, serial=serial)
            if unit is not None:
                dispatch = repo.active_dispatch_for_carton(session, unit["carton_id"])
                reg = repo.registration_for_unit(session, unit["id"])
                if reg and not full_mobile:
                    reg["mobile"] = mask_mobile(reg["mobile"])
                return LookupOut(
                    kind="UNIT",
                    serial_no=unit["serial_no"],
                    token=unit["token"],
                    url=qr_url(base, unit["token"]),
                    status=unit["status"],
                    product_code=unit["product_code"],
                    product_name=unit["product_name"],
                    batch_id=unit["batch_id"],
                    batch_no=unit["batch_no"],
                    carton_serial=unit["carton_serial"],
                    dispatch=LookupDispatch.model_validate(dispatch) if dispatch else None,
                    registration=LookupRegistration.model_validate(reg) if reg else None,
                )
            if carton is not None:
                dispatch = repo.active_dispatch_for_carton(session, carton["id"])
                return LookupOut(
                    kind="CARTON",
                    serial_no=carton["serial_no"],
                    token=carton["token"],
                    url=qr_url(base, carton["token"]),
                    status=carton["status"],
                    product_code=carton["product_code"],
                    product_name=carton["product_name"],
                    batch_id=carton["batch_id"],
                    batch_no=carton["batch_no"],
                    carton_serial=carton["serial_no"],
                    unit_count=carton["unit_count"],
                    registered_units=carton["registered_units"],
                    dispatch=LookupDispatch.model_validate(dispatch) if dispatch else None,
                )
        raise NotFound("No carton or unit has this code or serial number", code="QR_CODE_NOT_FOUND")

    # --- dispatch --------------------------------------------------------------------------------
    def doc_types(self, user: CurrentUser) -> list[DocTypeOut]:
        with self._uow.transaction(user.id) as session:
            return [DocTypeOut.model_validate(r) for r in repo.options(session, DOC_TYPE_SET)]

    def search_parties(self, user: CurrentUser, q: str) -> list[PartyOut]:
        with self._uow.transaction(user.id) as session:
            return [PartyOut.model_validate(r) for r in repo.search_parties(session, q.strip(), 20)]

    def _resolve_cartons(self, session: Any, codes: list[str]) -> list[CartonCheckRow]:
        parsed = [parse_code(c) for c in codes]
        tokens = [t for t, _, _ in parsed if t and CARTON_TOKEN.fullmatch(t)]
        serials = [s for _, s, _ in parsed if s]
        found = repo.cartons_for_codes(session, tokens, serials)
        by_token = {r["token"]: r for r in found}
        by_serial = {r["serial_key"]: r for r in found}
        dispatched = repo.active_dispatch_cartons(session, [UUID(str(r["id"])) for r in found])
        out: list[CartonCheckRow] = []
        seen: set[UUID] = set()
        for token, serial, cleaned in parsed:
            if token and UNIT_TOKEN.fullmatch(token):
                out.append(
                    CartonCheckRow(
                        input=cleaned, ok=False, problem="This is a unit QR code, not a carton"
                    )
                )
                continue
            row = by_token.get(token) if token else by_serial.get(serial or "")
            if row is None:
                out.append(CartonCheckRow(input=cleaned, ok=False, problem="Unknown carton"))
                continue
            cid = UUID(str(row["id"]))
            base = {
                "input": cleaned,
                "carton_id": cid,
                "serial_no": row["serial_no"],
                "product_code": row["product_code"],
                "product_name": row["product_name"],
                "unit_count": row["unit_count"],
            }
            problem = None
            if cid in seen:
                problem = "Listed twice"
            elif row["status"] != "ACTIVE":
                problem = "Carton is void"
            elif cid in dispatched:
                problem = f"Already dispatched ({dispatched[cid]})"
            seen.add(cid)
            out.append(CartonCheckRow(**base, ok=problem is None, problem=problem))
        return out

    def check_cartons(self, user: CurrentUser, codes: list[str]) -> list[CartonCheckRow]:
        with self._uow.transaction(user.id) as session:
            return self._resolve_cartons(session, codes)

    def create_dispatch(
        self, user: CurrentUser, payload: DispatchCreate, idem: IdempotencyKey
    ) -> IdempotentResult:
        doc_no = payload.doc_no.strip()
        if not doc_no:
            raise ValidationFailed("Enter the document number", code="QR_DOC_NO_REQUIRED")
        with self._uow.transaction(user.id) as session:

            def command() -> tuple[int, DispatchOut]:
                party = repo.get_party(session, payload.party_id)
                if party is None or not party["is_active"]:
                    raise ValidationFailed("Select an active distributor", code="QR_PARTY_INVALID")
                label = repo.option_label(session, DOC_TYPE_SET, payload.doc_type_code)
                if label is None:
                    raise ValidationFailed("Unknown document type", code="QR_DOC_TYPE_INVALID")
                rows = self._resolve_cartons(session, payload.cartons)
                problems = [r for r in rows if not r.ok]
                if problems:
                    raise ValidationFailed(
                        f"{len(problems)} carton(s) cannot be dispatched",
                        code="QR_CARTONS_INVALID",
                        details={"cartons": [p.model_dump(mode="json") for p in problems]},
                    )
                carton_ids = [r.carton_id for r in rows if r.carton_id is not None]
                dispatch_id = repo.insert_dispatch(
                    session,
                    {
                        "dispatch_no": repo.next_number(session, "QR_DISPATCH"),
                        "party_id": party["id"],
                        "party_code": party["code"],
                        "party_name": party["name"],
                        "doc_type_code": payload.doc_type_code,
                        "doc_type_label": label,
                        "doc_no": doc_no,
                        "doc_date": payload.doc_date,
                        "remarks": (payload.remarks or "").strip() or None,
                        "carton_count": len(carton_ids),
                    },
                )
                repo.insert_dispatch_cartons(session, dispatch_id, carton_ids)
                out = self._dispatch_out(session, dispatch_id)
                log.info(
                    "qr_dispatch_created", dispatch_no=out.dispatch_no, cartons=len(carton_ids)
                )
                return 201, out

            return run_idempotent(session, idem, user.id, command)

    def _dispatch_out(self, session: Any, dispatch_id: UUID) -> DispatchOut:
        row = repo.get_dispatch(session, dispatch_id)
        if row is None:
            raise NotFound("Dispatch not found", code="QR_DISPATCH_NOT_FOUND")
        cartons = [
            DispatchCartonOut.model_validate(c) for c in repo.dispatch_cartons(session, dispatch_id)
        ]
        return DispatchOut.model_validate({**row, "cartons": cartons})

    def get_dispatch(self, user: CurrentUser, dispatch_id: UUID) -> DispatchOut:
        with self._uow.transaction(user.id) as session:
            return self._dispatch_out(session, dispatch_id)

    def list_dispatches(
        self,
        user: CurrentUser,
        *,
        q: str | None,
        party_id: UUID | None,
        status: str | None,
        page: int,
        page_size: int,
    ) -> Page[DispatchOut]:
        with self._uow.transaction(user.id) as session:
            rows, total = repo.list_dispatches(
                session,
                q=q,
                party_id=party_id,
                status=status,
                limit=page_size,
                offset=(page - 1) * page_size,
            )
        return Page(
            items=[DispatchOut.model_validate(r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    def cancel_dispatch(
        self, user: CurrentUser, dispatch_id: UUID, payload: DispatchCancel
    ) -> DispatchOut:
        with self._uow.transaction(user.id) as session:
            row = repo.get_dispatch(session, dispatch_id, for_update=True)
            if row is None:
                raise NotFound("Dispatch not found", code="QR_DISPATCH_NOT_FOUND")
            if row["status"] != "ACTIVE":
                raise Conflict("This dispatch is already cancelled", code="QR_STATUS_FINAL")
            repo.cancel_dispatch(session, dispatch_id, payload.reason.strip())
            log.info("qr_dispatch_cancelled", dispatch_no=row["dispatch_no"])
            return self._dispatch_out(session, dispatch_id)

    # --- registrations ---------------------------------------------------------------------------
    @staticmethod
    def _filters(**kw: Any) -> dict[str, Any]:
        return {k: v for k, v in kw.items() if v not in (None, "")}

    def list_registrations(
        self,
        user: CurrentUser,
        filters: dict[str, Any],
        *,
        full_mobile: bool,
        page: int,
        page_size: int,
    ) -> Page[RegistrationOut]:
        with self._uow.transaction(user.id) as session:
            rows, total = repo.list_registrations(
                session, self._filters(**filters), limit=page_size, offset=(page - 1) * page_size
            )
        if not full_mobile:
            for r in rows:
                r["mobile"] = mask_mobile(r["mobile"])
        return Page(
            items=[RegistrationOut.model_validate(r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    def list_customers(
        self,
        user: CurrentUser,
        *,
        q: str | None,
        state_id: UUID | None,
        district_id: UUID | None,
        full_mobile: bool,
        page: int,
        page_size: int,
    ) -> Page[CustomerOut]:
        with self._uow.transaction(user.id) as session:
            rows, total = repo.list_customers(
                session,
                q=q,
                state_id=state_id,
                district_id=district_id,
                limit=page_size,
                offset=(page - 1) * page_size,
            )
        if not full_mobile:
            for r in rows:
                r["mobile"] = mask_mobile(r["mobile"])
        return Page(
            items=[CustomerOut.model_validate(r) for r in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    def summary(self, user: CurrentUser, group: str, filters: dict[str, Any]) -> list[SummaryRow]:
        if group not in SUMMARY_GROUPS:
            raise ValidationFailed("Unknown grouping", code="SUMMARY_GROUP_INVALID")
        with self._uow.transaction(user.id) as session:
            rows = repo.summary(session, group, self._filters(**filters))
        for r in rows:
            if group == "distributor" and not r["label"]:
                r["label"] = "Not dispatched through RMS"
        return [SummaryRow.model_validate(r) for r in rows]

    def overview(self, user: CurrentUser) -> OverviewOut:
        with self._uow.transaction(user.id) as session:
            return OverviewOut.model_validate(repo.overview(session))

    def export_csv(self, user: CurrentUser, filters: dict[str, Any]) -> tuple[Iterator[bytes], str]:
        """Full data (export permission). Read in one transaction; the export is audited."""
        clean = self._filters(**filters)
        with self._uow.transaction(user.id) as session:
            rows = list(repo.iter_registrations(session, clean, max_rows=EXPORT_MAX_ROWS))
            repo.insert_audit(
                session,
                table="public.product_registrations",
                row_id=None,
                action="ACCESS",
                details={"what": "CSV export", "rows": len(rows), "filters": clean},
            )
        log.info("registrations_exported", rows=len(rows))
        header = [
            "Registration No",
            "Registered At",
            "Customer Name",
            "Mobile",
            "State",
            "District",
            "Product Code",
            "Product Name",
            "Unit Serial",
            "Carton Serial",
            "Distributor",
            "Language",
            "Consent Version",
        ]
        body = (
            [
                r["registration_no"],
                r["created_at"].isoformat(timespec="seconds"),
                r["full_name"],
                r["mobile"],
                r["state_name"],
                r["district_name"],
                r["product_code"],
                r["product_name"],
                r["unit_serial"],
                r["carton_serial"],
                r["party_name"] or "",
                r["language"],
                r["consent_version"],
            ]
            for r in rows
        )
        return labels.rows_csv(
            header, body
        ), f"product_registrations_{date.today().isoformat()}.csv"


def _whole_number(raw: Any) -> int | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        return int(raw) if raw.is_integer() else None
    value = str(raw).strip().replace(",", "")
    if re.fullmatch(r"[0-9]+(\.0+)?", value):
        return int(float(value))
    return None
