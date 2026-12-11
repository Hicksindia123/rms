"""DEC-86 (2026-12-11): who receives the alerts the retired Replacement Manager used to get.

The Replacement Manager role (REPLACEMENT_MANAGER) is retired; its alerts go to the Admin
(SUPER_ADMIN) and the Replacement Executive (INWARD_VERIFIER). Rule-driven alerts get the same
recipients from public.notification_rules (migration 20261211000300); this list is for the few
alerts whose recipients are named by the publishing service.
"""

from __future__ import annotations

FORMER_RM_ALERT_ROLES: tuple[str, ...] = ("INWARD_VERIFIER", "SUPER_ADMIN")


def with_former_rm_alert_roles(*role_codes: str) -> list[str]:
    """`role_codes` plus the DEC-86 recipients, without duplicates, in a stable order."""
    out: list[str] = []
    for code in (*role_codes, *FORMER_RM_ALERT_ROLES):
        if code not in out:
            out.append(code)
    return out
