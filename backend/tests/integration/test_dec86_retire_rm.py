"""DEC-86 (2026-12-11): the Replacement Executive generates the transfer slips; the Replacement
Manager role is retired (migration 20261211000300, rms_private.retire_replacement_manager_dec86).

* The retired role is never given to a user (users service, ROLE_RETIRED); a user who still holds
  it keeps it while other fields are edited.
* Only the Executive (or Super Admin) holds transfer_slips.create; the retired role does not.
* Every alert rule that named the RM now names the Executive + Admin; none names the RM.
* The retirement deactivates (and bans) only-RM accounts and strips the role from other users.
"""

from __future__ import annotations

import uuid

from httpx import AsyncClient
from sqlalchemy import Connection, text

from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin, fetch_all
from tests.integration.test_user_admin import (
    API,
    FakeAuthAdmin,
    _h,
    _new_user,
    api,  # noqa: F401 - pytest fixture
    fake_auth,  # noqa: F401 - pytest fixture
)

RM = "REPLACEMENT_MANAGER"
EXECUTIVE = "INWARD_VERIFIER"


async def test_retired_role_is_listed_as_retired_and_never_assigned(
    api: AsyncClient,  # noqa: F811
    users: UserFactory,
    make_token: JwtFactory,
    fake_auth: FakeAuthAdmin,  # noqa: F811
) -> None:
    admin = make_token(users.create(super_admin=True))
    roles = (await api.get(f"{API}/admin/roles", headers=_h(admin))).json()
    active = {r["code"]: r["is_active"] for r in roles}
    assert active[RM] is False and active[EXECUTIVE] is True

    res = await api.post(
        f"{API}/admin/users",
        json=_new_user("rm.new@example.test", role_codes=[RM]),
        headers=_h(admin),
    )
    assert res.status_code == 422, res.text
    assert res.json()["error"]["code"] == "ROLE_RETIRED"
    assert not [c for c in fake_auth.calls if c[0] == "create_user"]

    other = users.create(roles=["ACCOUNTS"])
    add = await api.patch(
        f"{API}/admin/users/{other}", json={"role_codes": ["ACCOUNTS", RM]}, headers=_h(admin)
    )
    assert add.status_code == 422 and add.json()["error"]["code"] == "ROLE_RETIRED"

    # A legacy holder keeps the role while other fields change (no surprise data loss).
    legacy = users.create(roles=[RM, "ACCOUNTS"])
    keep = await api.patch(
        f"{API}/admin/users/{legacy}",
        json={"full_name": "Legacy Holder", "role_codes": [RM, "ACCOUNTS"]},
        headers=_h(admin),
    )
    assert keep.status_code == 200, keep.text


async def test_only_ri_generates_transfer_slips(  # DEC-92 (was the Executive, DEC-86)
    api: AsyncClient,  # noqa: F811
    users: UserFactory,
    make_token: JwtFactory,
) -> None:
    rm_only = make_token(users.create(roles=[RM]))
    res = await api.post(
        f"{API}/transfer-slips",
        json={"gs_ids": [str(uuid.uuid4())]},
        headers={**_h(rm_only), "Idempotency-Key": str(uuid.uuid4())},
    )
    assert res.status_code == 403, res.text
    assert res.json()["error"]["details"] == {"module": "transfer_slips", "action": "create"}
    assert (await api.get(f"{API}/me/journey", headers=_h(rm_only))).json()["entries"] == []

    # DEC-92: the Executive stops at the categorisation lock; the store user RI generates the slips.
    executive = make_token(users.create(roles=[EXECUTIVE]))
    journey = (await api.get(f"{API}/me/journey", headers=_h(executive))).json()
    assert "TRANSFER_SLIPS" not in [e["code"] for e in journey["entries"]]
    res = await api.post(
        f"{API}/transfer-slips",
        json={"gs_ids": [str(uuid.uuid4())]},
        headers={**_h(executive), "Idempotency-Key": str(uuid.uuid4())},
    )
    assert res.status_code == 403, res.text
    ri = make_token(users.create(roles=["ISTORE_RI"]))
    journey = (await api.get(f"{API}/me/journey", headers=_h(ri))).json()
    assert "TRANSFER_SLIPS" in [e["code"] for e in journey["entries"]]


def test_former_rm_alerts_go_to_the_executive_and_admin(db_conn: Connection) -> None:
    rules = fetch_all(
        db_conn,
        "select event_type, recipient_role_codes as roles from public.notification_rules",
    )
    assert not [r["event_type"] for r in rules if RM in r["roles"]]
    by_event = {r["event_type"]: set(r["roles"]) for r in rules}
    # DEC-92: the slip alerts go to the Intermediate Store RI (who generates the slips) instead.
    for event in (
        "CATEGORISATION_LOCKED",
        "TRANSFER_SLIP_VOIDED",
        "GS_EDIT_REQUEST_RESOLVED",
        "TRANSFER_SLIP_DISCREPANCY",
    ):
        assert {"ISTORE_RI", "SUPER_ADMIN"} <= by_event[event], event
        assert EXECUTIVE not in by_event[event], event
    assert {"ISTORE_RI", EXECUTIVE} <= by_event["LOCKED_GS_EDITED"]
    for event in (
        "STORE_ANALYSIS_SUBMITTED",
        "GS_ANALYSIS_COMPLETED",
        "GS_MANAGEMENT_APPROVED",
        "GS_NOT_ALLOWED_HOLD",
        "SALES_RETURN_HOLD",
    ):
        assert {EXECUTIVE, "SUPER_ADMIN"} <= by_event[event], event
    # Management keeps the alerts it already had.
    assert "MANAGEMENT" in by_event["TRANSFER_SLIP_DISCREPANCY"]
    # The Transfer Slip PDF is handed over by the Intermediate Store RI (DEC-92).
    sigs = fetch_all(
        db_conn,
        """select b ->> 'role' as role
             from public.print_templates t,
                  jsonb_array_elements(coalesce(t.snapshot, t.layout) -> 'signature_blocks') b
            where t.code = 'TRANSFER_SLIP' and t.status = 'PUBLISHED'""",
    )
    assert "Intermediate Store RI" in {s["role"] for s in sigs}
    assert "Replacement Executive" not in {s["role"] for s in sigs}
    assert "Replacement Manager" not in {s["role"] for s in sigs}


def test_retirement_deactivates_only_rm_accounts(db_conn: Connection, users: UserFactory) -> None:
    only_rm = users.create(roles=[RM])
    rm_and_accounts = users.create(roles=[RM, "ACCOUNTS"])
    c = as_admin(db_conn)
    c.execute(text("select rms_private.retire_replacement_manager_dec86()"))

    def state(uid: uuid.UUID) -> tuple[bool, list[str], bool]:
        row = c.execute(
            text(
                """select p.is_active,
                          coalesce(array_agg(r.code order by r.code)
                                     filter (where r.code is not null), '{}') as roles,
                          coalesce(u.banned_until > now(), false) as banned
                     from public.profiles p
                     join auth.users u on u.id = p.id
                     left join public.user_roles ur on ur.user_id = p.id
                     left join public.roles r on r.id = ur.role_id
                    where p.id = :id
                    group by p.is_active, u.banned_until"""
            ),
            {"id": uid},
        ).one()
        return row.is_active, list(row.roles), row.banned

    # Deactivated and signed out; the role row stays for history.
    assert state(only_rm) == (False, [RM], True)
    # Still active, just without the retired role.
    assert state(rm_and_accounts) == (True, ["ACCOUNTS"], False)
