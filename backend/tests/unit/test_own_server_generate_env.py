"""Own_Server: deploy/own-server/scripts/generate_env.py, one fixed address (`edge` mode).

`rms.ps1 domain` moves a running install (quick mode: random trycloudflare.com address) to one
fixed address https://rms.<domain> through a named Cloudflare Tunnel. The .env rewrite must keep
every secret (database password, JWT secret, API keys) and change only the public-address lines.
"""

import argparse
import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest

_OWN_SERVER = Path(__file__).resolve().parents[3] / "deploy" / "own-server"
_SCRIPT = _OWN_SERVER / "scripts" / "generate_env.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("own_server_generate_env", _SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


gen = _load()

_QUICK_ENV = """POSTGRES_PASSWORD=db-secret
JWT_SECRET=jwt-secret
ANON_KEY=anon-key
SERVICE_ROLE_KEY=service-key
SUPABASE_PUBLIC_URL=http://localhost:18090
API_EXTERNAL_URL=http://localhost:18090/auth/v1
SITE_URL=http://localhost:18090
ADDITIONAL_REDIRECT_URLS=http://localhost:18090/reset-password
RMS_PUBLIC_MODE=quick
RMS_WEB_URL=http://localhost:18090
RMS_API_URL=http://localhost:18090/api
RMS_WEB_API_URL=same-origin
RMS_WEB_SUPABASE_URL=same-origin
RMS_API_SUPABASE_PUBLIC_URL=
STORAGE_LINKS_RELATIVE=true
RMS_API_DB_PASSWORD=api-db-secret
CLOUDFLARE_TUNNEL_TOKEN=
SUPER_ADMIN_EMAIL=admin@example.test
"""


def _parse(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            out[k] = v
    return out


def test_switch_sets_one_fixed_address_and_keeps_secrets() -> None:
    new = _parse(gen.switch_to_domain(_QUICK_ENV, "https://rms.example.com", "tok-123"))
    assert new["RMS_PUBLIC_MODE"] == "edge"
    assert new["RMS_WEB_URL"] == "https://rms.example.com"
    assert new["RMS_API_URL"] == "https://rms.example.com/api"
    assert new["SITE_URL"] == "https://rms.example.com"
    assert new["SUPABASE_PUBLIC_URL"] == "https://rms.example.com"
    assert new["API_EXTERNAL_URL"] == "https://rms.example.com/auth/v1"
    assert new["ADDITIONAL_REDIRECT_URLS"] == "https://rms.example.com/reset-password"
    # same web build as quick mode: no rebuild for an address change
    assert new["RMS_WEB_API_URL"] == "same-origin"
    assert new["RMS_WEB_SUPABASE_URL"] == "same-origin"
    assert new["STORAGE_LINKS_RELATIVE"] == "true"
    assert new["CLOUDFLARE_TUNNEL_TOKEN"] == "tok-123"  # noqa: S105 - test value
    old = _parse(_QUICK_ENV)
    for key in (
        "POSTGRES_PASSWORD",
        "JWT_SECRET",
        "ANON_KEY",
        "SERVICE_ROLE_KEY",
        "RMS_API_DB_PASSWORD",
        "SUPER_ADMIN_EMAIL",
    ):
        assert new[key] == old[key]
    assert set(new) == set(old)


def test_switch_without_token_keeps_the_existing_token() -> None:
    env = _QUICK_ENV.replace("CLOUDFLARE_TUNNEL_TOKEN=", "CLOUDFLARE_TUNNEL_TOKEN=old-tok")
    new = _parse(gen.switch_to_domain(env, "https://rms.example.com"))
    assert new["CLOUDFLARE_TUNNEL_TOKEN"] == "old-tok"  # noqa: S105 - test value


def test_switch_refuses_a_file_without_the_rms_section() -> None:
    with pytest.raises(SystemExit):
        gen.switch_to_domain("POSTGRES_PASSWORD=x\n", "https://rms.example.com")


def test_main_switch_writes_a_backup_first(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env = tmp_path / ".env"
    env.write_text(_QUICK_ENV, encoding="utf-8")
    monkeypatch.setenv("CLOUDFLARE_TUNNEL_TOKEN", "tok-9")
    monkeypatch.setattr(
        sys, "argv", ["generate_env.py", "--switch-domain", "Example.COM.", "--out", str(env)]
    )
    gen.main()
    backups = list(tmp_path.glob(".env.before-domain-*"))
    assert len(backups) == 1 and backups[0].read_text(encoding="utf-8") == _QUICK_ENV
    new = _parse(env.read_text(encoding="utf-8"))
    assert new["RMS_WEB_URL"] == "https://rms.example.com"
    assert new["CLOUDFLARE_TUNNEL_TOKEN"] == "tok-9"  # noqa: S105 - test value


@pytest.mark.parametrize("bad", ["not a domain", "localhost", "-x.com/../"])
def test_switch_rejects_bad_domains(bad: str) -> None:
    with pytest.raises(SystemExit):
        gen._domain(bad)


def test_fresh_one_address_install_is_edge_mode() -> None:
    args = argparse.Namespace(
        quick=False,
        local=False,
        domain="example.com",
        one_address=True,
        web="rms",
        api="api",
        sb="sb",
    )
    new = _parse(
        gen.build(
            (_SCRIPT.parent.parent / "supabase" / ".env.example").read_text(encoding="utf-8"), args
        )
    )
    assert new["RMS_PUBLIC_MODE"] == "edge"
    assert new["RMS_WEB_URL"] == "https://rms.example.com"
    assert new["SUPABASE_PUBLIC_URL"] == "https://rms.example.com"
    assert new["RMS_WEB_API_URL"] == "same-origin"
    assert new["STORAGE_LINKS_RELATIVE"] == "true"


def test_three_subdomain_mode_unchanged() -> None:
    args = argparse.Namespace(
        quick=False,
        local=False,
        domain="example.com",
        one_address=False,
        web="rms",
        api="api",
        sb="sb",
    )
    new = _parse(
        gen.build(
            (_SCRIPT.parent.parent / "supabase" / ".env.example").read_text(encoding="utf-8"), args
        )
    )
    assert new["RMS_PUBLIC_MODE"] == "domain"
    assert new["RMS_WEB_API_URL"] == "https://api.example.com"
    assert new["SUPABASE_PUBLIC_URL"] == "https://sb.example.com"
    assert new["STORAGE_LINKS_RELATIVE"] == "false"
