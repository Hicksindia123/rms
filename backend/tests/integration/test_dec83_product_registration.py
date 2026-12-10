# ruff: noqa: E501  (literal SQL in the DB-guard and fixture queries)
"""DEC-83 (user request 2026-12-09): Product Registration.

* Pack sizes: screen edit, Excel template download, upload check (dry run) and all-or-nothing apply.
* QR batch: N cartons x pack size units, serials in series, every code unique and random;
  idempotent; refused when the pack size changed since the admin saw it.
* Labels (PDF) and the vendor CSV; lookup by link, code or serial.
* Carton dispatch: a carton is in one active dispatch; unit codes and void cartons are refused;
  cancel frees the cartons; a batch with dispatched cartons cannot be voided.
* Public page: texts per language, states / districts, QR status, OTP (wrong attempts counted,
  resend wait), registration once per unit, Roman-script names, district must match the state,
  the distributor of the carton is stored.
* Internal views: masked mobiles without export permission, summaries, audited CSV export.
* DB guards (QR_* / REG_*) reject the forbidden actions even without the API.
"""

from __future__ import annotations

import base64
import io
import re
import secrets
import string
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from app.core.middleware import limiter
from app.modules.product_registration import public_router
from tests.conftest import JwtFactory
from tests.integration.conftest import UserFactory, as_admin
from tests.integration.test_gate_inward import _auth

QR = "/api/v1/qr"
REG = "/api/v1/product-registrations"
PUB = "/api/v1/public/registration"
TOKEN12 = re.compile(r"^[0-9A-HJKMNP-TV-Z]{12}$")
TOKEN10 = re.compile(r"^[0-9A-HJKMNP-TV-Z]{10}$")


def key() -> str:
    return f"test-{uuid.uuid4()}"


class CapturingSender:
    channel = "LOG"

    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    def send_otp(self, mobile: str, code: str, ttl_minutes: int) -> None:
        self.sent.append((mobile, code))


def _otp_test_mode(db_conn: Connection, on: bool) -> None:
    """DEC-84 setting (seeded ON until DLT): OFF hands OTP delivery to the SMS sender."""
    as_admin(db_conn).execute(
        text(
            "update public.system_settings set value = to_jsonb(cast(:on as boolean)) "
            "where key = 'registration_otp_test_mode'"
        ),
        {"on": on},
    )


@pytest.fixture
def sms(monkeypatch: pytest.MonkeyPatch, db_conn: Connection) -> CapturingSender:
    _otp_test_mode(db_conn, False)
    sender = CapturingSender()
    monkeypatch.setattr(public_router, "get_sender", lambda _settings: sender)
    return sender


@pytest.fixture
def no_rate_limit(client: AsyncClient) -> Iterator[None]:
    previous = limiter.enabled
    limiter.enabled = False
    yield
    limiter.enabled = previous


@pytest.fixture
def admin(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(roles=["PRODUCT_REG_ADMIN"], full_name="Priya Product"))


@pytest.fixture
def viewer(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(roles=["MANAGEMENT_VIEWER"], full_name="Mona Viewer"))


@pytest.fixture
def outsider(users: UserFactory, make_token: JwtFactory) -> str:
    return make_token(users.create(roles=["GATE_INWARD"], full_name="Gary Gate"))


def _product(db_conn: Connection) -> dict[str, Any]:
    row = (
        as_admin(db_conn)
        .execute(
            text(
                "select id::text as id, code, name from public.products where is_active "
                "order by code limit 1"
            )
        )
        .mappings()
        .one()
    )
    return dict(row)


def _party(db_conn: Connection, n: int = 0) -> str:
    return str(
        as_admin(db_conn)
        .execute(
            text(
                "select id::text from public.parties where is_active order by code offset :n limit 1"
            ),
            {"n": n},
        )
        .scalar_one()
    )


