"""Public Product Registration API (DEC-83): no RMS login. Every endpoint is rate-limited per
client address (§9.7); OTP sends are also capped per mobile number by the service."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request

from app.core.config import Settings, get_settings
from app.core.db import UowDep
from app.core.middleware import limiter
from app.modules.product_registration.public_service import PublicRegistrationService
from app.modules.product_registration.schemas import (
    OtpSendIn,
    OtpSendOut,
    OtpVerifyIn,
    OtpVerifyOut,
    PublicDistrict,
    PublicQrOut,
    PublicState,
    PublicTextsOut,
    RegisterIn,
    RegisterOut,
)
from app.modules.product_registration.sms import get_sender

router = APIRouter(prefix="/public/registration", tags=["public-registration"])

READ_LIMIT = "60/minute"
OTP_LIMIT = "6/minute"
VERIFY_LIMIT = "20/minute"
REGISTER_LIMIT = "30/minute"

SettingsDep = Annotated[Settings, Depends(get_settings)]


def get_service(uow: UowDep, settings: SettingsDep) -> PublicRegistrationService:
    return PublicRegistrationService(uow, settings)


ServiceDep = Annotated[PublicRegistrationService, Depends(get_service)]


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None


@router.get("/texts", response_model=PublicTextsOut)
@limiter.limit(READ_LIMIT)
def texts(
    request: Request, service: ServiceDep, lang: Annotated[str, Query(pattern=r"^[a-z]{2}$")] = "en"
) -> PublicTextsOut:
    """Page wording in the chosen language (English fills any missing text)."""
    return service.texts(lang)


@router.get("/states", response_model=list[PublicState])
@limiter.limit(READ_LIMIT)
def states(request: Request, service: ServiceDep) -> list[PublicState]:
    return service.states()


@router.get("/states/{state_code}/districts", response_model=list[PublicDistrict])
@limiter.limit(READ_LIMIT)
def districts(
    request: Request, service: ServiceDep, state_code: Annotated[str, Path(pattern=r"^[A-Z]{2,3}$")]
) -> list[PublicDistrict]:
    return service.districts(state_code)


@router.get("/qr/{token}", response_model=PublicQrOut)
@limiter.limit(READ_LIMIT)
def qr(
    request: Request,
    service: ServiceDep,
    token: Annotated[str, Path(pattern=r"^[0-9A-Za-z]{10,12}$")],
) -> PublicQrOut:
    """What a scanned code is: a unit (product, serial, already registered?) or a carton."""
    return service.qr(token)


@router.post("/otp", response_model=OtpSendOut)
@limiter.limit(OTP_LIMIT)
def send_otp(
    request: Request, payload: OtpSendIn, service: ServiceDep, settings: SettingsDep
) -> OtpSendOut:
    """Send a 6-digit OTP to the mobile number (resend wait and hourly cap per number).
    DEC-84 test mode: no SMS; the OTP comes back in `test_code` for the page to show."""
    return service.send_otp(payload.mobile, lambda: get_sender(settings), _ip(request))


@router.post("/otp/verify", response_model=OtpVerifyOut)
@limiter.limit(VERIFY_LIMIT)
def verify_otp(request: Request, payload: OtpVerifyIn, service: ServiceDep) -> OtpVerifyOut:
    """Verify the OTP → a short-lived token for registering units with this mobile."""
    return service.verify_otp(payload.otp_id, payload.mobile, payload.code)


@router.post("/register", response_model=RegisterOut, status_code=201)
@limiter.limit(REGISTER_LIMIT)
def register(request: Request, payload: RegisterIn, service: ServiceDep) -> RegisterOut:
    """Register the scanned unit for the verified mobile (each unit once)."""
    return service.register(payload, _ip(request), request.headers.get("user-agent"))
