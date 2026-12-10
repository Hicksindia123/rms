"""Product Registration — the public page (no RMS login), DEC-83.

Flow: scan a unit QR → see the product → enter name, state, district, mobile → OTP → registered.
After an OTP is verified the page holds a short-lived session (setting registration_session_minutes)
so more units can be registered with the same mobile without a new OTP.

* A unit is registered once (DB unique + trigger REG_ALREADY_REGISTERED); one mobile may register
  any number of units (user decision 2026-12-09).
* OTPs: 6 digits, stored only as SHA-256(otp id : code); expiry, attempts, resend wait and an
  hourly cap per mobile come from settings. Wrong attempts are counted even though the request
  fails (the counter commits before the error is raised).
* Answers are Roman script only (names: letters, spaces, dots), checked here and by DB CHECKs.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import uuid
from collections.abc import Callable
from datetime import timedelta
from typing import Any

import structlog

from app.core.config import Settings
from app.core.db import UnitOfWork
from app.core.errors import Conflict, DomainError, NotFound, TooManyRequests, ValidationFailed
from app.modules.product_registration import repository as repo
from app.modules.product_registration.schemas import (
    NAME_PATTERN,
    OtpSendOut,
    OtpVerifyOut,
    PublicDistrict,
    PublicLanguage,
    PublicQrOut,
    PublicState,
    PublicTextsOut,
    RegisterIn,
    RegisterOut,
)
from app.modules.product_registration.service import CARTON_TOKEN, UNIT_TOKEN, mask_mobile
from app.modules.product_registration.sms import ScreenTestSender, SmsSender

log = structlog.get_logger(__name__)

_NAME = re.compile(NAME_PATTERN)
_DEFAULT_LANG = "en"


def _sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _int_setting(session: Any, key: str, default: int) -> int:
    value = repo.get_setting(session, key)
    return int(value) if isinstance(value, int | float | str) and str(value).strip() else default


def clean_name(raw: str) -> str:
    name = " ".join(raw.split())
    if not _NAME.fullmatch(name):
        raise ValidationFailed(
            "Enter the name in English letters (A-Z), spaces and dots only", code="REG_NAME_INVALID"
        )
    return name


class PublicRegistrationService:
    def __init__(self, uow: UnitOfWork, settings: Settings) -> None:
        self._uow = uow
        self._settings = settings

    # --- page data ---------------------------------------------------------------------------
    def texts(self, lang: str) -> PublicTextsOut:
        with self._uow.transaction(None) as session:
            configured = repo.get_setting(session, "registration_languages")
            langs = (
                [str(x) for x in configured] if isinstance(configured, list) else [_DEFAULT_LANG]
            )
            chosen = lang if lang in langs else _DEFAULT_LANG
            base = repo.texts(session, _DEFAULT_LANG)
            texts = {**base, **repo.texts(session, chosen)} if chosen != _DEFAULT_LANG else base
            names = repo.language_names(session, langs)
            company = repo.get_setting(session, "company_name")
        return PublicTextsOut(
            lang=chosen,
            languages=[PublicLanguage(code=code, name=names.get(code, code)) for code in langs],
            company_name=str(company) if isinstance(company, str) else "",
            texts=texts,
        )

    def states(self) -> list[PublicState]:
        with self._uow.transaction(None) as session:
            return [PublicState.model_validate(r) for r in repo.states(session)]

    def districts(self, state_code: str) -> list[PublicDistrict]:
        with self._uow.transaction(None) as session:
            return [
                PublicDistrict.model_validate(r)
                for r in repo.districts_for_state(session, state_code)
            ]

    def qr(self, token: str) -> PublicQrOut:
        code = token.strip().upper()
        with self._uow.transaction(None) as session:
            if CARTON_TOKEN.fullmatch(code):
                carton = repo.carton_by(session, token=code)
                if carton is not None and carton["status"] == "ACTIVE":
                    return PublicQrOut(kind="CARTON", product_name=carton["product_name"])
            elif UNIT_TOKEN.fullmatch(code):
                unit = repo.unit_by(session, token=code)
                if unit is not None and unit["status"] != "VOID":
                    reg = (
                        repo.registration_for_unit(session, unit["id"])
                        if unit["status"] == "REGISTERED"
                        else None
                    )
                    return PublicQrOut(
                        kind="UNIT",
                        product_name=unit["product_name"],
                        serial_no=unit["serial_no"],
                        registered=reg is not None,
                        registered_on=reg["registered_at"].date() if reg else None,
                        registered_mobile=mask_mobile(reg["mobile"]) if reg else None,
                    )
        raise NotFound("This QR code is not valid", code="QR_CODE_NOT_FOUND")

    # --- OTP ---------------------------------------------------------------------------------
    def send_otp(
        self, mobile: str, sms_sender: Callable[[], SmsSender], client_ip: str | None
    ) -> OtpSendOut:
        """`sms_sender` is resolved only when the DEC-84 test mode is off (it raises 503 while no
        SMS gateway is configured)."""
        with self._uow.transaction(None) as session:
            repo.lock_mobile(session, mobile)
            test_mode = repo.get_setting(session, "registration_otp_test_mode") is True
            sender: SmsSender = ScreenTestSender() if test_mode else sms_sender()
            ttl = _int_setting(session, "registration_otp_ttl_seconds", 300)
            resend = _int_setting(session, "registration_otp_resend_seconds", 30)
            per_hour = _int_setting(session, "registration_otp_max_per_hour", 5)
            attempts = _int_setting(session, "registration_otp_max_attempts", 5)
            now = repo.db_now(session)
            last = repo.latest_otp_at(session, mobile)
            if last is not None and (now - last).total_seconds() < resend:
                wait = int(resend - (now - last).total_seconds()) + 1
                raise TooManyRequests(
                    "Please wait before requesting another OTP",
                    code="OTP_RESEND_WAIT",
                    details={"retry_after": wait},
                )
            if repo.otps_since(session, mobile, now - timedelta(hours=1)) >= per_hour:
                raise TooManyRequests(
                    "Too many OTPs for this mobile number; try again later", code="OTP_HOURLY_LIMIT"
                )
            otp_id = uuid.uuid4()
            code = f"{secrets.randbelow(1_000_000):06d}"
            repo.insert_otp(
                session,
                {
                    "id": otp_id,
                    "mobile": mobile,
                    "code_hash": _sha(f"{otp_id}:{code}"),
                    "expires_at": now + timedelta(seconds=ttl),
                    "max_attempts": attempts,
                    "channel": sender.channel,
                    "client_ip": (client_ip or "")[:64] or None,
                },
            )
            # Sent inside the transaction: if the gateway fails, no OTP row remains.
            sender.send_otp(mobile, code, max(1, ttl // 60))
        log.info("registration_otp_sent", mobile_tail=mobile[-4:], channel=sender.channel)
        return OtpSendOut(
            otp_id=otp_id,
            expires_in=ttl,
            resend_in=resend,
            # DEC-84: shown on the page instead of an SMS while the test mode is on.
            test_code=code if test_mode else None,
        )

    def verify_otp(self, otp_id: uuid.UUID, mobile: str, code: str) -> OtpVerifyOut:
        failure: DomainError | None = None
        result: OtpVerifyOut | None = None
        with self._uow.transaction(None) as session:
            otp = repo.get_otp(session, otp_id)
            if otp is None or otp["mobile"] != mobile:
                raise ValidationFailed(
                    "This OTP request is not valid; request a new OTP", code="OTP_INVALID"
                )
            if otp["verified_at"] is not None:
                raise Conflict("This OTP is already used; request a new OTP", code="OTP_USED")
            if otp["expires_at"] <= otp["db_now"]:
                raise ValidationFailed("This OTP has expired", code="OTP_EXPIRED")
            if otp["attempts"] >= otp["max_attempts"]:
                raise TooManyRequests(
                    "Too many wrong attempts; request a new OTP", code="OTP_BLOCKED"
                )
            ok = hmac.compare_digest(otp["code_hash"], _sha(f"{otp_id}:{code}"))
            repo.add_otp_attempt(session, otp_id, verified=ok)
            if ok:
                minutes = _int_setting(session, "registration_session_minutes", 30)
                token = secrets.token_urlsafe(32)
                repo.insert_session(
                    session, _sha(token), mobile, otp_id, otp["db_now"] + timedelta(minutes=minutes)
                )
                result = OtpVerifyOut(
                    session_token=token, mobile=mask_mobile(mobile), expires_in=minutes * 60
                )
            else:
                left = otp["max_attempts"] - otp["attempts"] - 1
                failure = (
                    TooManyRequests(
                        "Too many wrong attempts; request a new OTP", code="OTP_BLOCKED"
                    )
                    if left <= 0
                    else ValidationFailed(
                        "Wrong OTP", code="OTP_WRONG", details={"attempts_left": left}
                    )
                )
        # The attempt counter is committed before a wrong OTP is reported.
        if failure is not None:
            log.info("registration_otp_wrong", mobile_tail=mobile[-4:])
            raise failure
        assert result is not None  # noqa: S101
        log.info("registration_otp_verified", mobile_tail=mobile[-4:])
        return result

    # --- registration ------------------------------------------------------------------------
    def register(
        self, payload: RegisterIn, client_ip: str | None, user_agent: str | None
    ) -> RegisterOut:
        full_name = clean_name(payload.full_name)
        with self._uow.transaction(None) as session:
            mobile = repo.session_mobile(session, _sha(payload.session_token))
            if mobile is None:
                raise ValidationFailed(
                    "Your mobile verification has expired; verify again with an OTP",
                    code="REG_SESSION_EXPIRED",
                )
            unit = repo.unit_by(session, token=payload.qr_token, for_update=True)
            if unit is None or unit["status"] == "VOID":
                raise NotFound("This QR code is not valid", code="QR_CODE_NOT_FOUND")
            if unit["status"] == "REGISTERED":
                raise Conflict("This product is already registered", code="REG_ALREADY_REGISTERED")
            state = repo.state_by_code(session, payload.state_code)
            district = repo.district(session, payload.district_id)
            if state is None:
                raise ValidationFailed("Select your state", code="REG_STATE_INVALID")
            if district is None or not district["is_active"] or district["state_id"] != state["id"]:
                raise ValidationFailed(
                    "Select a district of the chosen state", code="REG_DISTRICT_INVALID"
                )
            customer_id = repo.upsert_customer(
                session,
                mobile=mobile,
                full_name=full_name,
                state_id=state["id"],
                district_id=district["id"],
            )
            dispatch = repo.active_dispatch_for_carton(session, unit["carton_id"])
            consent = repo.get_setting(session, "registration_consent_version")
            row = repo.insert_registration(
                session,
                {
                    "registration_no": repo.next_number(session, "PRODUCT_REGISTRATION"),
                    "unit_id": unit["id"],
                    "carton_id": unit["carton_id"],
                    "batch_id": unit["batch_id"],
                    "product_id": unit["product_id"],
                    "product_code": unit["product_code"],
                    "product_name": unit["product_name"],
                    "unit_serial": unit["serial_no"],
                    "carton_serial": unit["carton_serial"],
                    "customer_id": customer_id,
                    "full_name": full_name,
                    "mobile": mobile,
                    "state_id": state["id"],
                    "state_name": state["name"],
                    "district_id": district["id"],
                    "district_name": district["name"],
                    "dispatch_id": dispatch["dispatch_id"] if dispatch else None,
                    "party_id": dispatch["party_id"] if dispatch else None,
                    "party_name": dispatch["party_name"] if dispatch else None,
                    "language": payload.language,
                    "consent_version": str(consent) if consent else "unversioned",
                    "client_ip": (client_ip or "")[:64] or None,
                    "user_agent": (user_agent or "")[:300] or None,
                },
            )
        log.info(
            "product_registered", registration_no=row["registration_no"], unit=row["unit_serial"]
        )
        return RegisterOut.model_validate(row)
