"""OTP delivery for the public Product Registration page (DEC-83).

Every business SMS to an Indian number needs DLT registration (TRAI), whichever gateway sends
it; Hicks picks the gateway. Until then `SMS_PROVIDER=none` makes OTP requests fail with a clear
503, and `SMS_PROVIDER=log` (local / test only, enforced in Settings) writes the OTP to the API
log so the flow can be used end to end on a developer machine. A gateway adapter implements
`SmsSender` and is selected here.
"""

from __future__ import annotations

from typing import Protocol

import structlog

from app.core.config import Settings
from app.core.errors import ServiceUnavailable

log = structlog.get_logger(__name__)


class SmsSender(Protocol):
    channel: str

    def send_otp(self, mobile: str, code: str, ttl_minutes: int) -> None: ...


class LogSender:
    """Local / test only: the OTP goes to the API log (never to a phone)."""

    channel = "LOG"

    def send_otp(self, mobile: str, code: str, ttl_minutes: int) -> None:
        log.warning(
            "registration_otp_logged_not_sent",
            mobile_tail=mobile[-4:],
            otp=code,
            ttl_minutes=ttl_minutes,
        )


def get_sender(settings: Settings) -> SmsSender:
    if settings.sms_provider == "log":
        return LogSender()
    raise ServiceUnavailable(
        "OTP SMS is not configured on this server", code="OTP_SMS_NOT_CONFIGURED"
    )
