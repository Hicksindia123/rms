"""Product Registration API models (DEC-83)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

# Roman script only (user decision 2026-12-09); mirrored by DB CHECKs.
NAME_PATTERN = r"^[A-Za-z][A-Za-z .]{0,78}[A-Za-z.]$"
MOBILE_PATTERN = r"^[6-9][0-9]{9}$"


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# --- pack sizes --------------------------------------------------------------------------------
class PackSizeOut(_Out):
    product_id: UUID
    product_code: str
    product_name: str
    category_name: str | None = None
    is_active: bool
    units_per_carton: int | None = None
    updated_at: datetime | None = None


class PackSizeSet(BaseModel):
    units_per_carton: int = Field(ge=1, le=9999)


class PackSizeImportIn(BaseModel):
    file_name: str = Field(min_length=1, max_length=200)
    # .xlsx or .csv, base64; 4 MB of base64 ≈ 3 MB of file.
    content_base64: str = Field(min_length=4, max_length=4_000_000)
    dry_run: bool = True


class PackSizeImportIssue(BaseModel):
    row: int
    product_code: str | None
    message: str


class PackSizeImportOut(BaseModel):
    dry_run: bool
    rows_read: int
    to_change: int
    unchanged: int
    skipped_blank: int
    errors: list[PackSizeImportIssue]
    applied: bool


# --- batches, cartons, units ------------------------------------------------------------------
class BatchCreate(BaseModel):
    product_id: UUID
    cartons: int = Field(ge=1, le=10_000)
    # The pack size the admin confirmed; refused if it changed since (QR_PACK_SIZE_CHANGED).
    units_per_carton: int = Field(ge=1, le=9999)
    remarks: str | None = Field(default=None, max_length=500)


class BatchVoid(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class BatchOut(_Out):
    id: UUID
    batch_no: str
    product_id: UUID
    product_code: str
    product_name: str
    units_per_carton: int
    carton_count: int
    unit_count: int
    first_carton_serial: str
    last_carton_serial: str
    status: Literal["ACTIVE", "VOID"]
    remarks: str | None = None
    void_reason: str | None = None
    voided_at: datetime | None = None
    created_at: datetime
    created_by_name: str | None = None
    registered_units: int = 0
    dispatched_cartons: int = 0


class CartonOut(_Out):
    id: UUID
    carton_no: int
    serial_no: str
    token: str
    url: str
    status: Literal["ACTIVE", "VOID"]
    unit_count: int
    registered_units: int
    dispatch_id: UUID | None = None
    dispatch_no: str | None = None
    party_name: str | None = None


class LookupDispatch(BaseModel):
    dispatch_id: UUID
    dispatch_no: str
    party_name: str
    doc_type_label: str
    doc_no: str
    doc_date: date


class LookupRegistration(BaseModel):
    registration_id: UUID
    registration_no: str
    full_name: str
    mobile: str
    state_name: str
    district_name: str
    registered_at: datetime


class LookupOut(BaseModel):
    kind: Literal["CARTON", "UNIT"]
    serial_no: str
    token: str
    url: str
    status: str
    product_code: str
    product_name: str
    batch_id: UUID
    batch_no: str
    carton_serial: str
    unit_count: int | None = None
    registered_units: int | None = None
    dispatch: LookupDispatch | None = None
    registration: LookupRegistration | None = None


# --- dispatch -----------------------------------------------------------------------------------
class DispatchCreate(BaseModel):
    party_id: UUID
    doc_type_code: str = Field(pattern=r"^[A-Z][A-Z0-9_]*$", max_length=60)
    doc_no: str = Field(min_length=1, max_length=60)
    doc_date: date
    remarks: str | None = Field(default=None, max_length=500)
    # Carton serials, carton codes or scanned QR links.
    cartons: list[str] = Field(min_length=1, max_length=1000)


class DispatchCancel(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class CartonCheckIn(BaseModel):
    codes: list[str] = Field(min_length=1, max_length=1000)


class CartonCheckRow(BaseModel):
    input: str
    ok: bool
    carton_id: UUID | None = None
    serial_no: str | None = None
    product_code: str | None = None
    product_name: str | None = None
    unit_count: int | None = None
    problem: str | None = None


class DispatchCartonOut(BaseModel):
    carton_id: UUID
    serial_no: str
    product_code: str
    product_name: str
    unit_count: int
    registered_units: int
    is_active: bool


class DispatchOut(_Out):
    id: UUID
    dispatch_no: str
    party_id: UUID
    party_code: str
    party_name: str
    doc_type_code: str
    doc_type_label: str
    doc_no: str
    doc_date: date
    remarks: str | None = None
    carton_count: int
    unit_count: int
    status: Literal["ACTIVE", "CANCELLED"]
    cancel_reason: str | None = None
    cancelled_at: datetime | None = None
    created_at: datetime
    created_by_name: str | None = None
    cartons: list[DispatchCartonOut] | None = None


class PartyOut(_Out):
    id: UUID
    code: str
    name: str
    station_name: str | None = None


class DocTypeOut(BaseModel):
    code: str
    label: str


# --- registrations (internal) -------------------------------------------------------------------
class RegistrationOut(_Out):
    id: UUID
    registration_no: str
    created_at: datetime
    product_id: UUID
    product_code: str
    product_name: str
    unit_serial: str
    carton_serial: str
    customer_id: UUID
    full_name: str
    mobile: str
    state_name: str
    district_name: str
    party_name: str | None = None
    language: str


class CustomerOut(_Out):
    id: UUID
    full_name: str
    mobile: str
    state_name: str
    district_name: str
    registrations: int
    first_registered_at: datetime
    last_registered_at: datetime


class SummaryRow(BaseModel):
    key: str | None
    label: str
    sublabel: str | None = None
    registrations: int
    customers: int


class OverviewOut(BaseModel):
    registrations: int
    customers: int
    units_generated: int
    units_registered: int
    cartons_dispatched: int
    registrations_last_30_days: int


# --- public ------------------------------------------------------------------------------------
class PublicLanguage(BaseModel):
    code: str
    name: str


class PublicTextsOut(BaseModel):
    lang: str
    languages: list[PublicLanguage]
    company_name: str
    texts: dict[str, str]


class PublicState(BaseModel):
    code: str
    name: str


class PublicDistrict(BaseModel):
    id: UUID
    name: str


class PublicQrOut(BaseModel):
    kind: Literal["UNIT", "CARTON"]
    product_name: str
    serial_no: str | None = None
    registered: bool = False
    registered_on: date | None = None
    registered_mobile: str | None = None  # masked


class OtpSendIn(BaseModel):
    mobile: str = Field(pattern=MOBILE_PATTERN)


class OtpSendOut(BaseModel):
    otp_id: UUID
    expires_in: int
    resend_in: int
    # DEC-84: the OTP itself, only while registration_otp_test_mode is on (no SMS sent).
    test_code: str | None = None


class OtpVerifyIn(BaseModel):
    otp_id: UUID
    mobile: str = Field(pattern=MOBILE_PATTERN)
    code: str = Field(pattern=r"^[0-9]{6}$")


class OtpVerifyOut(BaseModel):
    session_token: str
    mobile: str  # masked
    expires_in: int


class RegisterIn(BaseModel):
    qr_token: str = Field(pattern=r"^[0-9A-HJKMNP-TV-Z]{12}$")
    session_token: str = Field(min_length=20, max_length=200)
    full_name: str = Field(min_length=2, max_length=80)
    state_code: str = Field(min_length=1, max_length=10)
    district_id: UUID
    consent: Literal[True]
    language: str = Field(pattern=r"^[a-z]{2}$")


class RegisterOut(BaseModel):
    registration_no: str
    product_name: str
    unit_serial: str
    registered_at: datetime