def _district(db_conn: Connection, state_code: str) -> str:
    return str(
        as_admin(db_conn)
        .execute(
            text(
                "select d.id::text from public.districts d join public.states s on s.id = d.state_id "
                "where s.code = :c order by d.name limit 1"
            ),
            {"c": state_code},
        )
        .scalar_one()
    )


async def _batch(
    client: AsyncClient, token: str, product_id: str, cartons: int = 2, upc: int = 4
) -> Any:
    r = await client.put(
        f"{QR}/pack-sizes/{product_id}", json={"units_per_carton": upc}, headers=_auth(token)
    )
    assert r.status_code == 200, r.text
    r = await client.post(
        f"{QR}/batches",
        json={"product_id": product_id, "cartons": cartons, "units_per_carton": upc},
        headers=_auth(token, key()),
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _cartons(client: AsyncClient, token: str, batch_id: str) -> list[dict[str, Any]]:
    r = await client.get(f"{QR}/batches/{batch_id}/cartons", headers=_auth(token))
    assert r.status_code == 200, r.text
    return list(r.json())


def _unit_tokens(db_conn: Connection, batch_id: str) -> list[str]:
    rows = as_admin(db_conn).execute(
        text("select token from public.qr_units where batch_id = :b order by serial_no"),
        {"b": batch_id},
    )
    return [r[0] for r in rows]


# --- pack sizes ------------------------------------------------------------------------------
async def test_pack_sizes_template_and_import(
    client: AsyncClient, admin: str, db_conn: Connection
) -> None:
    product = _product(db_conn)
    r = await client.get(f"{QR}/pack-sizes/template", headers=_auth(admin))
    assert r.status_code == 200
    wb = load_workbook(io.BytesIO(r.content))
    ws = wb["Pack Sizes"]
    assert [c.value for c in ws[1]] == [
        "Product Code",
        "Product Name",
        "Category",
        "Units per Carton",
    ]
    codes = {row[0].value for row in ws.iter_rows(min_row=2)}
    assert product["code"] in codes

    csv_text = (
        "Product Code,Units per Carton\n"
        f"{product['code']},250\n"
        "NO-SUCH-CODE,10\n"
        f"{product['code']},12\n"
    )
    body = {
        "file_name": "sizes.csv",
        "content_base64": base64.b64encode(csv_text.encode()).decode(),
    }
    r = await client.post(
        f"{QR}/pack-sizes/import", json={**body, "dry_run": False}, headers=_auth(admin)
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["applied"] is False  # errors → nothing applied
    assert {e["message"] for e in out["errors"]} == {"Unknown product code", "Duplicate of row 2"}

    good = f"Product Code,Units per Carton\n{product['code']},250\n"
    body = {"file_name": "sizes.csv", "content_base64": base64.b64encode(good.encode()).decode()}
    r = await client.post(
        f"{QR}/pack-sizes/import", json={**body, "dry_run": True}, headers=_auth(admin)
    )
    assert r.json()["to_change"] == 1 and r.json()["applied"] is False
    r = await client.post(
        f"{QR}/pack-sizes/import", json={**body, "dry_run": False}, headers=_auth(admin)
    )
    assert r.json()["applied"] is True
    r = await client.get(f"{QR}/pack-sizes", params={"q": product["code"]}, headers=_auth(admin))
    assert any(
        i["units_per_carton"] == 250
        for i in r.json()["items"]
        if i["product_code"] == product["code"]
    )


# --- batches, labels, lookup -----------------------------------------------------------------
async def test_batch_generation_series_and_labels(
    client: AsyncClient, admin: str, db_conn: Connection
) -> None:
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=3, upc=4)
    assert batch["carton_count"] == 3 and batch["unit_count"] == 12
    cartons = await _cartons(client, admin, batch["id"])
    serials = [c["serial_no"] for c in cartons]
    assert serials[0] == batch["first_carton_serial"] and serials[-1] == batch["last_carton_serial"]
    nums = [int(re.sub(r"\D", "", s)) for s in serials]
    assert nums == list(range(nums[0], nums[0] + 3))  # in series
    assert all(
        TOKEN10.fullmatch(c["token"]) and c["url"].endswith(f"/?r={c['token']}") for c in cartons
    )
    units = (
        as_admin(db_conn)
        .execute(
            text(
                "select serial_no, token from public.qr_units where batch_id = :b order by serial_no"
            ),
            {"b": batch["id"]},
        )
        .all()
    )
    assert len(units) == 12 and len({u.token for u in units}) == 12
    assert units[0].serial_no == f"{serials[0]}-0001" and units[3].serial_no == f"{serials[0]}-0004"
    assert all(TOKEN12.fullmatch(u.token) for u in units)

    # Pack size changed since the admin saw it → refused; too large → refused.
    r = await client.post(
        f"{QR}/batches",
        json={"product_id": product["id"], "cartons": 1, "units_per_carton": 5},
        headers=_auth(admin, key()),
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "QR_PACK_SIZE_CHANGED"
    r = await client.post(
        f"{QR}/batches",
        json={"product_id": product["id"], "cartons": 501, "units_per_carton": 4},
        headers=_auth(admin, key()),
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "QR_BATCH_TOO_LARGE"

    # Idempotent replay returns the same batch.
    k = key()
    body = {"product_id": product["id"], "cartons": 1, "units_per_carton": 4}
    first = await client.post(f"{QR}/batches", json=body, headers=_auth(admin, k))
    again = await client.post(f"{QR}/batches", json=body, headers=_auth(admin, k))
    assert first.json()["id"] == again.json()["id"]

    pdf = await client.get(f"{QR}/batches/{batch['id']}/labels/units", headers=_auth(admin))
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    pdf = await client.get(
        f"{QR}/batches/{batch['id']}/labels/units",
        params={"carton_from": 2, "carton_to": 2},
        headers=_auth(admin),
    )
    assert pdf.status_code == 200 and "cartons-2-2" in pdf.headers["content-disposition"]
    pdf = await client.get(f"{QR}/batches/{batch['id']}/labels/cartons", headers=_auth(admin))
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    csv_resp = await client.get(f"{QR}/batches/{batch['id']}/codes.csv", headers=_auth(admin))
    lines = csv_resp.content.decode("utf-8-sig").strip().splitlines()
    assert len(lines) == 1 + 3 + 12
    assert lines[1].startswith("CARTON,") and lines[2].startswith("UNIT,")
    printed = (
        as_admin(db_conn)
        .execute(
            text(
                "select count(*) from public.audit_log where table_name = 'public.qr_batches' and action = 'PRINT' and row_id = :b"
            ),
            {"b": batch["id"]},
        )
        .scalar_one()
    )
    assert printed == 4

    # Lookup by link, by code and by serial.
    unit_token = units[5].token
    for code in (
        f"https://hicks.example/?r={unit_token}",
        f"https://hicks.example/r/{unit_token}",  # labels printed before DEC-84
        unit_token,
        units[5].serial_no.lower(),
    ):
        r = await client.get(f"{QR}/lookup", params={"code": code}, headers=_auth(admin))
        assert r.status_code == 200, r.text
        assert r.json()["kind"] == "UNIT" and r.json()["serial_no"] == units[5].serial_no
    r = await client.get(f"{QR}/lookup", params={"code": serials[1]}, headers=_auth(admin))
    assert r.json()["kind"] == "CARTON" and r.json()["unit_count"] == 4
    r = await client.get(f"{QR}/lookup", params={"code": "C9999999"}, headers=_auth(admin))
    assert r.status_code == 404


async def test_permissions(
    client: AsyncClient, outsider: str, viewer: str, db_conn: Connection
) -> None:
    product = _product(db_conn)
    assert (await client.get(f"{QR}/batches", headers=_auth(outsider))).status_code == 403
    r = await client.post(
        f"{QR}/batches",
        json={"product_id": product["id"], "cartons": 1, "units_per_carton": 1},
        headers=_auth(viewer, key()),
    )
    assert r.status_code == 403
    assert (await client.get(REG, headers=_auth(viewer))).status_code == 200
    assert (await client.get(f"{REG}/export.csv", headers=_auth(viewer))).status_code == 403


# --- dispatch --------------------------------------------------------------------------------
async def test_dispatch_rules(client: AsyncClient, admin: str, db_conn: Connection) -> None:
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=3, upc=2)
    cartons = await _cartons(client, admin, batch["id"])
    party = _party(db_conn)
    unit_token = _unit_tokens(db_conn, batch["id"])[0]

    r = await client.post(
        f"{QR}/dispatches/check",
        json={"codes": [cartons[0]["url"], cartons[0]["serial_no"], unit_token, "C9999999"]},
        headers=_auth(admin),
    )
    problems = [row["problem"] for row in r.json()]
    assert problems == [
        None,
        "Listed twice",
        "This is a unit QR code, not a carton",
        "Unknown carton",
    ]

    body = {
        "party_id": party,
        "doc_type_code": "TAX_INVOICE",
        "doc_no": "INV-1001",
        "doc_date": "2026-12-09",
        "cartons": [cartons[0]["serial_no"], cartons[1]["token"]],
    }
    r = await client.post(f"{QR}/dispatches", json=body, headers=_auth(admin, key()))
    assert r.status_code == 201, r.text
    dispatch = r.json()
    assert dispatch["carton_count"] == 2 and dispatch["unit_count"] == 4
    assert dispatch["doc_type_label"] == "Tax Invoice"

    # Same carton again → refused, nothing written.
    r = await client.post(
        f"{QR}/dispatches",
        json={**body, "cartons": [cartons[1]["serial_no"], cartons[2]["serial_no"]]},
        headers=_auth(admin, key()),
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "QR_CARTONS_INVALID"
    r = await client.post(
        f"{QR}/dispatches", json={**body, "doc_type_code": "NOPE"}, headers=_auth(admin, key())
    )
    assert r.json()["error"]["code"] == "QR_DOC_TYPE_INVALID"

    # A batch with dispatched cartons cannot be voided.
    r = await client.post(
        f"{QR}/batches/{batch['id']}/void", json={"reason": "misprint"}, headers=_auth(admin)
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "QR_VOID_BLOCKED"

    # Cancel frees the cartons; they can be dispatched again.
    r = await client.post(
        f"{QR}/dispatches/{dispatch['id']}/cancel",
        json={"reason": "wrong party"},
        headers=_auth(admin),
    )
    assert r.status_code == 200 and r.json()["status"] == "CANCELLED"
    r = await client.post(
        f"{QR}/dispatches",
        json={**body, "party_id": _party(db_conn, 1)},
        headers=_auth(admin, key()),
    )
    assert r.status_code == 201, r.text
    r = await client.get(
        f"{QR}/dispatches", params={"q": cartons[0]["serial_no"]}, headers=_auth(admin)
    )
    assert r.json()["total"] == 2


async def test_void_batch(client: AsyncClient, admin: str, db_conn: Connection) -> None:
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=1, upc=2)
    r = await client.post(
        f"{QR}/batches/{batch['id']}/void", json={"reason": "misprint"}, headers=_auth(admin)
    )
    assert r.status_code == 200 and r.json()["status"] == "VOID"
    token = _unit_tokens(db_conn, batch["id"])[0]
    r = await client.get(f"{PUB}/qr/{token}")
    assert r.status_code == 404
    r = await client.get(f"{QR}/batches/{batch['id']}/labels/units", headers=_auth(admin))
    assert r.status_code == 409


# --- public registration ---------------------------------------------------------------------
async def _verified(client: AsyncClient, sms: CapturingSender, mobile: str) -> str:
    r = await client.post(f"{PUB}/otp", json={"mobile": mobile})
    assert r.status_code == 200, r.text
    otp_id = r.json()["otp_id"]
    code = sms.sent[-1][1]
    r = await client.post(
        f"{PUB}/otp/verify", json={"otp_id": otp_id, "mobile": mobile, "code": code}
    )
    assert r.status_code == 200, r.text
    return str(r.json()["session_token"])


async def test_public_page_data(client: AsyncClient, no_rate_limit: None) -> None:
    r = await client.get(f"{PUB}/texts", params={"lang": "ta"})
    body = r.json()
    assert body["lang"] == "ta" and body["texts"]["form.state"] == "மாநிலம்"
    assert [lang["code"] for lang in body["languages"]] == ["en", "hi", "ta", "te", "kn", "ml"]
    assert body["company_name"]
    r = await client.get(f"{PUB}/texts", params={"lang": "fr"})
    assert r.json()["lang"] == "en"
    states = (await client.get(f"{PUB}/states")).json()
    assert len(states) == 36
    districts = (await client.get(f"{PUB}/states/KA/districts")).json()
    assert any(d["name"] == "Bengaluru Urban" for d in districts)
    r = await client.get(f"{PUB}/qr/ABCDEFGHJKMN")
    assert r.status_code == 404 and r.json()["error"]["code"] == "QR_CODE_NOT_FOUND"


async def test_public_registration_flow(
    client: AsyncClient,
    admin: str,
    viewer: str,
    db_conn: Connection,
    sms: CapturingSender,
    no_rate_limit: None,
) -> None:
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=2, upc=3)
    cartons = await _cartons(client, admin, batch["id"])
    party = _party(db_conn)
    r = await client.post(
        f"{QR}/dispatches",
        json={
            "party_id": party,
            "doc_type_code": "DELIVERY_CHALLAN",
            "doc_no": "DC-77",
            "doc_date": "2026-12-09",
            "cartons": [cartons[0]["serial_no"]],
        },
        headers=_auth(admin, key()),
    )
    assert r.status_code == 201, r.text
    tokens = _unit_tokens(db_conn, batch["id"])
    district = _district(db_conn, "TN")

    r = await client.get(f"{PUB}/qr/{cartons[0]['token']}")
    assert r.json()["kind"] == "CARTON"
    r = await client.get(f"{PUB}/qr/{tokens[0]}")
    assert r.json() == {
        "kind": "UNIT",
        "product_name": product["name"],
        "serial_no": f"{cartons[0]['serial_no']}-0001",
        "registered": False,
        "registered_on": None,
        "registered_mobile": None,
    }

    # OTP: resend wait; wrong code counted; right code → session.
    # Unique per run: other registrations may already exist in the local database.
    letters = "".join(secrets.choice(string.ascii_lowercase) for _ in range(8))
    first = f"Ravi{letters}"
    mobile = f"9{100_000_000 + secrets.randbelow(900_000_000)}"
    masked = f"{mobile[:2]}*****{mobile[-3:]}"
    r = await client.post(f"{PUB}/otp", json={"mobile": mobile})
    otp_id = r.json()["otp_id"]
    r = await client.post(f"{PUB}/otp", json={"mobile": mobile})
    assert r.status_code == 429 and r.json()["error"]["code"] == "OTP_RESEND_WAIT"
    wrong = "000000" if sms.sent[-1][1] != "000000" else "111111"
    r = await client.post(
        f"{PUB}/otp/verify", json={"otp_id": otp_id, "mobile": mobile, "code": wrong}
    )
    assert r.status_code == 422 and r.json()["error"]["details"]["attempts_left"] == 4
    attempts = (
        as_admin(db_conn)
        .execute(text("select attempts from public.registration_otps where id = :i"), {"i": otp_id})
        .scalar_one()
    )
    assert attempts == 1
    r = await client.post(
        f"{PUB}/otp/verify", json={"otp_id": otp_id, "mobile": mobile, "code": sms.sent[-1][1]}
    )
    session = r.json()["session_token"]
    r = await client.post(
        f"{PUB}/otp/verify", json={"otp_id": otp_id, "mobile": mobile, "code": sms.sent[-1][1]}
    )
    assert r.json()["error"]["code"] == "OTP_USED"

    reg = {
        "qr_token": tokens[0],
        "session_token": session,
        "full_name": f"  {first}  Kumar ",
        "state_code": "TN",
        "district_id": district,
        "consent": True,
        "language": "ta",
    }
    r = await client.post(f"{PUB}/register", json={**reg, "full_name": "रवि कुमार"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "REG_NAME_INVALID"
    r = await client.post(f"{PUB}/register", json={**reg, "state_code": "KA"})
    assert r.json()["error"]["code"] == "REG_DISTRICT_INVALID"
    r = await client.post(f"{PUB}/register", json={**reg, "consent": False})
    assert r.status_code == 422
    r = await client.post(f"{PUB}/register", json={**reg, "session_token": "x" * 43})
    assert r.json()["error"]["code"] == "REG_SESSION_EXPIRED"

    r = await client.post(f"{PUB}/register", json=reg)
    assert r.status_code == 201, r.text
    assert r.json()["registration_no"].startswith("PR/")
    r = await client.post(f"{PUB}/register", json=reg)
    assert r.status_code == 409 and r.json()["error"]["code"] == "REG_ALREADY_REGISTERED"
    # Same mobile, another unit (not dispatched) with the same session.
    r = await client.post(f"{PUB}/register", json={**reg, "qr_token": tokens[4]})
    assert r.status_code == 201, r.text

    r = await client.get(f"{PUB}/qr/{tokens[0]}")
    assert r.json()["registered"] is True and r.json()["registered_mobile"] == masked

    stored = (
        as_admin(db_conn)
        .execute(
            text(
                "select full_name, party_id::text, language from public.product_registrations "
                "where unit_serial = :s"
            ),
            {"s": f"{cartons[0]['serial_no']}-0001"},
        )
        .one()
    )
    assert (
        stored.full_name == f"{first} Kumar"
        and stored.party_id == party
        and stored.language == "ta"
    )

    # Internal views: viewer sees masked mobiles; the admin sees them in full and can export.
    r = await client.get(REG, params={"q": first}, headers=_auth(viewer))
    assert r.json()["total"] == 2 and r.json()["items"][0]["mobile"] == masked
    r = await client.get(REG, params={"q": mobile}, headers=_auth(admin))
    assert r.json()["items"][0]["mobile"] == mobile
    r = await client.get(f"{REG}/customers", params={"q": first}, headers=_auth(admin))
    assert r.json()["items"][0]["registrations"] == 2
    r = await client.get(
        f"{REG}/summary", params={"group": "distributor", "q": first}, headers=_auth(admin)
    )
    labels = {row["label"]: row["registrations"] for row in r.json()}
    assert labels["Not dispatched through RMS"] == 1 and sum(labels.values()) == 2
    r = await client.get(
        f"{REG}/summary", params={"group": "state", "q": first}, headers=_auth(admin)
    )
    assert r.json()[0]["label"] == "Tamil Nadu" and r.json()[0]["customers"] == 1
    r = await client.get(f"{REG}/export.csv", params={"q": first}, headers=_auth(admin))
    assert r.status_code == 200 and mobile in r.text and r.text.count("\n") == 3
    audited = (
        as_admin(db_conn)
        .execute(
            text(
                "select count(*) from public.audit_log where table_name = 'public.product_registrations' and action = 'ACCESS'"
            )
        )
        .scalar_one()
    )
    assert audited >= 1
    r = await client.get(f"{REG}/overview", headers=_auth(admin))
    assert r.json()["registrations"] >= 2

    # A registered unit's batch cannot be voided; the registration keeps its distributor.
    r = await client.post(
        f"{QR}/batches/{batch['id']}/void", json={"reason": "misprint"}, headers=_auth(admin)
    )
    assert r.status_code == 409


async def test_sms_not_configured(
    client: AsyncClient, db_conn: Connection, no_rate_limit: None
) -> None:
    _otp_test_mode(db_conn, False)
    r = await client.post(f"{PUB}/otp", json={"mobile": "9123456780"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "OTP_SMS_NOT_CONFIGURED"


async def test_otp_test_mode_shows_code_without_sms(
    client: AsyncClient,
    admin: str,
    db_conn: Connection,
    monkeypatch: pytest.MonkeyPatch,
    no_rate_limit: None,
) -> None:
    """DEC-84: with the test mode ON (the seeded default) no SMS sender is used even though none
    is configured; the OTP comes back in test_code, is stored as SCREEN_TEST and still has to be
    verified (a wrong code is refused) before a unit can be registered."""
    as_admin(db_conn).execute(
        text(
            "select 1 from public.system_settings where key = 'registration_otp_test_mode' and value = 'true'::jsonb"
        )
    ).one()

    def no_sms(_settings: object) -> CapturingSender:
        raise AssertionError("the SMS sender must not be used in OTP test mode")

    monkeypatch.setattr(public_router, "get_sender", no_sms)
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=1, upc=2)
    token = _unit_tokens(db_conn, batch["id"])[0]
    mobile = "9" + "".join(secrets.choice(string.digits) for _ in range(9))

    r = await client.post(f"{PUB}/otp", json={"mobile": mobile})
    assert r.status_code == 200, r.text
    sent = r.json()
    assert re.fullmatch(r"\d{6}", sent["test_code"])
    channel = (
        as_admin(db_conn)
        .execute(
            text("select channel from public.registration_otps where id = :id"),
            {"id": sent["otp_id"]},
        )
        .scalar_one()
    )
    assert channel == "SCREEN_TEST"

    wrong = "000000" if sent["test_code"] != "000000" else "111111"
    r = await client.post(
        f"{PUB}/otp/verify", json={"otp_id": sent["otp_id"], "mobile": mobile, "code": wrong}
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "OTP_WRONG"
    r = await client.post(
        f"{PUB}/otp/verify",
        json={"otp_id": sent["otp_id"], "mobile": mobile, "code": sent["test_code"]},
    )
    assert r.status_code == 200, r.text
    r = await client.post(
        f"{PUB}/register",
        json={
            "qr_token": token,
            "session_token": r.json()["session_token"],
            "full_name": "Test Mode Buyer",
            "state_code": "TN",
            "district_id": _district(db_conn, "TN"),
            "consent": True,
            "language": "en",
        },
    )
    assert r.status_code == 201, r.text
    assert (await client.get(f"{PUB}/qr/{token}")).json()["registered"] is True


# --- DB guards (no API) ----------------------------------------------------------------------
async def test_db_guards(client: AsyncClient, admin: str, db_conn: Connection) -> None:
    product = _product(db_conn)
    batch = await _batch(client, admin, product["id"], cartons=2, upc=2)
    c = as_admin(db_conn)
    carton_ids = [
        r[0]
        for r in c.execute(
            text("select id from public.qr_cartons where batch_id = :b order by carton_no"),
            {"b": batch["id"]},
        )
    ]

    def rejects(sql: str, params: dict[str, Any], code: str) -> None:
        nested = c.begin_nested()
        with pytest.raises(DBAPIError, match=code):
            c.execute(text(sql), params)
        nested.rollback()

    rejects(
        "update public.qr_units set token = 'AAAAAAAAAAAA' where batch_id = :b",
        {"b": batch["id"]},
        "QR_IMMUTABLE",
    )
    rejects("delete from public.qr_cartons where batch_id = :b", {"b": batch["id"]}, "QR_IMMUTABLE")
    rejects(
        "update public.qr_units set status = 'REGISTERED' where batch_id = :b",
        {"b": batch["id"]},
        "QR_STATUS_FINAL",
    )
    rejects(
        "update public.qr_batches set units_per_carton = 9 where id = :b",
        {"b": batch["id"]},
        "QR_IMMUTABLE",
    )

    party = _party(db_conn)
    dispatch_id = c.execute(
        text(
            """insert into public.qr_dispatches (dispatch_no, party_id, party_code, party_name, doc_type_code,
                 doc_type_label, doc_no, doc_date, carton_count)
               select 'TEST-D1', p.id, p.code, p.name, 'TAX_INVOICE', 'Tax Invoice', 'X1', current_date, 1
                 from public.parties p where p.id = :p returning id"""
        ),
        {"p": party},
    ).scalar_one()
    c.execute(
        text("insert into public.qr_dispatch_cartons (dispatch_id, carton_id) values (:d, :c)"),
        {"d": dispatch_id, "c": carton_ids[0]},
    )
    rejects(
        "insert into public.qr_dispatch_cartons (dispatch_id, carton_id) values (:d, :c)",
        {"d": dispatch_id, "c": carton_ids[0]},
        "duplicate key|QR_ALREADY_DISPATCHED",
    )
    rejects(
        "select rms_private.qr_void_batch(:b, 'misprint')", {"b": batch["id"]}, "QR_VOID_BLOCKED"
    )
    rejects(
        "update public.qr_dispatches set doc_no = 'X2' where id = :d",
        {"d": dispatch_id},
        "QR_IMMUTABLE",
    )

    # Registrations: only on ACTIVE units, never twice, never edited.
    unit = c.execute(
        text(
            "select id, carton_id from public.qr_units where batch_id = :b order by serial_no limit 1"
        ),
        {"b": batch["id"]},
    ).one()
    district = _district(db_conn, "TN")
    customer = c.execute(
        text(
            """insert into public.registration_customers (mobile, full_name, state_id, district_id)
               select '9000000001', 'Test Person', d.state_id, d.id from public.districts d where d.id = :d
               returning id"""
        ),
        {"d": district},
    ).scalar_one()
    insert_reg = """insert into public.product_registrations
        (registration_no, unit_id, carton_id, batch_id, product_id, product_code, product_name,
         unit_serial, carton_serial, customer_id, full_name, mobile, state_id, state_name,
         district_id, district_name, language, consent_version, consented_at)
        select :no, u.id, u.carton_id, u.batch_id, u.product_id, 'X', 'X', u.serial_no, 'C', :cust,
               'Test Person', '9000000001', d.state_id, 'S', d.id, 'D', 'en', 'v', now()
          from public.qr_units u, public.districts d where u.id = :u and d.id = :d"""
    c.execute(text(insert_reg), {"no": "TEST-R1", "u": unit.id, "cust": customer, "d": district})
    assert (
        c.execute(
            text("select status from public.qr_units where id = :u"), {"u": unit.id}
        ).scalar_one()
        == "REGISTERED"
    )
    rejects(
        insert_reg,
        {"no": "TEST-R2", "u": unit.id, "cust": customer, "d": district},
        "REG_ALREADY_REGISTERED|duplicate key",
    )
    rejects(
        "update public.product_registrations set full_name = 'Other' where registration_no = 'TEST-R1'",
        {},
        "REG_IMMUTABLE",
    )
    rejects(
        "delete from public.product_registrations where registration_no = 'TEST-R1'",
        {},
        "REG_IMMUTABLE",
    )
    rejects(
        "insert into public.registration_customers (mobile, full_name, state_id, district_id) "
        "select '9000000002', 'रवि', d.state_id, d.id from public.districts d where d.id = :d",
        {"d": district},
        "check constraint",
    )
