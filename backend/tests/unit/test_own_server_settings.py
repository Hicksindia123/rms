"""Own_Server (self-hosted Supabase on the company's own machine, 2026-12-19).

* SUPABASE_JWT_HS256: a self-hosted Supabase Auth signs access tokens with the shared JWT secret.
  When on, HS256 tokens are verified in prod too (exp / aud / iss still checked); it needs a
  secret of at least 32 characters. Off by default: prod refuses HS256 (Supabase Cloud).
* DATABASE_PRIVATE_NETWORK: prod may connect without TLS only to a database on the same machine
  (Docker service name, localhost, private IP). A public host still needs sslmode=require, and the
  default (off) keeps the old rule.
"""

import uuid

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.core.errors import Unauthenticated
from app.core.security import TokenVerifier
from tests.conftest import TEST_JWT_SECRET, JwtFactory

_ORIGIN = "https://rms.example.test"
_LOCAL_DB = "postgresql://rms_api:pw@db:5432/postgres"


def _prod(**kwargs: object) -> Settings:
    base: dict[str, object] = {
        "app_env": "prod",
        "database_url": f"{_LOCAL_DB}?sslmode=require",
        "cors_origins": _ORIGIN,
        "supabase_url": "https://sb.example.test",
    }
    return Settings(**{**base, **kwargs})  # type: ignore[arg-type]


# --- SUPABASE_JWT_HS256 ---------------------------------------------------------------------


def test_prod_verifies_hs256_when_self_hosted(make_token: JwtFactory) -> None:
    s = _prod(supabase_jwt_hs256=True, supabase_jwt_secret=TEST_JWT_SECRET)
    uid = uuid.uuid4()
    claims = TokenVerifier(s).verify(make_token(uid, issuer=s.jwt_issuer))
    assert claims.user_id == uid


@pytest.mark.parametrize(
    ("kwargs", "code"),
    [
        ({"expires_in": -120}, "TOKEN_EXPIRED"),
        ({"audience": "anon"}, "INVALID_TOKEN"),
        ({"issuer": "https://evil.test/auth/v1"}, "INVALID_TOKEN"),
        ({"secret": "wrong-secret-" + "x" * 40}, "INVALID_TOKEN"),
    ],
)
def test_self_hosted_hs256_still_checks_every_claim(
    make_token: JwtFactory, kwargs: dict[str, object], code: str
) -> None:
    s = _prod(supabase_jwt_hs256=True, supabase_jwt_secret=TEST_JWT_SECRET)
    token = make_token(uuid.uuid4(), **{"issuer": s.jwt_issuer, **kwargs})  # type: ignore[arg-type]
    with pytest.raises(Unauthenticated) as exc:
        TokenVerifier(s).verify(token)
    assert exc.value.code == code


def test_prod_refuses_hs256_by_default(make_token: JwtFactory) -> None:
    s = _prod(supabase_jwt_secret=TEST_JWT_SECRET)
    with pytest.raises(Unauthenticated) as exc:
        TokenVerifier(s).verify(make_token(uuid.uuid4(), issuer=s.jwt_issuer))
    assert exc.value.code == "INVALID_TOKEN"


@pytest.mark.parametrize("secret", [None, "", "too-short-secret"])
def test_hs256_needs_a_long_secret(secret: str | None) -> None:
    with pytest.raises(ValidationError, match="at least 32 characters"):
        _prod(supabase_jwt_hs256=True, supabase_jwt_secret=secret)


# --- DATABASE_PRIVATE_NETWORK --------------------------------------------------------------


@pytest.mark.parametrize(
    "host", ["db", "supabase-db", "localhost", "127.0.0.1", "172.18.0.4", "10.0.0.5"]
)
def test_private_network_database_may_skip_tls(host: str) -> None:
    s = _prod(
        database_private_network=True, database_url=f"postgresql://rms_api:pw@{host}:5432/postgres"
    )
    assert s.database_private_network is True


@pytest.mark.parametrize(
    "host", ["db.example.com", "8.8.8.8", "aws-0-ap-south-1.pooler.supabase.com"]
)
def test_private_network_flag_never_allows_plaintext_to_a_public_host(host: str) -> None:
    with pytest.raises(ValidationError, match="DATABASE_PRIVATE_NETWORK"):
        _prod(
            database_private_network=True,
            database_url=f"postgresql://rms_api:pw@{host}:5432/postgres?sslmode=disable",
        )


def test_without_the_flag_prod_still_requires_tls() -> None:
    with pytest.raises(ValidationError, match="sslmode"):
        _prod(database_url=_LOCAL_DB)
